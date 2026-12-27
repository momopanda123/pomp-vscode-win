import { strict as assert } from 'node:assert';
import { EventEmitter as NodeEvents } from 'node:events';
import Module from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { mock } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import type * as vs from 'vscode';
import type * as contextCommands from '../../src/features/contextCommands';
import type { LineButtons } from '../../src/features/lineButtons';
import type * as liveEdits from '../../src/features/liveEdits';
import type { HostClient } from '../../src/rpc/hostClient';
import type * as chatViewProvider from '../../src/webview/chatViewProvider';

/** The private members of the chat view that stand in for what VS Code and its page would do. */
interface ChatPage {
  page: number; view?: unknown; attached: boolean;
  detach(): void;
  receive(raw: unknown, page: number): Promise<void>;
}
interface LiveState {
  editorFocused: boolean;
  tooltip(document: unknown, change: unknown, line: number): { value: string; isTrusted: unknown };
}

/** Just enough of VS Code and of the popup process to run the real features. */
const listeners = new Map<string, ((value?: unknown) => unknown)[]>();
const commands = new Map<string, (...args: unknown[]) => Promise<unknown>>();
const executed: string[] = [];
const settings: Record<string, unknown> = {};
const spawned: FakeChild[] = [];

const event = (name: string) => (listener: (value?: unknown) => unknown) => {
  listeners.set(name, [...listeners.get(name) ?? [], listener]);
  return { dispose() {} };
};
const fire = (name: string, value?: unknown) => { for (const listener of listeners.get(name) ?? []) listener(value); };
/** Every `onDid…` of a namespace or view records its listener. */
const evented = <T extends object>(scope: string, members: T) => new Proxy(members, {
  get: (target, key) => key in target ? Reflect.get(target, key) : String(key).startsWith('onDid') ? event(`${scope}.${String(key)}`) : undefined,
});

class Emitter {
  private readonly all = new Set<(value: unknown) => void>();
  readonly event = (listener: (value: unknown) => void) => { this.all.add(listener); return { dispose: () => { this.all.delete(listener); } }; };
  fire(value?: unknown) { for (const listener of this.all) listener(value); }
  dispose() { this.all.clear(); }
}

const vscode = {
  version: '1.106.0',
  env: { language: 'en' },
  EventEmitter: Emitter,
  Disposable: class { constructor(readonly dispose: () => void) {} },
  CancellationError: class extends Error {},
  MarkdownString: class {
    isTrusted?: unknown;
    constructor(public value = '') {}
    appendText(text: string) { this.value += text; return this; }
  },
  Position: class { constructor(readonly line: number, readonly character: number) {} },
  Range: class {},
  ThemeColor: class {},
  Uri: {
    file: (fsPath: string) => ({ scheme: 'file', fsPath }),
    parse: (value: string) => ({ toString: () => value }),
    joinPath: (uri: { fsPath: string }, ...parts: string[]) => ({ fsPath: join(uri.fsPath, ...parts) }),
  },
  TextEditorSelectionChangeKind: { Keyboard: 1, Mouse: 2, Command: 3 },
  ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
  DecorationRangeBehavior: {}, OverviewRulerLane: {}, SymbolKind: {}, FileType: { File: 1, Directory: 2 },
  commands: {
    registerCommand: (id: string, run: (...args: unknown[]) => Promise<unknown>) => { commands.set(id, run); return { dispose() {} }; },
    executeCommand: async (id: string) => { executed.push(id); },
  },
  workspace: evented('workspace', {
    textDocuments: [],
    fs: { stat: async () => ({ type: 2 }) },
    getConfiguration: () => ({ get: (_key: string, fallback?: unknown) => fallback, inspect: (key: string) => ({ globalValue: settings[key] }) }),
  }),
  window: evented('window', {
    state: { focused: true },
    visibleTextEditors: [],
    activeColorTheme: { kind: 2 },
    setStatusBarMessage: () => ({ dispose() {} }),
    createTextEditorDecorationType: () => ({ key: 'type', dispose() {} }),
    createTreeView: () => evented('tree', { selection: [], visible: false }),
    registerWebviewViewProvider: () => ({ dispose() {} }),
  }),
  extensions: evented('extensions', {}),
  tasks: evented('tasks', {}),
  debug: evented('debug', {}),
};

