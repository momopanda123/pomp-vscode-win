import * as vscode from 'vscode';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { HostClient } from '../rpc/hostClient';
import { chatHtml, DropContent, UiFrame, validateFrame, validId } from './security';
import { FocusKeeper, PageFocus } from './focusKeeper';
import { Panel, panelHtml } from './panel';
import { openExternal } from '../adapters/uiAdapter';
import { contains } from '../workspace/paths';
import { registerCommand, showFailure, showStatus } from '../status';
import { t } from '../language';

/** How long a loaded document may take to report ready before the panel replaces it. */
const READY_MS = 20_000;
/** An unanswered question gets this long, then one more probe, before the page counts as hung. */
const ANSWER_MS = 10_000, PROBE_MS = 3000;
/** Hangs in quick succession lead to the panel. A page that answered this long before starts the count again. */
const MAX_RELOADS = 3, STABLE_MS = 60_000;

/** On the right, like the chat window beside the Solution Explorer. Before 1.106 extensions could only use the left side bar. */
const [major, minor] = vscode.version.split('.').map(Number);
const rightSide = major > 1 || minor >= 106;

/** The files outside the folder that the user attached (`workspaceState`): the page still recalls the messages they went with. */
const PICKED = 'pomp.pickedFiles', MAX_PICKED = 1000;
/** Where the page was last in its window (`workspaceState`). */
const PLACE = 'pomp.chatPlace';

/** Nothing but the side bar's own background until the page paints. */
const BLANK = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"></head><body></body></html>`;

const roles = ['background', 'foreground', 'border', 'inputBackground', 'inputForeground', 'inputBorder', 'focus', 'button', 'buttonForeground', 'buttonHover',
  'buttonBorder', 'listHover', 'listHoverForeground', 'editorBackground', 'editorForeground'];
const colorTable = (colors: string) => Object.fromEntries(colors.split(' ').map((color, i) => [roles[i], `#${color}`]));
/** Dark Modern and Light Modern, for a window that opens before the chat page exists. High contrast uses the system's colors. */
const defaultColors: Partial<Record<vscode.ColorThemeKind, Record<string, string>>> = {
  [vscode.ColorThemeKind.Dark]: colorTable('202020 cccccc 313131 313131 cccccc 3c3c3c 0078d4 313131 cccccc 3c3c3c 3c3c3c 2a2d2e ffffff 1f1f1f cccccc'),
  [vscode.ColorThemeKind.Light]: colorTable('f8f8f8 3b3b3b e5e5e5 ffffff 3b3b3b cecece 005fb8 e5e5e5 3b3b3b cccccc cecece f2f2f2 000000 ffffff 3b3b3b'),
};

export class ChatViewProvider implements vscode.WebviewViewProvider {
  private readonly root: vscode.Uri;
  private readonly storage: string;
  private readonly keeper: FocusKeeper;
  private view?: vscode.WebviewView;
  private receiver?: vscode.Disposable;
  private panel?: () => Panel | undefined;
  private page = 0;
  private attached = false;
  /** The page is loaded and connected to the host. It stays so while the view is hidden. */
  initialized = false;
  /** The page has the keyboard. */
  keyboardFocus = false;
  private readonly focusChanged = new vscode.EventEmitter<boolean>();
  readonly onFocusChanged = this.focusChanged.event;
  private focusWhenReady = false;
  private readyTimer?: NodeJS.Timeout;
  private heard = 0;
  private reloads = 0;
  private workTargets?: boolean;
  private startupFailure?: 'setupRequired' | 'failed';
  private engineStarting = false;
  private lastStatus?: string;
  private area?: Record<string, unknown>;
  private readonly viewId = rightSide ? 'pomp.chatViewRight' : 'pomp.chatView';
  get visible() { return this.view?.visible === true; }
  private readonly colorRequests = new Map<string, (colors: Record<string, string>) => void>();
  private handshake?: Promise<void>;
  private readonly ready = new vscode.EventEmitter<void>();
  private readonly sessionReady = new vscode.EventEmitter<void>();
  private readonly shown = new vscode.EventEmitter<void>();
  /** The view came on screen. */
  readonly onShown = this.shown.event;
  /** Paths outside the workspace that the host returned for the user's own paste, drop or choice. */
  private readonly picked: Set<string>;
  private readonly message = new vscode.EventEmitter<UiFrame>();
  readonly onMessage = this.message.event;

