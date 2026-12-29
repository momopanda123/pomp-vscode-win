import * as vscode from 'vscode';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { HostClient } from '../rpc/hostClient';
import { buildDiagnostics } from './diagnosticsAdapter';
import { listTasks, resolveTask, Selection } from './taskSelection';
import { samePath } from '../workspace/paths';
import { t } from '../language';

interface Run { target?: string; signature?: string }
interface Build extends Run { project?: string; configuration?: string; platform?: string }

/** Only the extension's own build stream, not private output channels of other extensions. */
class OutputBuffer {
  private text = '';
  constructor(private readonly channel: vscode.OutputChannel) {}
  reset() { this.text = ''; }
  append(text: string) {
    this.channel.append(text);
    this.text = (this.text + text).slice(-512_000);
  }
  tail(limit: number) {
    return this.text ? this.text.trimEnd().split(/\r?\n/).slice(-Math.min(5000, Math.max(1, limit))).join('\n') : null;
  }
}

function alive(pid: number) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

async function runTask(task: vscode.Task, token: vscode.CancellationToken, output: Pick<OutputBuffer, 'append'>, started: () => void, awaitStop = false) {
  const running = vscode.tasks.taskExecutions;
  if (running.some(e => e.task.name === task.name && e.task.source === task.source)) throw new Error(t('This task is already running.', '이미 실행 중인 작업이에요.'));
  if (token.isCancellationRequested) throw new vscode.CancellationError();
  output.append(t('Starting task: {0}. See the VS Code task terminal for its output.',
    '작업 시작: {0}. 출력은 VS Code 작업 터미널에서 확인하세요.', task.name) + '\n');
  // Subscribe before launch: a short task may already have finished when executeTask resolves.
  let owned: vscode.TaskExecution | undefined;
  const completed = new Map<vscode.TaskExecution, number | undefined>();
  const ended = new vscode.EventEmitter<number | undefined>();
  function finish(execution: vscode.TaskExecution, exitCode?: number) {
    if (!owned) completed.set(execution, exitCode);
    else if (execution === owned) ended.fire(exitCode);
  }
  // VS Code 1.95 can miss the end of a process in a terminal that an earlier task left open. Its exit code is unknown then.
  const watches: NodeJS.Timeout[] = [];
  function follow(execution: vscode.TaskExecution, pid: number) {
    let gone = 0;
    const watch = setInterval(() => {
      if (owned && execution !== owned) return clearInterval(watch);
      if (alive(pid) || ++gone < 5) return;
      clearInterval(watch);
      execution.terminate(); // or the task counts as running for good
      finish(execution);
    }, 1000);
    watches.push(watch);
  }
  const subscriptions = [vscode.tasks.onDidEndTaskProcess(e => finish(e.execution, e.exitCode)),
    vscode.tasks.onDidStartTaskProcess(e => { if (e.execution.task.name === task.name && e.execution.task.source === task.source) follow(e.execution, e.processId); }),
    vscode.tasks.onDidEndTask(e => { if (!completed.has(e.execution)) finish(e.execution); })];
  try {
    owned = await vscode.tasks.executeTask(task);
    started();
    if (running.includes(owned)) throw new Error(t('VS Code attached to an existing task.', 'VS Code가 기존 작업에 연결됐어요.'));
    if (completed.has(owned)) return completed.get(owned);
    if (token.isCancellationRequested) { owned.terminate(); throw new vscode.CancellationError(); }
    return await new Promise<number | undefined>((resolve, reject) => {
      subscriptions.push(ended.event(resolve), token.onCancellationRequested(() => {
        owned?.terminate();
        if (!awaitStop) reject(new vscode.CancellationError());
      }));
    });
  } finally {
    watches.forEach(clearInterval);
    for (const disposable of subscriptions) disposable.dispose();
    ended.dispose();
  }
}

/** Any task, not only a build or test: it may run until it is stopped, and does not occupy the build queue. A stopped task has ended once this returns. */
export function startTask(host: HostClient, task: vscode.Task, token: vscode.CancellationToken) {
  return runTask(task, token, host.output, () => undefined, true);
}

async function runDotnet(host: HostClient, build: Build, token: vscode.CancellationToken, output: OutputBuffer) {
  if (token.isCancellationRequested) throw new vscode.CancellationError();
  if (!build.project || !/\.(?:slnx?|[cf]sproj|vbproj)$/i.test(build.project)) throw new Error(t('Missing approved .NET build target.', '승인한 .NET 빌드 대상이 없어요.'));
  const args = ['build', host.workspace.path(build.project), '--nologo'];
  if (build.configuration) args.push('--configuration', build.configuration);
  if (build.platform) args.push(`-p:Platform=${build.platform}`);
  if ([build.configuration, build.platform].some(v => v && !/^[\w][\w. -]{0,127}$/.test(v))) throw new Error(t('Invalid build configuration.', '빌드 구성이 잘못됐어요.'));
  const programFiles = process.env.ProgramFiles;
  if (!programFiles) throw new Error(t('Cannot locate the system .NET SDK.', '시스템의 .NET SDK를 찾을 수 없어요.'));
  const exe = join(programFiles, 'dotnet', 'dotnet.exe');
  output.append(`dotnet ${args.join(' ')}\n`);
  const child = spawn(exe, args, { cwd: host.workspace.root, windowsHide: true, stdio: ['ignore','pipe','pipe'] });
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', data => {
    if (!token.isCancellationRequested) output.append(data);
  });
  const cancellation = token.onCancellationRequested(() => child.kill());
  try {
    return await new Promise<number | undefined>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', code => resolve(code ?? undefined));
    });
  } finally { cancellation.dispose(); }
}