class FakeChild extends NodeEvents {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  written = '';
  ended = false;
  readonly stdin = {
    on: () => undefined,
    write: (text: string) => { this.written += text; return true; },
    // The real window exits when its input ends.
    end: () => { if (!this.ended) { this.ended = true; setImmediate(() => this.emit('close', 0)); } },
  };
  constructor(readonly args: string[]) { super(); }
}

type Load = (request: string, ...rest: unknown[]) => unknown;
const loader = Module as unknown as { _load: Load };
let load: Load;
let features: { context: typeof contextCommands; live: typeof liveEdits; chat: typeof chatViewProvider };

describe('POMP popup, Live focus and Live mark behaviour', () => {
  before(() => {
    load = loader._load;
    const real = load;
    loader._load = function (this: unknown, request: string, ...rest: unknown[]) {
      if (request === 'vscode') return vscode;
      if (request === 'node:child_process') return { spawn: (_file: string, args: string[]) => { const child = new FakeChild(args); spawned.push(child); return child; } };
      return real.call(this, request, ...rest);
    };
    features = {
      context: require('../../src/features/contextCommands'),
      live: require('../../src/features/liveEdits'),
      chat: require('../../src/webview/chatViewProvider'),
    };
  });
  after(() => { loader._load = load; });
  beforeEach(() => {
    listeners.clear();
    commands.clear();
    executed.length = spawned.length = 0;
    for (const key of Object.keys(settings)) delete settings[key];
  });

  describe('"To Agent or Team" popup', () => {
    const root = tmpdir(), folder = join(root, 'pomp-popup');
    const targets = [{ kind: 'agent', id: 'a1', title: 'Agent one', recent: true }];
    function fixture() {
      const gate = () => {
        let resolve!: (value?: unknown) => void, reject!: (error: Error) => void;
        // The extension runs on Node 20, which has no `Promise.withResolvers`.
        const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
        return { promise, resolve, reject };
      };
      const ready = gate(), list = gate(), colors = gate();
      const sent: [string, { target?: unknown }][] = [];
      const host = {
        ready: true, generation: 1,
        workspace: { root, generation: 1, available: true, owns: () => false, onChange: () => ({ dispose() {} }) },
        ensureReady: () => ready.promise,
        on() {}, onStateChanged: () => ({ dispose() {} }),
        command: async (name: string, args: { target?: unknown }) => {
          if (name === 'listSendTargets') return list.promise;
          sent.push([name, args]);
          return {};
        },
      };
      const chat = {
        themeColors: () => colors.promise, focus: async () => {}, waitForSession: async () => 's', requireWorkTargets() {}, opensWith: () => ({ dispose() {} }),
      };
      features.context.registerContextCommands({ subscriptions: [], asAbsolutePath: (name: string) => name } as unknown as vs.ExtensionContext,
        host as unknown as HostClient, chat as unknown as chatViewProvider.ChatViewProvider, () => 's');
      const run = () => commands.get('pomp.explorerTarget')!(vscode.Uri.file(folder));
      return { ready, list, colors, sent, run };
    }
    const settle = async () => { for (let i = 0; i < 5; i++) await tick(); };

    for (const stage of ['ready', 'list', 'colors'] as const) {
      it(`starts the window at once and closes it when "${stage}" fails`, async () => {
        const { run, sent, ...gates } = fixture();
        const running = run();
        await settle();
        assert.deepEqual(spawned.map(child => child.args.slice(1)), [['pointer', 'menu']], 'the pointer is read before anything is awaited');
        for (const name of ['ready', 'list', 'colors'] as const) {
          if (name === stage) { gates[name].reject(new Error(name + ' failed')); break; }
          gates[name].resolve(name === 'list' ? { targets } : {});
          await settle();
        }
        await running;
        assert.ok(spawned[0].ended, 'no window process is left');
        assert.equal(spawned[0].written, '');
        assert.deepEqual(sent, []);
      });
    }

    it('sends the items to the window it started and dispatches the chosen recipient', async () => {
      const { run, ready, list, colors, sent } = fixture();
      const running = run();
      ready.resolve();
      list.resolve({ targets });
      colors.resolve({ background: '#000000' });
      await settle();
      assert.equal(spawned.length, 1);
      assert.deepEqual(JSON.parse(spawned[0].written), { items: [{ id: '0', label: 'Agent one' }], colors: { background: '#000000' } });
      spawned[0].stdout.write('{"id":"0"}\n');
      await running;
      assert.deepEqual(sent.map(([name, args]) => [name, args.target]), [['requestFiles', { kind: 'agent', id: 'a1' }]]);
      assert.ok(spawned[0].ended);
    });

    it('keeps `targetMenu.show` replaceable with the items as its second argument, and closes the unused window', async () => {
      const { targetMenu } = features.context, { show } = targetMenu;
      targetMenu.show = (async (_: unknown, items: { id: string }[]) => items[0].id) as typeof show;
      try {
        const { run, ready, list, colors, sent } = fixture();
        ready.resolve();
        list.resolve({ targets });
        colors.resolve({});
        await run();
        assert.deepEqual(sent.map(([name, args]) => [name, args.target]), [['requestFiles', { kind: 'agent', id: 'a1' }]]);
        assert.ok(spawned.every(child => child.ended));
      } finally { targetMenu.show = show; }
    });
  });

  function chatFixture() {
    const host = { ready: true, generation: 1, workspace: { root: tmpdir() }, on() {}, onStateChanged: () => ({ dispose() {} }), call: async () => ({}), output: { write() {}, appendLine() {} } };
    const context = { subscriptions: [], extensionUri: vscode.Uri.file(tmpdir()), globalStorageUri: vscode.Uri.file(tmpdir()),
      workspaceState: { get: () => undefined, update: async () => {} }, asAbsolutePath: (name: string) => name };
    const chat = new features.chat.ChatViewProvider(context as unknown as vs.ExtensionContext, host as unknown as HostClient);
    const page = chat as unknown as ChatPage;
    const report = (focused: boolean) => page.receive({ type: 'ui/focusState', payload: { focused } }, page.page);
    return { chat, host, context, report };
  }

  describe('waiting for the conversation', () => {
    const limit = 100_000;
    async function waiting(state?: string) {
      const { chat, host } = chatFixture();
      Object.assign(chat, { view: { webview: { postMessage() {} } }, attached: true, workTargets: true });
      const post = (payload: object) => (chat as unknown as { post(message: object): void }).post({ type: 'bridge/state', payload });
      if (state) post({ state });
      let session = '', settled = '';
      void chat.waitForSession(() => session).then(id => { settled = id; }, (error: Error) => { settled = error.message || 'cancelled'; });
      return { chat, host, post, pass: async (ms: number) => { mock.timers.tick(ms); await tick(); return settled; }, start: (id: string) => { session = id; chat.sessionChanged(); } };
    }
    beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
    afterEach(() => mock.timers.reset());

    it('lasts as long as the first installation of omp', async () => {
      const { pass, start } = await waiting('starting');
      for (let minutes = 0; minutes < 30; minutes += 5) for (let i = 0; i < 3; i++) assert.equal(await pass(limit), '');
      start('s1');
      assert.equal(await pass(0), 's1');
    });
    it('ends when the start fails, the page goes or nothing is starting', async () => {
      const failed = await waiting('starting');
      await failed.pass(limit);
      failed.post({ state: 'failed' });
      assert.match(await failed.pass(0), /could not start/);
      const gone = await waiting('handshaking');
      await gone.pass(limit);
      (gone.chat as unknown as ChatPage).detach();
      assert.equal(await gone.pass(0), 'cancelled');
      for (const state of [undefined, 'running', 'stopped']) assert.equal(await (await waiting(state)).pass(limit), 'Conversation is not ready.', state);
    });
  });

  describe('chat keyboard focus', () => {
    it('announces each change: page report, hidden view and reloaded page', async () => {
      const { chat, host, report } = chatFixture();
      const seen: boolean[] = [];
      chat.onFocusChanged(focused => seen.push(focused));
      await report(true);
      await report(true);
      await report(false);
      assert.deepEqual(seen, [true, false]);

      seen.length = 0;
      let visibility!: () => void;
      const view = { visible: true, webview: { postMessage() {} }, onDidChangeVisibility: (listener: () => void) => { visibility = listener; return { dispose() {} }; }, onDidDispose: () => {} };
      host.ready = false;
      Object.assign(host.workspace, { obstacle: undefined });
      await chat.resolveWebviewView(view as unknown as vs.WebviewView);
      host.ready = true;
      await report(true);
      view.visible = false;
      visibility();
      assert.deepEqual(seen, [true, false], 'a hidden page');

      seen.length = 0;
      await report(true);
      (chat as unknown as ChatPage).detach();
      assert.deepEqual(seen, [true, false], 'a replaced page');
    });

    it('does not focus a chat that already has the keyboard again, which would end an IME composition', async () => {
      const { chat, report } = chatFixture();
      const posted: { type: string }[] = [];
      Object.assign(chat, { view: { webview: { postMessage: (message: { type: string }) => posted.push(message) } }, attached: true });
      await report(true);
      executed.length = 0;
      await chat.restoreFocus();
      assert.deepEqual([executed, posted], [[], []]);
      await report(false);
      await chat.restoreFocus();
      assert.equal(executed.length, 1);
      assert.deepEqual(posted.map(message => message.type), ['host/restoreFocus']);
    });
  });

  describe('Live', () => {
    function liveFixture() {
      const { chat, host, context, report } = chatFixture();
      const live = new features.live.LiveEdits(context as unknown as vs.ExtensionContext, host as unknown as HostClient, chat,
        { add() {} } as unknown as LineButtons);
      const state = live as unknown as LiveState;
      const click = (scheme = 'file') => fire('window.onDidChangeTextEditorSelection', { textEditor: { document: { uri: { scheme } } }, kind: 2 });
      return { state, click, report };
    }

    it('knows the editor lost the keyboard as soon as the chat, another window or a non-editor gets it', async () => {
      const { state, click, report } = liveFixture();
      const leaves: [string, () => unknown][] = [
        ['chat focus', () => report(true)],
        ['window blur', () => fire('window.onDidChangeWindowState', { focused: false })],
        ['no editor', () => fire('window.onDidChangeActiveTextEditor', undefined)],
        ['output view', () => fire('window.onDidChangeActiveTextEditor', { document: { uri: { scheme: 'output' } } })],
      ];
      for (const [name, leave] of leaves) {
        click();
        assert.equal(state.editorFocused, true, name);
        await leave();
        assert.equal(state.editorFocused, false, name);
      }
      click();
      fire('window.onDidChangeWindowState', { focused: true });
      fire('window.onDidChangeActiveTextEditor', { document: { uri: { scheme: 'file' } } });
      await report(false);
      assert.equal(state.editorFocused, true, 'the editor keeps it');
    });

    for (const position of ['left', 'right']) {
      it(`links the hover of a ${position} mark to the comparison`, () => {
        settings.liveChangeMarkPosition = position;
        const { state } = liveFixture();
        const message = state.tooltip({ uri: { toString: () => 'file:///a.ts' } }, { conflict: false }, 4);
        const [, query] = /\]\(command:pomp\.compareLiveChange\?([^)]+)\)$/.exec(message.value)!;
        assert.deepEqual(JSON.parse(decodeURIComponent(query)), [{ uri: 'file:///a.ts', lineNumber: 5 }]);
        assert.deepEqual(message.isTrusted, { enabledCommands: ['pomp.compareLiveChange'] });
      });
    }
  });
});
