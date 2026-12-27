// node --test tests/ui-routing.mjs — exercise the extension boundary without launching an IDE.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { compileFunction } from 'node:vm';

const requireExtension = createRequire(new URL('../extension/package.json', import.meta.url));
const ts = requireExtension('typescript');
const modules = new Map();
function load(source, base = import.meta.url) {
  const url = new URL(`${source}.ts`, base);
  if (modules.has(url.href)) return modules.get(url.href);
  const { outputText } = ts.transpileModule(readFileSync(url, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  modules.set(url.href, exports);
  compileFunction(outputText, ['exports', 'require'])(exports,
    id => id === 'vscode' ? vscode : id.endsWith('.json') ? { default: JSON.parse(readFileSync(new URL(id, url), 'utf8')) } : id.startsWith('.') ? load(id, url) : requireExtension(id));
  return exports;
}

const noop = () => {};
const providers = new Map();
const fire = {};
const event = name => listener => { fire[name] = listener; };
const vscode = {
  version: '1.151.1',
  env: { language: 'en' }, EventEmitter: class { fire() {} }, Position: class {}, Range: class {},
  Uri: { file: fsPath => ({ scheme: 'file', fsPath }), from: uri => uri, joinPath: (uri, ...parts) => ({ fsPath: join(uri.fsPath, ...parts) }) },
  workspace: {
    getConfiguration: () => ({ get: () => 'en' }), registerTextDocumentContentProvider: (scheme, provider) => providers.set(scheme, provider),
    onDidChangeConfiguration: noop, onDidSaveTextDocument: noop, onDidOpenTextDocument: noop, onDidCloseTextDocument: noop, onDidChangeTextDocument: noop,
  },
  window: { registerWebviewViewProvider: noop, onDidChangeActiveColorTheme: noop, onDidChangeActiveTextEditor: noop, setStatusBarMessage: () => ({ dispose: noop }),
    state: { focused: true }, activeColorTheme: { kind: 2 }, onDidChangeWindowState: listener => { const earlier = fire.onDidChangeWindowState; fire.onDidChangeWindowState = state => { earlier?.(state); listener(state); }; }, onDidChangeTextEditorSelection: event('onDidChangeTextEditorSelection') },
  tasks: { onDidStartTask: event('onDidStartTask'), onDidEndTask: event('onDidEndTask') },
  debug: { onDidStartDebugSession: noop, onDidTerminateDebugSession: noop, onDidChangeActiveStackItem: noop },
  TextEditorSelectionChangeKind: { Mouse: 2 }, ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 }, CancellationError: class extends Error {},
  commands: { executeCommand: async () => {}, registerCommand: () => ({ dispose() {} }) },
};
const { validateFrame } = load('../extension/src/webview/security');
const { ChatViewProvider } = load('../extension/src/webview/chatViewProvider');
const { WorkspaceManager } = load('../extension/src/workspace/workspaceManager');
const { registerEditor } = load('../extension/src/adapters/editorAdapter');
const { workspacePath } = load('../extension/src/workspace/paths');
const { envelopeRejection } = load('../src/Pomp.WebUI/src/limits');

function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), 'pomp-ui-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, 'workspace'), storage = join(temp, 'storage');
  mkdirSync(root);
  const stored = new Map();
  const context = { workspaceState: { get: key => stored.get(key), update: (key, value) => stored.set(key, value) }, extensionUri: vscode.Uri.file(temp), globalStorageUri: vscode.Uri.file(storage), subscriptions: [],
    asAbsolutePath: name => join(temp, name) };
  const handlers = new Map();
  const host = { ready: true, onStateChanged: noop, on: (method, fn) => handlers.set(method, fn),
    workspace: { root, onChange: noop, path: file => workspacePath(root, file) } };
  const write = (dir, name) => {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, name); writeFileSync(file, name); return file;
  };
  return { root, storage, host, context, handlers, write, agent: join(storage, 'profile', '.omp', 'agent'),
    exports: join(storage, 'data', 'exports'), skills: join(temp, 'bundled', 'omp-extension', 'catalog', 'skills') };
}

function chat(t) {
  const { root, host, context } = fixture(t);
  const view = new ChatViewProvider(context, host);
  const posted = [], calls = [];
  view.view = { webview: { postMessage: message => posted.push(message) } };
  view.attached = view.initialized = true;
  view.handshake = Promise.resolve();
  host.call = async (method, params) => { calls.push([method, params]); return host.answer(method, params); };
  const send = (type, payload) => view.receive({ type, payload }, view.page);
  return { root, host, context, view, posted, calls, send };
}

