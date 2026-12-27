import * as vscode from 'vscode';
import { spawn, ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { WorkspaceManager } from '../workspace/workspaceManager';
import { readSettings, setApprovalMode, setModel } from '../settingsManager';
import { t } from '../language';
import { showFailure } from '../status';
import { OutputLog } from './outputLog';

type Id = string | number;
type Params = Record<string, unknown>;
type Handler = (params: Params, token: vscode.CancellationToken) => unknown;
interface Packet { jsonrpc: '2.0'; id?: Id; method?: string; params?: Params; result?: unknown; error?: { message: string } }
interface Pending { finish(error?: Error, result?: unknown): void; cancel(error: Error): void }
interface State { available: boolean; reason?: string }
interface Opened { singleWriterLockAcquired: boolean; lockHeld?: boolean; lockWarning?: string }
interface InitResult extends Opened { protocolVersion: number; hostVersion: string }
interface Ping { pid: number; workingSetBytes: number; engineState: string }

export class RequestTimeout extends Error {}

export class HostClient {
  private child?: ChildProcessWithoutNullStreams;
  private readonly stateChanged = new vscode.EventEmitter<State>();
  readonly onStateChanged = this.stateChanged.event;
  private readonly pending = new Map<number, Pending>();
  private readonly inbound = new Map<Id, vscode.CancellationTokenSource>();
  private readonly handlers = new Map<string, Handler>();
  private sequence = 0;
  private epoch = 0;
  private online = false;
  private settingsDirty = false;
  private updatingSettings?: Promise<void>;
  private closed = false;
  private connecting = Promise.resolve();
  private timeout = 60_000;
  readonly output: OutputLog;
  failure?: string;
  /** The failure is another POMP window that has this folder open. */
  locked = false;
  get ready() { return this.online && this.workspace.available; }
  get generation() { return this.epoch; }

  constructor(private readonly context: vscode.ExtensionContext, readonly workspace: WorkspaceManager, channel: vscode.OutputChannel) {
    this.output = new OutputLog(channel, join(context.globalStorageUri.fsPath, 'data', 'logs', 'pomp-vscode.log'));
    context.subscriptions.push(this.stateChanged, workspace.onChange(() => this.connect()));
    this.on('host/log', ({ level, message, exception }: Params) =>
      this.output.write(String(level).toUpperCase(), message + (exception ? '\r\n' + exception : '')));
    this.on('host/showLog', () => this.output.show(true));
    this.on('host/showSettings', () => vscode.commands.executeCommand('pomp.openSettings'));
    const save = (method: string, write: (params: Params) => Promise<void>) => this.on('vscode/settings.' + method, async (params: Params, token) => {
      await write(params);
      if (token.isCancellationRequested) throw new vscode.CancellationError();
      // Acknowledge the chat action only after the host has applied the authoritative user settings.
      await this.updateSettings();
      return { ok: true };
    });
    save('setApprovalMode', ({ mode }) => setApprovalMode(mode));
    save('setModel', ({ key, value }) => setModel(key, value));
  }

  /** Registration, never a method name from the webview, determines what the host may call. */
  on<P extends object>(method: string, handler: (params: P, token: vscode.CancellationToken) => unknown) {
    this.handlers.set(method, handler as Handler);
  }
  private setOnline(available: boolean, reason?: string) {
    this.online = available;
    this.failure = reason;
    void vscode.commands.executeCommand('setContext', 'pomp.active', available);
    this.stateChanged.fire({ available, reason });
  }
  private invalidate(error: Error) {
    for (const request of this.pending.values()) request.cancel(error);
    for (const cancellation of this.inbound.values()) cancellation.cancel();
    this.inbound.clear();
  }
  connect(restart = false, beforeStart?: () => Promise<void>) {
    if (this.closed) return;
    const epoch = ++this.epoch;
    this.locked = false;
    this.setOnline(false);
    this.invalidate(new vscode.CancellationError());
    this.connecting = this.connecting.then(async () => {
      if (epoch !== this.epoch || this.closed) return;
      if (restart || !this.workspace.available) await this.stopProcess();
      if (!this.workspace.available || epoch !== this.epoch || this.closed) return;
      if (beforeStart) {
        try { await beforeStart(); } catch (error) { showFailure(error); }
        if (!this.workspace.available || epoch !== this.epoch || this.closed) return;
      }
      const started = performance.now();
      const settings = readSettings();
      this.timeout = settings.rpcTimeoutSeconds * 1000;
      let opened: Opened;
      if (!this.child) {
        const executable = this.context.asAbsolutePath(join('bundled', 'host', 'Pomp.VSCode.Host.exe'));
        const extensionDirectory = this.context.asAbsolutePath('bundled');
        const dataDirectory = join(this.context.globalStorageUri.fsPath, 'data');
        const profileDirectory = join(this.context.globalStorageUri.fsPath, 'profile');
        await Promise.all([dataDirectory, profileDirectory, ...this.workspace.folder ? [] : [this.workspace.root]].map(dir => mkdir(dir, { recursive: true })));
        if (!this.workspace.available || epoch !== this.epoch || this.closed) return;
        this.startProcess(executable);
        const init = await this.request<InitResult>('host/initialize', {
          ...this.workspace.params, protocolVersion: 1, extensionVersion: this.context.extension.packageJSON.version,
          vscodeVersion: vscode.version, extensionDirectory, dataDirectory, profileDirectory, windowProcessId: process.ppid, settings,
          capabilities: ['editor','buffers','diagnostics','bookmarks','liveEdits','inline','build','tests','git','debugger','output','dotnet','workTargets']
        });
        if (init.protocolVersion !== 1) throw new Error(t('Unsupported POMP host protocol.', '지원하지 않는 POMP 호스트 프로토콜이에요.'));
        this.output.appendLine(`Host ${init.hostVersion} initialized in ${Math.round(performance.now() - started)} ms.`);
        opened = init;
      } else opened = await this.openWorkspace();
      // A second window without a folder works in a folder of its own.
      while (opened.lockHeld && epoch === this.epoch && !this.closed && this.workspace.nextFallback()) opened = await this.openWorkspace();
      if (epoch !== this.epoch || this.closed) return;
      if (!opened.singleWriterLockAcquired) {
        this.locked = opened.lockHeld === true;
        throw new Error(opened.lockWarning || t('Could not open POMP workspace.', 'POMP 작업 영역을 열지 못했어요.'));
      }
      if (this.settingsDirty) await this.sendSettings();
      if (epoch !== this.epoch || this.closed) return;
      const pingStart = performance.now();
      const ping = await this.request<Ping>('host/ping', {});
      // An update can arrive during either the previous request or ping. Do not publish readiness until caught up.
      while (this.settingsDirty && epoch === this.epoch && !this.closed) await this.sendSettings();
      if (epoch !== this.epoch || this.closed) return;
      this.output.appendLine(`Host pid ${ping.pid}: ping ${(performance.now() - pingStart).toFixed(1)} ms, working set ${ping.workingSetBytes} bytes.`);
      this.workspace.stateLabel(ping.engineState);
      this.setOnline(true);
    }).catch(async error => {
      if (epoch === this.epoch && !this.closed) this.fail(error instanceof Error ? error.message : String(error));
      await this.stopProcess();
    });
  }
  private async openWorkspace() {
    if (!this.workspace.folder) await mkdir(this.workspace.root, { recursive: true });
    return this.request<Opened>('host/setWorkspace', this.workspace.params);
  }
  async ensureReady() {
    const epoch = this.epoch;
    await this.connecting;
    if (!this.ready || epoch !== this.epoch) throw new Error(this.workspace.notice || this.failure || t('POMP is not running. Restart the host.', 'POMP가 실행 중이 아닙니다. 호스트를 다시 시작하세요.'));
  }
  async updateSettings() {
    this.settingsDirty = true;
    if (!this.ready) return;
    return this.updatingSettings ??= this.flushSettings();
  }
  private async flushSettings() {
    try {
      while (this.settingsDirty && this.ready) await this.sendSettings();
    } finally { this.updatingSettings = undefined; }
  }
  private async sendSettings() {
    const settings = readSettings();
    this.timeout = settings.rpcTimeoutSeconds * 1000;
    this.settingsDirty = false;
    try {
      await this.request('host/updateSettings', { settings });
    } catch (error) {
      // A root switch can cancel the request before the host has retained these settings.
      this.settingsDirty = true;
      throw error;
    }
  }
  private fail(reason: string) {
    this.output.write('ERROR', reason);
    this.setOnline(false, reason);
    this.invalidate(new Error(reason));
  }
  private startProcess(executable: string) {
    const child = spawn(executable, ['--parent-pid', String(process.pid)], {
      cwd: dirname(executable), windowsHide: true, stdio: ['pipe','pipe','pipe']
    });
    this.child = child;
    const lost = (reason: string) => {
      if (child !== this.child) return;
      this.child = undefined;
      if (child.exitCode == null && !child.killed) child.kill();
      this.fail(reason);
    };
    child.once('error', error => lost(error.message));
    child.stdin.once('error', error => lost(error.message));
    child.once('exit', code => lost(t('POMP host exited ({0}).', 'POMP 호스트가 종료됐어요 ({0}).', code)));
    // The host logs through host/log. What is left here is a crash report or the output of a library.
    child.stderr.setEncoding('utf8').on('data', chunk => this.output.write('WARNING', chunk.trimEnd()));
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', line => {
      if (this.child !== child) return;
      let message: Packet;
      try { message = JSON.parse(line); } catch { lost(t('Invalid POMP JSON-RPC response.', 'POMP JSON-RPC 응답이 잘못됐어요.')); return; }
      if (message?.jsonrpc !== '2.0') { lost(t('Invalid POMP JSON-RPC version.', 'POMP JSON-RPC 버전이 잘못됐어요.')); return; }
      void this.receive(message, child).catch(error => this.output.write('WARNING', String(error)));
    });
  }
  private send(packet: object) {
    const child = this.child;
    if (!child?.stdin.writable) throw new Error(t('Host connection closed.', '호스트 연결이 끊겼어요.'));
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n');
  }
  private async receive({ id, method, params = {}, result, error }: Packet, child: ChildProcessWithoutNullStreams) {
    if (!method) {
      if (typeof id === 'number') this.pending.get(id)?.finish(error ? new Error(error.message) : undefined, result);
      return;
    }
    if (method === '$/cancelRequest') { this.inbound.get(params.id as Id)?.cancel(); return; }
    const reply = (packet: object) => {
      if (id !== undefined && child === this.child && child.stdin.writable) this.send({ id, ...packet });
    };
    const handler = this.handlers.get(method);
    if (!handler) return reply({ error: { code: -32601, message: 'Unknown method.' } });
    if (this.closed || !this.workspace.available || (method !== 'host/log' && params.rootGeneration !== this.workspace.generation)) {
      return reply({ error: { code: -32801, message: 'Stale workspace.' } });
    }
    const source = new vscode.CancellationTokenSource();
    if (id !== undefined) this.inbound.set(id, source);
    try {
      const value = await handler(params, source.token);
      if (source.token.isCancellationRequested) throw new vscode.CancellationError();
      reply({ result: value ?? null });
    } catch (e) {
      if (id === undefined) this.output.write('WARNING', `${method}: ${e}`);
      else reply({ error: { code: source.token.isCancellationRequested ? -32800 : -32603, message: e instanceof Error ? e.message : String(e) } });
    } finally {
      if (id !== undefined && this.inbound.get(id) === source) this.inbound.delete(id);
      source.dispose();
    }
  }
  private request<T>(method: string, params: object, token?: vscode.CancellationToken, timeout = this.timeout) {
    return new Promise<T>((resolve, reject) => {
      if (token?.isCancellationRequested) return reject(new vscode.CancellationError());
      const id = ++this.sequence;
      const finish = (error?: Error, value?: unknown) => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        listener?.dispose();
        if (error) reject(error); else resolve(value as T);
      };
      const cancel = (error: Error) => {
        finish(error);
        if (this.child?.stdin.writable) this.send({ method: '$/cancelRequest', params: { id } });
      };
      const listener = token?.onCancellationRequested(() => cancel(new vscode.CancellationError()));
      const timer = setTimeout(() => cancel(new RequestTimeout(method === 'host/inlineCaption'
        ? t('Summary request cancelled or timed out.', '요약 요청이 취소되었거나 시간이 초과됐어요')
        : t('{0} timed out.', '{0} 요청 시간이 초과됐어요.', method))), timeout);
      this.pending.set(id, { finish, cancel });
      try { this.send({ method, params: { ...params, rootGeneration: this.workspace.generation }, id }); }
      catch (e) { finish(e as Error); }
    });
  }
  call<T>(method: string, params: object = {}, token?: vscode.CancellationToken, timeout?: number) {
    if (!this.ready) return Promise.reject<T>(new vscode.CancellationError());
    return this.request<T>(method, params, token, timeout);
  }
  async command<T extends object = object>(command: string, args: object = {}): Promise<T> {
    const epoch = this.epoch;
    const result = await this.call<T & { ok: boolean; error?: string }>('host/command', { command, args });
    if (epoch !== this.epoch) throw new vscode.CancellationError();
    if (!result.ok) throw new Error(result.error || t('POMP: {0} failed.', 'POMP: {0} 명령을 실행하지 못했어요.', command));
    return result;
  }
  event(kind: string, payload?: object) {
    if (this.ready) this.send({ method: 'host/event', params: { kind, payload, rootGeneration: this.workspace.generation } });
  }
  private async stopProcess() {
    const child = this.child;
    if (!child) return;
    let interrupted = false;
    try { ({ interrupted } = await this.request<{ interrupted: boolean }>('host/shutdown', {}, undefined, 2500)); }
    catch (error) { this.output.write('WARNING', `Shutdown: ${error}`); }
    if (child !== this.child) return interrupted;
    this.child = undefined;
    child.stdin.end();
    if (child.exitCode == null) await new Promise<void>(resolve => {
      const timer = setTimeout(() => { child.kill(); resolve(); }, 1000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    return interrupted;
  }
  /** Whether work in progress was stopped. */
  async shutdown() {
    this.closed = true;
    this.online = false;
    this.invalidate(new vscode.CancellationError());
    await this.connecting;
    return this.stopProcess();
  }
}