export function registerBuild(context: vscode.ExtensionContext, host: HostClient) {
  const output = new OutputBuffer(host.output);
  let running = false, starting = false;
  context.subscriptions.push(host.onStateChanged(state => { if (!state.available) output.reset(); }));
  // A build the user starts counts as POMP's own does: for the build hooks and the reminder to check changed code.
  context.subscriptions.push(vscode.tasks.onDidEndTaskProcess(({ execution: { task }, exitCode }) => {
    const { scope } = task;
    if (running || !host.ready || task.isBackground || task.group?.id !== vscode.TaskGroup.Build.id ||
        typeof scope === 'object' && !samePath(scope.uri.fsPath, host.workspace.root)) return;
    const name = `${task.source}: ${task.name}`;
    host.event('buildFinished', { succeeded: exitCode === 0, summary: exitCode === undefined ? t('{0} ended without an exit code.', '{0} 작업이 종료 코드 없이 끝났습니다.', name)
      : t('{0} exited with code {1}.', '{0} 작업이 종료 코드 {1}(으)로 끝났습니다.', name, exitCode) });
  }));
  host.on('vscode/output.readPane', ({ paneName, maxLines }: { paneName: string; maxLines: number }) =>
    ({ text: /^(build|pomp)$/i.test(paneName) ? output.tail(maxLines ?? 200) : null }));
  host.on('vscode/tasks.list', (_, token) => listTasks(host.workspace, token));
  host.on('vscode/tasks.resolve', async (request: Selection, token) => (await resolveTask(host.workspace, request, token)).plan);
  // The host waits on this before a run, so that runs queue up instead of failing.
  host.on('vscode/build.state', () => ({ starting, running: running ||
    vscode.tasks.taskExecutions.some(({ task }) => task.group?.id === vscode.TaskGroup.Build.id && !task.isBackground) }));
  host.on('vscode/build.run', (request: Build, token) => execute('build', request, token));
  host.on('vscode/tests.run', (request: Run, token) => execute('test', request, token));

  async function execute(operation: Selection['operation'], request: Build, token: vscode.CancellationToken) {
    if (running) return { succeeded: false, error: t('A POMP build or test task is already running.', 'POMP 빌드 또는 테스트 작업이 이미 실행 중이에요.') };
    running = starting = true;
    output.reset();
    try {
      let code: number | undefined;
      let name = 'dotnet build';
      if (request.signature) {
        const { task, plan } = await resolveTask(host.workspace, { operation, target: request.target }, token);
        if (!task || plan.signature !== request.signature) throw new Error(t('The task or active editor changed. Request approval again.',
          '작업 또는 활성 편집기가 변경되었습니다. 다시 승인을 요청하세요.'));
        if (request.configuration || request.platform) throw new Error(t('Configuration and platform are only supported by dotnet build.', '구성과 플랫폼은 dotnet build에서만 지원해요.'));
        name = `${task.source}: ${task.name}`;
        code = await runTask(task, token, output, () => { starting = false; });
      } else if (operation === 'build') {
        starting = false;
        code = await runDotnet(host, request, token, output);
      } else throw new Error(t('Missing approved test task.', '승인한 테스트 작업이 없어요.'));
      if (token.isCancellationRequested) throw new vscode.CancellationError();
      const summary = code === undefined ? t('{0} ended without an exit code.', '{0} 작업이 종료 코드 없이 끝났습니다.', name) :
        t('{0} exited with code {1}.', '{0} 작업이 종료 코드 {1}(으)로 끝났습니다.', name, code);
      output.append(summary + '\n');
      const outcome = { succeeded: code === 0, exitCode: code, summary, error: code === undefined ? summary : undefined };
      if (operation === 'test') return outcome;
      const result = { ...outcome, failedProjects: code === 0 ? 0 : 1, ...await buildDiagnostics(host.workspace, token) };
      if (token.isCancellationRequested) throw new vscode.CancellationError();
      host.event('buildFinished', { succeeded: result.succeeded, summary });
      return result;
    } catch (error) {
      if (token.isCancellationRequested) throw new vscode.CancellationError();
      const message = error instanceof Error ? error.message : String(error);
      output.append(message + '\n');
      return { succeeded: false, error: message };
    } finally { running = starting = false; }
  }
}