test('a refused drop and a failed paste release only the originating reservation', async t => {
  const { root, host, posted, calls, send } = chat(t);
  host.answer = method => { throw new Error(method + ' failed'); };
  for (const [type, body] of [['ui/dropFiles', { paths: ['relative'] }], ['ui/dropFiles', { paths: ['\\\\.\\pipe\\x'] }], ['ui/dropFiles', {}],
    ['ui/dropFiles', { files: [{ name: 'a', size: '1', lastModified: 0 }] }], ['ui/pasteFiles', { paths: [join(root, 'a')] }],
    ['ui/dropFiles', { paths: [join(root, 'missing')] }], ['ui/pasteFiles', {}]]) {
    const requestId = `drop-${posted.length}`;
    await send(type, { requestId, sessionId: 'original', ...body });
    const result = posted.at(-1);
    assert.equal(result.type, 'ui/pasteFilesResult');
    assert.deepEqual([result.payload.requestId, result.payload.sessionId, result.payload.files], [requestId, 'original', []]);
    assert.ok(result.payload.error);
  }
  assert.equal(posted.length, 7);
  assert.deepEqual(calls.map(([method]) => method), ['host/dropFiles', 'host/pasteFiles'], 'a malformed drop never reaches the host');
});

test('only a path the host returned for a paste, drop or choice can be attached from outside the workspace', async t => {
  const { root, host, context, posted, calls, send } = chat(t);
  const outside = join(root, '..', 'private.txt'), attach = path => send('workspace/countDraftTokens', { attachments: [{ path }] });
  await assert.rejects(attach(outside));
  host.answer = () => ({ files: [] });
  await send('ui/dropFiles', { paths: [outside] });
  await assert.rejects(attach(outside), undefined, 'naming a path does not make it valid');
  assert.deepEqual(posted, [], 'a folder is left out without a word');
  host.answer = () => ({ files: [{ path: outside, fullPath: outside }], accepted: true });
  await send('ui/dropFiles', { files: [{ name: 'private.txt', size: 2, lastModified: 5, data: new TextEncoder().encode('hi').buffer }] });
  assert.deepEqual(calls.at(-1), ['host/dropFiles', { files: [{ name: 'private.txt', size: 2, lastModified: 5, data: 'aGk=' }] }]);
  assert.deepEqual(posted, [{ type: 'composer/prefill', payload: { files: [{ path: outside, fullPath: outside }] } }]);
  await attach(outside);
  assert.equal(calls.at(-1)[0], 'host/uiMessage');
  await attach(join(root, 'gone', 'deleted.txt'));
  const next = new ChatViewProvider(context, host);
  next.view = {};
  await next.receive({ type: 'workspace/countDraftTokens', payload: { attachments: [{ path: outside }] } }, next.page);
  assert.equal(calls.at(-1)[0], 'host/uiMessage', 'a message recalled in the next window keeps its attachment');
});

test('the focus returns to the chat after a build that began there, not after the user clicked elsewhere', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  const { host, view, posted, send } = chat(t);
  const settle = async () => { for (let i = 0; i < 60; i++) { t.mock.timers.tick(100); await null; await null; } };
  const execution = { task: { isBackground: false } };
  const run = async leave => {
    posted.length = 0;
    await send('ui/focusState', { focused: true });
    fire.onDidStartTask({ execution });
    await leave();
    fire.onDidEndTask({ execution });
    await settle();
    return posted.filter(message => message.type === 'host/restoreFocus').length;
  };
  host.answer = () => ({ clicked: false, ctrl: false });
  const lose = () => send('ui/focusState', { focused: false });
  assert.ok(await run(lose) > 0, 'VS Code moved the focus itself');
  assert.equal(await run(async () => {}), 0, 'the chat still has it');
  assert.equal(await run(async () => { host.answer = () => ({ clicked: true, ctrl: false }); await lose(); }), 0, 'a click on another pane');
  host.answer = () => ({ clicked: false, ctrl: false });
  assert.equal(await run(async () => { await lose(); fire.onDidChangeTextEditorSelection({ kind: 2 }); }), 0, 'a click in the editor');
  assert.equal(await run(async () => { await view.toggleFocus(); await lose(); }), 0, 'the focus toggle');
  assert.ok(await run(async () => { await view.toggleFocus(); await lose(); await send('ui/focusState', { focused: true, clicked: true }); await lose(); }) > 0, 'a click back into the chat');
  vscode.window.state.focused = false;
  assert.equal(await run(lose), 0, 'the started program is in front');
  vscode.window.state.focused = true;
  fire.onDidChangeWindowState({ focused: true });
  await settle();
  assert.ok(posted.some(message => message.type === 'host/restoreFocus'), 'coming back to VS Code');
});

