import * as vscode from 'vscode';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { HostClient } from './rpc/hostClient';
import { WorkspaceManager } from './workspace/workspaceManager';
import { ChatViewProvider } from './webview/chatViewProvider';
import { registerEditor } from './adapters/editorAdapter';
import { registerSymbols } from './adapters/symbolAdapter';
import { BufferAdapter } from './adapters/bufferAdapter';
import { registerWorkspace } from './adapters/workspaceAdapter';
import { registerDiagnostics } from './adapters/diagnosticsAdapter';
import { registerBuild } from './adapters/buildAdapter';
import { registerDebugger } from './adapters/debuggerAdapter';
import { registerUi } from './adapters/uiAdapter';
import { registerCommands } from './adapters/commandAdapter';
import { BookmarksView } from './features/bookmarksView';
import { LiveEdits } from './features/liveEdits';
import { registerCaptions } from './features/codeCaptions';
import { registerInlineCompletion } from './features/inlineCompletion';
import { LineButtons } from './features/lineButtons';
import { registerContextCommands, targetMenu, type SendTarget } from './features/contextCommands';
import { QuestionWindow } from './features/questionWindow';
import { registerLanguages } from './adapters/languageAdapter';
import { registerKnowledgeLines } from './features/knowledgeLines';
import { registerShortcuts } from './features/shortcuts';
import { logFailuresTo, registerCommand, showFailure, showStatus } from './status';
import { languages, t } from './language';
import manifest from '../package.json';

let active: HostClient | undefined;
/** Exists after a window closed during work. A file, because VS Code no longer stores `workspaceState` while a window closes. */
let interruptedMark = '';
interface EngineStatus { found: boolean; source?: string; version?: string; path?: string; error?: string }