  constructor(private readonly context: vscode.ExtensionContext, private readonly host: HostClient) {
    void vscode.commands.executeCommand('setContext', 'pomp.leftSide', !rightSide);
    this.root = vscode.Uri.joinPath(context.extensionUri, 'bundled', 'WebUI');
    this.storage = context.globalStorageUri.fsPath;
    this.picked = new Set(context.workspaceState.get<string[]>(PICKED));
    this.keeper = new FocusKeeper(context, host, this);
    context.subscriptions.push(this.message, this.ready, this.sessionReady, this.shown, this.focusChanged,
      vscode.window.registerWebviewViewProvider(this.viewId, this, { webviewOptions: { retainContextWhenHidden: true } }),
      vscode.window.onDidChangeActiveColorTheme(() => this.theme()),
      // The host knows the window only while it is active.
      vscode.window.onDidChangeWindowState(({ focused }) => { if (focused) void this.place().catch(showFailure); }),
      // The page's text field menu (`webview/context`). VS Code itself adds Cut, Copy and Paste, and runs these on the focused page.
      ...Object.entries({ chatUndo: 'undo', chatRedo: 'redo', chatCopy: 'editor.action.clipboardCopyAction', chatSelectAll: 'editor.action.selectAll' })
        .map(([id, command]) => registerCommand(`pomp.${id}`, () => vscode.commands.executeCommand(command))),
      registerCommand('pomp.chatPastePlain', () => this.pastePlain()),
      vscode.workspace.onDidChangeConfiguration(e => {
        if (this.view && this.panel && e.affectsConfiguration('pomp.language')) this.showPanel(this.view, this.panel);
      }),
      host.onStateChanged(() => {
        if (this.view) void this.load(this.view);
      }));
    host.on('ui/postMessage', ({ message }: { message: UiFrame }) => this.post(message));
    host.on('ui/dropPaths', (payload: Record<string, unknown>) => this.post({ type: 'host/drop', payload }));
    host.on('ui/postReplay', ({ frames }: { frames: UiFrame[] }) => {
      for (const frame of frames) this.post(frame);
    });
  }
  /** Tells the host where the page is, which takes the files dragged onto it. The last place counts until the mouse is over the page. */
  private async place() {
    const { area, context: { workspaceState } } = this;
    if (!this.host.ready || !area) return;
    if (!this.visible) return void await this.host.call('host/chatArea', {}).catch(() => {});
    const { windowX, ...size } = area;
    const { insets } = await this.host.call<{ insets?: object }>('host/chatArea', { processId: process.ppid, area,
      insets: workspaceState.get(PLACE) ?? (rightSide ? undefined : { left: 56, bottom: 36 }) });
    if (windowX === undefined) return;
    this.area = size;
    if (insets) await workspaceState.update(PLACE, insets);
  }
  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view;
    view.title = 'POMP';
    view.webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [this.root] };
    const visibility = view.onDidChangeVisibility(() => {
      if (this.view !== view) return;
      void this.place().catch(showFailure);
      if (view.visible) {
        if (!this.receiver) void this.load(view);
        this.shown.fire();
        return;
      }
      this.setKeyboardFocus(false); // A hidden page does not report that it lost the keyboard.
      // Nobody sees that the microphone is on.
      if (this.initialized) void this.forward({ type: 'dictation/set', payload: { requestId: randomUUID(), on: false } }).catch(showFailure);
    });
    view.onDidDispose(() => {
      visibility.dispose();
      if (this.view !== view) return;
      this.detach();
      this.view = undefined;
    });
    this.shown.fire();
    return this.load(view);
  }
  private detach() {
    this.page++;
    clearTimeout(this.readyTimer);
    this.receiver?.dispose();
    this.receiver = undefined;
    this.panel = undefined;
    this.handshake = undefined;
    this.initialized = false;
    this.setKeyboardFocus(false);
    this.workTargets = undefined;
    this.startupFailure = undefined;
    this.engineStarting = false;
    this.sessionReady.fire();
    if (this.attached && this.host.ready) {
      void this.host.call('host/uiAttached', { attached: false }).catch(error => this.host.output.write('WARNING', String(error)));
    }
    this.attached = false;
  }
  private async load(view: vscode.WebviewView): Promise<void> {
    this.detach();
    const page = this.page;
    if (!this.host.ready) {
      if (this.hostPanel()) this.showPanel(view, () => this.hostPanel());
      else view.webview.html = BLANK;
      return;
    }
    try {
      const html = await chatHtml(view.webview, this.root.fsPath);
      if (this.page !== page || !view.visible) return;
      this.receiver = view.webview.onDidReceiveMessage(raw => {
        void this.receive(raw, page).catch(error => { if (page === this.page) showFailure(error); });
      });
      view.webview.html = html;
      this.readyTimer = setTimeout(() => {
        this.host.output.write('ERROR', `The chat page did not report ready within ${READY_MS / 1000} seconds.`);
        this.pageFailed(view, () => ({
          title: t('The chat UI did not start', '채팅 화면이 시작되지 않았어요'),
          message: t('The chat page did not become ready within {0} seconds. Choose Retry, or Show log for details.',
            '채팅 페이지가 {0}초 안에 준비되지 않았어요. 다시 시도하거나 로그 보기에서 자세한 내용을 확인하세요.', READY_MS / 1000),
        }));
      }, READY_MS);
    } catch (error) {
      if (page === this.page) this.loadFailed(view, error);
    }
  }
  private loadFailed(view: vscode.WebviewView, error: unknown) {
    this.host.output.write('ERROR', `The chat page could not be loaded: ${error}`);
    this.pageFailed(view, () => ({
      title: t('The chat page could not be loaded', '채팅 페이지를 불러오지 못했어요'),
      message: t('Pomp could not load its chat UI. Choose Retry, or Show log for details.',
        'POMP 채팅을 불러오지 못했어요. 다시 시도하거나 로그 보기에서 자세한 내용을 확인하세요.'),
      details: error instanceof Error ? error.message : String(error),
    }));
  }
  private pageFailed(view: vscode.WebviewView, text: () => Omit<Panel, 'actions'>) {
    this.showPanel(view, () => ({ ...text(), actions: [this.retry(() => { this.reloads = 0; return this.load(view); }), this.showLog()] }));
  }
  private retry(run: () => unknown) { return { label: t('Retry', '다시 시도'), run }; }
  private showLog() { return { label: t('Show log', '로그 보기'), run: () => this.host.output.show(true) }; }
  /** Why the host does not run; undefined while it is starting. */
  private hostPanel(): Panel | undefined {
    const { workspace, failure, locked } = this.host;
    const restart = this.retry(() => this.host.connect(true));
    switch (workspace.obstacle) {
      case 'restricted': return { title: t('Restricted Mode', '제한 모드'), message: t('Trust this workspace to start POMP.', 'POMP를 시작하려면 작업 영역을 신뢰하세요.'),
        actions: [{ label: t('Manage Workspace Trust', '작업 영역 신뢰 관리'), run: () => workspace.select() }] };
      case 'unsupported': return { title: t('POMP cannot run in this window', '이 창에서는 POMP를 실행할 수 없어요'), message: workspace.notice, actions: [] };
      case 'choose': return { title: t('Choose a folder', '폴더를 선택하세요'), message: t('Choose the folder of this workspace that POMP works in.', '이 작업 영역에서 POMP가 작업할 폴더를 선택하세요.'),
        actions: [{ label: t('Choose Folder', '폴더 선택'), run: () => workspace.select() }] };
      case 'open': return { title: t('Open a local folder', '로컬 폴더를 여세요'), message: workspace.notice,
        actions: [{ label: t('Open Folder', '폴더 열기'), run: () => workspace.select() }] };
    }
    if (locked) return { title: t('Another POMP window is using this folder', '다른 창의 POMP가 이 폴더를 사용하고 있어요'),
      message: t('Close POMP in the other window, then choose Retry.', '다른 창의 POMP를 닫은 뒤 다시 시도하세요.'), details: workspace.root, actions: [restart, this.showLog()] };
    if (failure) {
      return { title: t('POMP could not start', 'POMP를 시작하지 못했어요'),
        message: t('The POMP host did not start or ended unexpectedly. Choose Retry, or Show log for details.', 'POMP 호스트를 시작하지 못했거나 예기치 않게 종료됐어요. 다시 시도하거나 로그 보기에서 자세한 내용을 확인하세요.'),
        details: failure, actions: [restart, this.showLog()] };
    }
  }
  private showPanel(view: vscode.WebviewView, make: () => Panel | undefined) {
    this.detach();
    const panel = make();
    if (!panel) return;
    this.panel = make;
    this.receiver = view.webview.onDidReceiveMessage(async (index: number) => {
      try { await panel.actions[index]?.run(); } catch (error) { showFailure(error); }
    });
    view.webview.html = panelHtml(panel);
  }
  /** VS Code reports no hung or crashed page, so the extension asks. A page that does not answer is loaded again. */
  private async watch(view: vscode.WebviewView, page: number) {
    const loaded = Date.now();
    const answers = async (wait: number) => {
      const asked = Date.now();
      if (view.visible) void view.webview.postMessage({ type: 'host/ping', payload: {} });
      await delay(wait);
      return !view.visible || this.heard >= asked;
    };
    while (page === this.page) {
      if (await answers(ANSWER_MS) || page !== this.page || await answers(PROBE_MS) || page !== this.page) continue;
      this.host.output.write('WARNING', 'The chat page does not answer; loading it again.');
      if (Date.now() - loaded >= STABLE_MS) this.reloads = 0;
      if (++this.reloads <= MAX_RELOADS) return this.load(view);
      return this.pageFailed(view, () => ({
        title: t('The chat page keeps stopping', '채팅 페이지가 계속 멈춰요'),
        message: t('The chat UI stopped several times. Choose Retry to start it again.', '채팅 화면이 여러 번 멈췄어요. 다시 시작하려면 다시 시도를 선택하세요.'),
      }));
    }
  }
  async focus(requireReady = true) {
    const epoch = this.host.generation;
    await vscode.commands.executeCommand(`${this.viewId}.focus`);
    if (requireReady) {
      await this.host.ensureReady();
      if (!this.initialized) await new Promise<void>((resolve, reject) => {
        const subscription = this.ready.event(() => { clearTimeout(timeout); subscription.dispose(); resolve(); });
        const timeout = setTimeout(() => { subscription.dispose(); reject(new Error(t('Chat did not become ready.', '채팅을 준비하지 못했습니다.'))); }, 15000);
      });
      if (epoch !== this.host.generation || !this.initialized) throw new vscode.CancellationError();
    }
    if (this.initialized) this.post({ type: 'host/focus', payload: {} });
    else this.focusWhenReady = true;
  }
  /** Chat to editor when the chat has the keyboard, otherwise to the chat. */
  async toggleFocus() {
    if (!this.keyboardFocus) return this.focus(this.host.ready);
    this.keeper.userLeftChat();
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
  }
  /**
   * Once per installation: the right side bar can be closed, and then nothing on screen shows that the chat is there.
   * Also once per folder without VS Code's own chat: VS Code opens the bar for a new folder, but leaves it empty.
   */
  async introduce() {
    if (!rightSide) return;
    const { globalState, workspaceState } = this.context, key = 'pomp.introduced';
    const settings = vscode.workspace.getConfiguration();
    const emptyBar = vscode.workspace.workspaceFolders?.length && !workspaceState.get(key)
      && settings.get('chat.disableAIFeatures') && settings.get('workbench.secondarySideBar.defaultVisibility') !== 'hidden';
    if (globalState.get(key) && !emptyBar) return;
    await Promise.all([globalState.update(key, true), workspaceState.update(key, true)]);
    await vscode.commands.executeCommand(`${this.viewId}.focus`, { preserveFocus: true });
  }
  /** The views on the left, under the POMP button of the Activity Bar. */
  private readonly left = new Set<vscode.TreeView<unknown>>();
  /** The POMP button shows these views. The chat it stands for comes up on the right, but not again when the user only opens another section. */
  opensWith(view: vscode.TreeView<unknown>) {
    this.left.add(view);
    return view.onDidChangeVisibility(({ visible }) => {
      if (visible && rightSide && !this.visible && ![...this.left].some(other => other !== view && other.visible)) void vscode.commands.executeCommand(`${this.viewId}.focus`, { preserveFocus: true }).then(undefined, showFailure);
    });
  }
  private setKeyboardFocus(focused: boolean) {
    if (this.keyboardFocus === focused) return;
    this.keyboardFocus = focused;
    this.focusChanged.fire(focused);
  }
  /** Back to the field of the page that had the focus last. */
  async restoreFocus() {
    // Focusing the field that already has the keyboard would end an IME composition.
    if (this.keyboardFocus) return;
    await vscode.commands.executeCommand(`${this.viewId}.focus`);
    this.post({ type: 'host/restoreFocus', payload: {} });
  }
  /** Into the focused field of the page. */
  async pastePlain() {
    const text = await vscode.env.clipboard.readText();
    if (text) this.post({ type: 'host/insertText', payload: { text } });
  }
  sessionChanged() {
    this.sessionReady.fire();
  }
  private startupError() {
    // The user can change the language while the same failure is still active.
    return new Error(this.startupFailure === 'setupRequired'
      ? t('Set up a model in POMP chat before asking a question.', '질문하기 전에 POMP 채팅에서 모델을 설정하세요.')
      : t('POMP could not start. Check the chat for details.', 'POMP 시작에 실패했습니다. 채팅에서 원인을 확인하세요.'));
  }
  async waitForSession(current: () => string) {
    // host/status can carry the first ID before or after the view receives host/hello.
    if (this.startupFailure) throw this.startupError();
    if (current() && this.workTargets !== undefined) return current();
    const page = this.page;
    return new Promise<string>((resolve, reject) => {
      const subscription = this.sessionReady.event(() => {
        if (page === this.page && !this.startupFailure && (!current() || this.workTargets === undefined)) return;
        clearTimeout(timer);
        subscription.dispose();
        if (page !== this.page) reject(new vscode.CancellationError());
        else if (this.startupFailure) reject(this.startupError());
        else resolve(current());
      });
      let timer: NodeJS.Timeout;
      const wait = () => {
        timer = setTimeout(() => {
          // The first start also installs omp, which can take many minutes. The host ends every start itself: ready or failed.
          if (this.engineStarting) return wait();
          subscription.dispose();
          reject(new Error(t('Conversation is not ready.', '대화가 준비되지 않았습니다.')));
        }, 100_000); // A failed start rejects at once. The host gives a slow engine 90 s.
      };
      wait();
    });
  }
  requireWorkTargets() {
    if (!this.initialized || !this.workTargets) throw new Error(t('Update the POMP host to use work targets.', '작업 대상을 사용하려면 POMP 호스트를 업데이트하세요.'));
  }
  /** The current theme as `#rrggbb` by role. Only the page can read it; without one, what it last said about this theme, else VS Code's default theme. */
  async themeColors() {
    const key = `pomp.colors.${vscode.workspace.getConfiguration('workbench').get('colorTheme')}.${vscode.window.activeColorTheme.kind}`;
    const requestId = randomUUID();
    const colors = this.initialized && await new Promise<Record<string, string> | undefined>(resolve => {
      const timer = setTimeout(resolve, 1000, undefined);
      this.colorRequests.set(requestId, answer => { clearTimeout(timer); resolve(answer); });
      this.post({ type: 'host/themeColors', payload: { requestId } });
    });
    this.colorRequests.delete(requestId);
    if (!colors) return this.context.globalState.get<Record<string, string>>(key) ?? defaultColors[vscode.window.activeColorTheme.kind] ?? {};
    void this.context.globalState.update(key, colors);
    return colors;
  }
  private theme() {
    const kinds = { [vscode.ColorThemeKind.Light]: 'light', [vscode.ColorThemeKind.Dark]: 'dark',
      [vscode.ColorThemeKind.HighContrast]: 'high-contrast', [vscode.ColorThemeKind.HighContrastLight]: 'high-contrast-light' };
    this.post({ type: 'host/theme', payload: { kind: kinds[vscode.window.activeColorTheme.kind] } });
  }
  private post(message: UiFrame) {
    if (!this.attached || !this.view) return;
    if (message.type === 'bridge/state') {
      this.startupFailure = message.payload?.state !== 'failed' ? undefined
        : message.payload.reason === 'setupRequired' ? 'setupRequired' : 'failed';
      this.engineStarting = ['starting', 'handshaking', 'reconnecting'].includes(String(message.payload?.state));
      this.sessionReady.fire();
    }
    if (message.type === 'host/hello') {
      this.workTargets = message.payload?.workTargets === true;
      this.sessionReady.fire();
    }
    if (message.type === 'workspace/files' || message.type === 'composer/prefill' || message.type === 'ui/pasteFilesResult') {
      const { files, requestFiles, inlinePaths } = message.payload ?? {}, { size } = this.picked;
      const pick = (path: unknown) => { if (typeof path === 'string' && !contains(this.host.workspace.root, path)) this.picked.add(path); };
      for (const list of [files, requestFiles]) if (Array.isArray(list)) for (const { fullPath } of list) pick(fullPath);
      if (Array.isArray(inlinePaths)) inlinePaths.forEach(pick);
      if (this.picked.size !== size) {
        for (const path of this.picked) if (this.picked.size > MAX_PICKED) this.picked.delete(path); else break;
        void this.context.workspaceState.update(PICKED, [...this.picked]);
      }
    }
    this.message.fire(message);
    void this.view.webview.postMessage(message);
  }
  private async attach(view: vscode.WebviewView, page: number, message: UiFrame) {
    clearTimeout(this.readyTimer);
    this.attached = true;
    await this.host.call('host/uiAttached', { attached: true });
    if (page !== this.page) return;
    this.theme();
    await this.forward(message);
    if (page !== this.page) return;
    this.initialized = true;
    this.ready.fire();
    void this.themeColors();
    void this.watch(view, page);
    if (this.focusWhenReady) this.post({ type: 'host/focus', payload: {} });
    this.focusWhenReady = false;
  }
  private reject(raw: unknown, reason: string) {
    const { type, payload } = (raw ?? {}) as UiFrame;
    const { requestId, sessionId } = payload ?? {};
    if ((type === 'ui/dropFiles' || type === 'ui/pasteFiles') && validId(requestId) && validId(sessionId)) {
      this.post({ type: 'ui/pasteFilesResult', payload: { requestId, sessionId, files: [], error: reason } });
      return;
    }
    if (type === 'advisors/command' && validId(requestId)) {
      this.post({ type: 'advisors/reply', payload: { requestId, ok: false, error: reason } });
      return;
    }
    const id = payload?.clientMessageId;
    if ((type === 'chat/send' || type === 'chat/steer') && typeof id === 'string' && id && id.length <= 512) {
      this.post({ type: 'error', payload: { code: 'queue_rejected', clientMessageId: id, message: reason, retryable: false } });
      return;
    }
    throw new Error(reason);
  }
  private async forward(message: UiFrame) {
    const page = this.page;
    // A timeout is not proof of rejection. Never roll back an ambiguous delivery or an admission on another page.
    const targets = message.payload?.requestFiles;
    const chosen = Array.isArray(targets) ? targets.filter(({ path, range }) => !range && this.picked.has(path)).map(({ path }) => path) : undefined;
    const response = await this.host.call<{ accepted: boolean }>('host/uiMessage', { message, chosen });
    if (response.accepted === false && page === this.page) this.reject(message, t('The host rejected the chat message.', '호스트에서 채팅 메시지를 거부했습니다.'));
  }
  private async receive(raw: unknown, page: number) {
    if (!this.host.ready || page !== this.page) return;
    this.heard = Date.now();
    let message: UiFrame | undefined;
    try { message = validateFrame(raw, this.host.workspace.root, this.picked, this.storage); }
    catch (error) { return this.reject(raw, error instanceof Error ? error.message : String(error)); }
    if (!message) return this.reject(raw, t('Invalid or oversized chat message.', '채팅 메시지의 형식 또는 크기를 확인하세요.'));
    const { type, payload = {} } = message;
    if (type === 'ui/pong') return;
    if (type === 'ui/reload') return this.load(this.view!);
    if (type === 'ui/focusState') {
      const focus = payload as PageFocus;
      if (typeof focus.focused === 'boolean') this.setKeyboardFocus(focus.focused);
      return this.keeper.pageFocus(focus);
    }
    if (type === 'ui/ready') {
      const view = this.view!;
      this.handshake ??= this.attach(view, page, message).catch(error => {
        if (page === this.page && !(error instanceof vscode.CancellationError)) this.loadFailed(view, error);
      });
      return this.handshake;
    }
    // Mount effects can arrive before the host has answered ui/ready. Never serialize turns or approvals.
    if (!this.handshake) return;
    if (!this.initialized) await this.handshake;
    if (page !== this.page || !this.initialized) return;
    switch (type) {
      case 'ui/composerIme':
        // The input mode belongs to the window, not to a workspace. Losing one observation is harmless.
        await this.host.call('host/composerIme', { action: payload.action, processId: process.ppid }).catch(error => this.host.output.write('WARNING', String(error)));
        return;
      case 'ui/chatArea':
        this.area = payload;
        return this.place();
      case 'ui/themeColors': this.colorRequests.get(payload.requestId as string)?.(payload.colors as Record<string, string>); return;
      case 'chat/send': case 'chat/steer':
        if (!this.workTargets && (payload.readOnly || payload.editorSnapshot || Array.isArray(payload.requestFiles) &&
            payload.requestFiles.some(item => item.range || item.strict || item.projectPath))) {
          return this.reject(message, t('This host cannot preserve the work scope.', '현재 호스트는 이 작업 범위를 유지할 수 없습니다.'));
        }
        break;
      case 'ui/toggleFocus':
        this.setKeyboardFocus(true);
        return this.toggleFocus();
      case 'ui/pastePlain': return this.pastePlain();
      case 'ui/openExternal': if (typeof payload.url === 'string') await openExternal(payload.url); return;
      case 'ui/status': {
        if (typeof payload.text !== 'string') return;
        const line = payload.text.replace(/[\p{Cc}\u2028\u2029 ]+/gu, ' ').trim();
        if (!line) return;
        const text = line.slice(0, 300).replace(/[\ud800-\udbff]$/, '');
        if (text !== this.lastStatus) {
          this.lastStatus = text;
          if (payload.level === 'error' || payload.level === 'warning') {
            this.host.output.write(payload.level === 'error' ? 'WARNING' : 'INFO', `Chat page: ${text}`);
          }
        }
        showStatus(`POMP: ${text}`);
        return;
      }
      case 'ui/dropFiles': case 'ui/pasteFiles': {
        const { requestId, sessionId, paths } = payload;
        let files: unknown[];
        try {
          ({ files } = type === 'ui/pasteFiles' ? await this.host.call<{ files: unknown[] }>('host/pasteFiles')
            : await this.host.call<{ files: unknown[] }>('host/dropFiles', paths ? { paths } : { files: (payload.files as DropContent[])
              .map(({ data, ...file }) => ({ ...file, data: data && Buffer.from(data).toString('base64') })) }));
        } catch (error) {
          if (page === this.page) this.reject(message, error instanceof Error ? error.message : String(error));
          return;
        }
        if (page !== this.page) return;
        if (requestId) this.post({ type: 'ui/pasteFilesResult', payload: { requestId, sessionId, files } });
        else if (files.length) this.post({ type: 'composer/prefill', payload: { files } });
        return;
      }
    }
    await this.forward(message);
  }
}