test('a page that never reports ready or stops answering is replaced by the panel, whose Retry loads it again', async t => {
  const { host, context } = fixture(t);
  const web = join(context.extensionUri.fsPath, 'bundled', 'WebUI');
  mkdirSync(web, { recursive: true });
  writeFileSync(join(web, 'index.html'), '<html><head></head><body>WEBUI</body></html>');
  Object.assign(host, { call: async () => ({ accepted: true }), output: { write: noop, show: noop } });
  context.globalState = { get: () => ({}), update: noop };
  const view = new ChatViewProvider(context, host);
  t.after(() => view.detach());
  let receive, answers = true, loads = 0;
  const webview = { cspSource: 'x', asWebviewUri: uri => uri, onDidReceiveMessage: listener => { receive = listener; return { dispose: noop }; },
    set html(value) { this.text = value; if (value.includes('WEBUI')) loads++; },
    postMessage(message) { if (message.type === 'host/ping' && answers) receive({ type: 'ui/pong', payload: {} }); } };
  // File reads finish outside the mocked clock.
  const io = () => new Promise(done => setImmediate(() => setImmediate(done)));
  const shown = text => webview.text.includes(text);
  const until = async count => { for (let i = 0; i < 1000 && loads < count; i++) await io(); assert.equal(loads, count); };
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const pass = async seconds => { for (let i = 0; i < seconds; i++) { t.mock.timers.tick(1000); await io(); } };
  await view.resolveWebviewView({ webview, visible: true, onDidChangeVisibility: noop, onDidDispose: noop });
  assert.ok(shown('WEBUI'));
  await pass(19); assert.ok(shown('WEBUI'));
  await pass(1); assert.ok(shown('did not become ready within 20 seconds') && shown('Retry') && shown('Show log'));
  await receive(0);
  await until(2);
  receive({ type: 'ui/ready', payload: {} }); await io();
  await pass(40); assert.ok(loads === 2 && shown('WEBUI'), 'a page that answers stays');
  answers = false;
  await pass(24);
  for (const count of [3, 4, 5]) {
    await until(count);
    receive({ type: 'ui/ready', payload: {} }); await io();
    await pass(24);
  }
  assert.ok(shown('keeps stopping'), 'not forever');
});

test('a window without a folder works in one of POMP\'s own, and other folders come and go without a restart', t => {
  const { context, storage, root } = fixture(t);
  const saved = new Map(), item = { show() { this.visible = true; }, hide() { this.visible = false; } };
  const folder = path => ({ name: path, uri: vscode.Uri.file(path) });
  Object.assign(vscode.window, { createStatusBarItem: () => item });
  Object.assign(vscode.workspace, { isTrusted: true, workspaceFolders: undefined, onDidGrantWorkspaceTrust: event('trust'), onDidChangeWorkspaceFolders: event('folders') });
  vscode.StatusBarAlignment = {};
  context.workspaceState = { get: (key, initial) => saved.get(key) ?? initial, update: async (key, value) => saved.set(key, value) };
  let changes = 0;
  const window = () => { const manager = new WorkspaceManager(context); manager.changed.fire = () => changes++; return manager; };
  let manager = window();
  assert.equal(manager.root, join(storage, 'data', 'workspace'));
  assert.ok(manager.available && !item.visible);
  assert.deepEqual([manager.folder, manager.params.workspaceRoots], [undefined, [manager.root]]);
  assert.ok(manager.nextFallback());
  assert.deepEqual([manager.root, manager.generation, changes], [join(storage, 'data', 'workspace-2'), 2, 0], 'the host moves on inside the same start');
  assert.equal(window().root, manager.root, 'a reloaded window keeps its folder');

  const [a, b] = ['a', 'b'].map(name => folder(join(root, name)));
  vscode.workspace.workspaceFolders = [a, b];
  manager = window();
  assert.deepEqual([manager.root, manager.obstacle, item.visible, manager.nextFallback()], ['', 'choose', true, false]);
  manager.update(a.uri.fsPath);
  const { generation } = manager;
  changes = 0;
  vscode.workspace.workspaceFolders = [a]; fire.folders();
  assert.equal(item.visible, false);
  vscode.workspace.workspaceFolders = [b, a]; fire.folders();
  assert.deepEqual([manager.root, manager.generation, changes, item.visible], [a.uri.fsPath, generation, 0, true]);
  vscode.workspace.workspaceFolders = [b]; fire.folders();
  assert.deepEqual([manager.root, changes], [b.uri.fsPath, 1]);
  vscode.workspace.isTrusted = false; fire.trust();
  assert.deepEqual([manager.obstacle, changes, item.visible], ['restricted', 2, true]);
});