export function activate(context: vscode.ExtensionContext) {
  let lastRule: vscode.Uri | undefined;
  const output = vscode.window.createOutputChannel('POMP');
  const workspace = new WorkspaceManager(context);
  const host = active = new HostClient(context, workspace, output);
  logFailuresTo(host.output);
  const chat = new ChatViewProvider(context, host);
  new BookmarksView(context, host, chat);
  const buttons = new LineButtons(context, host);
  const live = new LiveEdits(context, host, chat, buttons);
  const buffers = new BufferAdapter(host, context);
  registerEditor(context, host);
  registerWorkspace(host);
  registerDiagnostics(context, host);
  registerBuild(context, host);
  registerDebugger(context, host);
  registerUi(context, host);
  registerCommands(host);
  registerSymbols(host);
  registerCaptions(context, host, buffers, () => sessionId, buttons);
  registerInlineCompletion(context, host, buffers, () => sessionId);
  context.subscriptions.push(registerLanguages(host));
  const refreshKnowledge = registerKnowledgeLines(context, host);
  registerShortcuts(context);
  let sessionId = '';
  registerContextCommands(context, host, chat, () => sessionId);
  const selectSession = (session: string) => {
    if (sessionId === session) return;
    sessionId = session;
    buffers.invalidateInlineSession();
    void vscode.commands.executeCommand('pomp.treeRefresh');
    chat.sessionChanged();
    live.select(session);
    refreshKnowledge();
  };
  host.on('host/status', ({ engineState, activeSessionId }: { engineState: string; activeSessionId?: string }) => {
    workspace.stateLabel(engineState);
    if (activeSessionId) selectSession(activeSessionId);
  });
  const background = vscode.window.createStatusBarItem('pomp.background', vscode.StatusBarAlignment.Left, 9);
  background.command = 'pomp.openChat';
  background.name = 'POMP';
  const finished = vscode.window.createStatusBarItem('pomp.finished', vscode.StatusBarAlignment.Left, 8);
  finished.command = 'pomp.openChat';
  finished.name = 'POMP';
  finished.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
  host.on('host/backgroundTasks', ({ tasks, notice }: { tasks: { title: string }[]; notice?: string }) => {
    // The host already counted the jobs and localized its summary, including the zero-running case.
    if (tasks.length) {
      background.text = tasks[0].title;
      background.tooltip = t('Open POMP', 'POMP 열기');
      background.show();
    } else background.hide();
    if (notice == null) return;
    finished.hide();
    if (notice && !chat.visible) {
      // The toast leaves by itself; this stays until the chat is seen, like the info bar in Visual Studio.
      finished.text = notice;
      finished.show();
      const open = t('Open POMP', 'POMP 열기'), generation = host.generation;
      void vscode.window.showInformationMessage(notice, open).then(action => {
        if (action === open && generation === host.generation) return vscode.commands.executeCommand('pomp.openChat');
      });
    }
  });
  // VS Code lets no extension ask before a window closes. Say afterwards what Visual Studio asks beforehand.
  interruptedMark = join((context.storageUri ?? context.globalStorageUri).fsPath, 'interrupted');
  if (existsSync(interruptedMark)) {
    rmSync(interruptedMark);
    const open = t('Open POMP', 'POMP 열기');
    void vscode.window.showWarningMessage(t('POMP: work in progress was stopped when VS Code closed.', 'POMP: VS Code를 닫을 때 진행 중이던 작업이 중단됐어요.'), open)
      .then(action => action && vscode.commands.executeCommand('pomp.openChat'));
  }
  // Menus in the language of POMP, see build/menu-languages.mjs.
  const twin = new RegExp(`\\.(?:${languages.join('|')})$`);
  for (const { command: id } of manifest.contributes.commands) {
    const base = id.replace(twin, '');
    if (base !== id) context.subscriptions.push(vscode.commands.registerCommand(id, (...args) => vscode.commands.executeCommand(base, ...args)));
  }
  const command = (id: string, run: () => unknown) => registerCommand(`pomp.${id}`, run);
  async function toggle(key: 'inlineCompletions' | 'codeLensCaptions') {
    const settings = vscode.workspace.getConfiguration('pomp');
    const enabled = !settings.get<boolean>(key);
    await settings.update(key, enabled, vscode.ConfigurationTarget.Global);
    const message = key === 'inlineCompletions'
      ? enabled ? t('POMP: inline completions are on.', 'POMP: 인라인 자동완성을 켰어요.')
        : t('POMP: inline completions are off.', 'POMP: 인라인 자동완성을 껐어요.')
      : enabled ? t('POMP: code captions are on.', 'POMP: 코드 캡션을 켰어요.')
        : t('POMP: code captions are off.', 'POMP: 코드 캡션을 껐어요.');
    showStatus(message);
  }
  context.subscriptions.push(output, background, finished, chat.onShown(() => finished.hide()),
    host.onStateChanged(({ available, reason }) => {
      if (!available) {
        workspace.stateLabel(reason ? 'failed' : 'starting');
        background.hide();
        finished.hide();
        selectSession('');
      }
    }),
    chat.onMessage(({ type, payload }) => {
      if (type === 'session/info' && typeof payload?.sessionId === 'string') selectSession(payload.sessionId);
      if (type === 'host/editorFollow' && payload) live.editorFollow(payload);
    }),
    command('openChat', async () => {
      await chat.focus(false);
      if (vscode.workspace.isTrusted && !workspace.root) await workspace.select();
    }),
    command('newConversation', async () => { await chat.focus(); await host.command('newConversation'); }),
    command('selectWorkspaceRoot', () => workspace.select()),
    command('showLog', () => host.output.show(true)),
    command('openSettings', () => vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${context.extension.id}`)),
    command('restartHost', async () => { host.connect(true); await host.ensureReady(); }),
    command('syncHistory', async () => {
      await host.ensureReady();
      const root = workspace.root, epoch = host.generation;
      const sync = t('Sync and Restart', '동기화하고 다시 시작');
      const answer = await vscode.window.showWarningMessage(t(
        'Close Visual Studio and finish all POMP tasks before syncing. The VS Code host will restart.',
        'Visual Studio를 닫고 모든 POMP 작업을 마친 후 동기화하세요. VS Code의 POMP 호스트가 다시 시작됩니다.'),
        { modal: true, detail: root + '\n\n' + t(
          'Copy missing conversations, work history and saved workflows both ways. Continue matching journals only when one extends the other. Previously deleted items may reappear. Imported rules stay disabled. No credentials or approvals are copied.',
          '누락된 대화·작업 기록·저장된 워크플로를 양쪽에 복사합니다. 같은 대화는 한쪽에만 내용이 추가된 경우에 이어집니다. 삭제했던 항목이 다시 나타날 수 있습니다. 가져온 규칙은 비활성 상태이며 인증 정보와 승인 내역은 복사하지 않습니다.') }, sync);
      if (answer !== sync || !host.ready || host.generation !== epoch || workspace.root !== root) return;
      host.connect(true, async () => {
        const hostExe = context.asAbsolutePath(join('bundled', 'host', 'Pomp.VSCode.Host.exe'));
        const { stdout } = await promisify(execFile)(hostExe,
          ['--sync-history', root, join(context.globalStorageUri.fsPath, 'data')], { windowsHide: true })
          .catch((error: Error & { stderr?: string }) => { throw new Error(error.stderr?.trim() || error.message); });
        const count = stdout.trim();
        void vscode.window.showInformationMessage(t('POMP: synced {0} files.', 'POMP: 파일 {0}개를 동기화했습니다.', count));
      });
      await host.ensureReady();
    }),
    command('showEngineStatus', async () => {
      await host.ensureReady();
      const engine = await host.call<EngineStatus>('host/engineVersion');
      const status = engine.found ? `omp ${engine.version ?? '?'} (${engine.path})`
        : engine.error || t('omp is not installed yet. It will be installed automatically on first use.', 'omp가 아직 설치되어 있지 않아요. 처음 사용할 때 자동으로 설치합니다.');
      host.output.appendLine(engine.source ? `${status}; source: ${engine.source}` : status);
      if (engine.found && engine.error) host.output.appendLine(engine.error);
      if (engine.error) void vscode.window.showWarningMessage(`POMP: ${engine.found ? `${status}: ${engine.error}` : status}`);
      else void vscode.window.showInformationMessage(`POMP: ${status}`);
      return engine;
    }),
    command('toggleFocus', () => chat.toggleFocus()),
    // The menus show the ".on" twin with its check mark while the feature is on: contributed commands have no toggled state.
    ...['toggleInlineCompletions', 'toggleInlineCompletions.on'].map(id => command(id, () => toggle('inlineCompletions'))),
    ...['toggleCodeCaptions', 'toggleCodeCaptions.on'].map(id => command(id, () => toggle('codeLensCaptions'))),
    command('toggleLiveChanges.on', () => vscode.commands.executeCommand('pomp.toggleLiveChanges')),
    command('chooseDefaultAgent', async () => {
      await host.ensureReady();
      const { targets } = await host.command<{ targets: SendTarget[] }>('listSendTargets');
      const picked = await vscode.window.showQuickPick(targets.map(({ kind, id, title }) => ({ label: title, description: kind === 'team' ? `team:${id}` : id })),
        { title: t('Default agent', '기본 에이전트'), matchOnDescription: true });
      if (picked) await vscode.workspace.getConfiguration('pomp').update('defaultAgent', picked.description, vscode.ConfigurationTarget.Global);
    }),
    command('openKeybindings', () => vscode.commands.executeCommand('workbench.action.openGlobalKeybindings', `@ext:${context.extension.id}`)),
    command('openRuleFile', async () => {
      await host.ensureReady();
      const epoch = host.generation;
      const rules = vscode.Uri.file(join(workspace.root, '.pomp', 'rules'));
      let defaultUri = lastRule ?? rules;
      try { await vscode.workspace.fs.stat(defaultUri); }
      catch (e) {
        if (!(e instanceof vscode.FileSystemError) || e.code !== 'FileNotFound') throw e;
        defaultUri = vscode.Uri.file(workspace.root);
      }
      const selected = await vscode.window.showOpenDialog({ defaultUri, title: t('Choose a scoped POMP rule to edit', '편집할 범위별 POMP 규칙 선택'),
        canSelectMany: false, filters: { [t('POMP rule files (*.mdc)', 'POMP 규칙 파일 (*.mdc)')]: ['mdc'] } });
      if (!selected?.length || epoch !== host.generation) return;
      lastRule = selected[0];
      try { await vscode.window.showTextDocument(lastRule, { preview: false }); }
      catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        await vscode.window.showWarningMessage(t('POMP rules', 'POMP 규칙'), { modal: true, detail: t('Could not open the rule file: ', '규칙 파일을 열지 못했어요: ') + reason });
      }
    }),
    command('managePermissions', async () => {
      await host.ensureReady();
      const epoch = host.generation;
      const { keys } = await host.call<{ keys: string[] }>('host/command', { command: 'listPermissions' });
      if (!keys.length) return showStatus(t('POMP: No saved permissions', 'POMP: 저장된 권한 없음'));
      const selected = await vscode.window.showQuickPick(keys, { canPickMany: true, title: t('Always-allowed permissions', '항상 허용된 권한'),
        placeHolder: t('Select permissions to revoke', '해제할 권한 선택') });
      if (!selected?.length) return;
      const revoke = t('Revoke', '해제');
      if (await vscode.window.showWarningMessage(t('Revoke {0} permissions?', '권한 {0}개를 해제할까요?', selected.length),
        { modal: true }, revoke) !== revoke || epoch !== host.generation) return;
      await host.command('revokePermissions', { keys: selected });
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('pomp')) {
        if (event.affectsConfiguration('pomp.language')) background.tooltip = t('Open POMP', 'POMP 열기');
        void host.updateSettings().catch(showFailure);
      }
    }));
  host.connect();
  if (context.extensionMode !== vscode.ExtensionMode.Test) void chat.introduce().catch(showFailure);
  if (context.extensionMode === vscode.ExtensionMode.Test) {
    return { host, workspace, buffers, chat, live, QuestionWindow, targetMenu };
  }
  return undefined;
}

export async function deactivate() {
  const host = active;
  active = undefined;
  if (!await host?.shutdown()) return;
  mkdirSync(dirname(interruptedMark), { recursive: true });
  writeFileSync(interruptedMark, '');
}