test('a basket of 501 picked paths can be counted and sent without relaxing work targets or path checks', t => {
  const { root } = fixture(t);
  const attachments = Array.from({ length: 501 }, (_, n) => ({ path: join(root, `a${n}`) }));
  const picked = new Set(attachments.map(item => item.path));
  const drop = validateFrame({ type: 'ui/dropFiles', payload: { paths: [...picked] } }, root, picked);
  assert.deepEqual(drop?.payload.paths, [...picked]);
  for (const type of ['workspace/countDraftTokens', 'workspace/countBasketTokens', 'chat/send', 'chat/steer']) {
    const payload = { sessionId: 's', clientMessageId: 'm', attachments };
    assert.ok(validateFrame({ type, payload }, root, picked), type);
    assert.throws(() => validateFrame({ type, payload: { ...payload, requestFiles: attachments } }, root, picked));
    assert.throws(() => validateFrame({ type, payload: { ...payload, attachments: [...attachments, { path: join(root, '..', 'secret') }] } }, root, picked));
  }
});

test('page and extension measure the UI envelope in UTF-16 characters including JSON.NET separator escapes', () => {
  const frame = { type: 'ui/log', payload: { message: '' } };
  const room = 4_000_000 - JSON.stringify(frame).length;
  frame.payload.message = '한'.repeat(room);
  assert.equal(envelopeRejection(frame), null);
  assert.ok(validateFrame(frame, '', new Set()));
  frame.payload.message += 'x';
  assert.equal(envelopeRejection(frame)?.reason, 'tooLargeEncoded');
  assert.equal(validateFrame(frame, '', new Set()), undefined);
  frame.payload.message = '\u2028'.repeat(670_000);
  assert.equal(envelopeRejection(frame)?.reason, 'tooLargeEncoded');
  assert.equal(validateFrame(frame, '', new Set()), undefined);
});

test('only user advisor open may carry the exact profile WATCHDOG outside the workspace', t => {
  const { root, storage, agent, write } = fixture(t);
  const watchdog = write(agent, 'WATCHDOG.yaml');
  const accepts = (payload, type = 'advisors/command') => {
    try { return !!validateFrame({ type, payload }, root, new Set(), storage); } catch { return false; }
  };
  const open = { action: 'open', scope: 'user', path: watchdog, requestId: 'r' };
  assert.ok(accepts(open));
  assert.ok(accepts({ ...open, scope: 'project', path: write(root, 'WATCHDOG.yml') }));
  assert.ok(!accepts(open, 'preview/open'));
  for (const patch of [{ scope: 'project' }, { scope: undefined }, { action: 'save' }, { path: write(agent, 'config.yml') },
    { path: write(join(agent, 'other'), 'WATCHDOG.yml') }, { path: `${agent}/other/../WATCHDOG.yaml` }]) assert.ok(!accepts({ ...open, ...patch }));
});

test('editor opens direct profile advisors, history exports and read-only bundled skills, not neighboring files or junctions', async t => {
  const { host, context, handlers, agent, exports, skills, write } = fixture(t);
  const shown = [];
  vscode.window.showTextDocument = async uri => {
    shown.push(uri.scheme === 'file' ? uri.fsPath : await providers.get(uri.scheme).provideTextDocumentContent(uri));
  };
  registerEditor(context, host);
  const open = path => handlers.get('vscode/editor.openDocument')({ path });
  const watchdog = write(agent, 'WATCHDOG.yml');
  const history = write(exports, 'advisor-test-name-20260501-130001.md');
  const skill = write(join(skills, 'test-name'), 'SKILL.md');
  for (const file of [watchdog, history, skill]) assert.ok((await open(file)).opened);
  assert.deepEqual(shown, [watchdog, history, 'SKILL.md']);
  symlinkSync(join(skills, 'test-name'), join(skills, 'link'), 'junction');
  for (const path of [write(agent, 'tokens.json'), write(exports, 'advisor-foo.md'), write(join(exports, 'other'), 'advisor-test-20260501-130001.md'),
    write(join(skills, 'test-name'), 'README.md'), write(join(skills, 'other', 'folder'), 'SKILL.md'), join(skills, 'link', 'SKILL.md')]) {
    await assert.rejects(async () => open(path));
  }
  assert.equal(shown.length, 3);
});
