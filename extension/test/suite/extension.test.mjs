import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { checkLive } from './live.mjs';
import { checkTasks } from './tasks.mjs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

// Require through the Extension Host, not an npm substitute for the virtual vscode module.
const vscode = createRequire(import.meta.url)('vscode');
const { workspace, window, commands } = vscode;
const hash = text => createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex');
const disk = 'first\r\nsecond\r\nlast\r\n';
const dirty = 'first\r\n한글 🚀✨ second\r\nlast\r\n';
const proposed = 'start 한글\r\n한글 🚀✨ second\r\nend 🚀✨\r\n';

function editRequest(snapshot, root) {
  return {
    path: snapshot.path, uri: snapshot.uri, expectedDocumentVersion: snapshot.documentVersion,
    expectedDocumentId: snapshot.documentId, expectedEditorEpoch: snapshot.editorEpoch,
    expectedRootGeneration: snapshot.rootGeneration, expectedWorkspaceRoot: root,
    expectedContentHash: snapshot.contentHash, expectedResultContentHash: hash(proposed),
    edits: [{ startLine: 1, endLine: 1, newLines: ['start 한글'] }, { startLine: 3, endLine: 3, newLines: ['end 🚀✨'] }],
    undoDescription: 'POMP: two disjoint edits'
  };
}

describe('POMP in the real VS Code Extension Host', () => {
  const extension = vscode.extensions.getExtension('momopanda123.pomp-vscode-win');
  let api, first, second;
  before(async () => {
    assert.ok(extension, 'POMP was not loaded as the development extension');
    api = await extension.activate();
    assert.ok(api?.host && api.workspace && api.buffers, 'Rebuild the extension with the ExtensionMode.Test activation API');
    assert.equal(workspace.isTrusted, true);
    assert.equal(workspace.workspaceFolders?.length, 2);
    [first, second] = workspace.workspaceFolders.map(folder => folder.uri.fsPath);
  });

  async function select(root) {
    // The same transition used after a Quick Pick selection, without driving a modal dialog.
    api.workspace.update(root);
    assert.equal(api.workspace.root, root);
    await api.host.ensureReady();
  }

  it('activates in a two-folder workspace and registers the contributed POMP commands', async () => {
    assert.ok(extension.isActive);
    assert.notEqual(first, second);
    assert.equal(api.workspace.root, '', 'A new multi-root workspace requires an explicit choice');
    const registered = new Set(await commands.getCommands(true));
    for (const { command } of extension.packageJSON.contributes.commands) assert.ok(registered.has(command), command);
    await select(first);
    const engine = await commands.executeCommand('pomp.showEngineStatus');
    assert.equal(typeof engine.found, 'boolean');
    if (engine.found) assert.ok(engine.path, 'A found omp reports its path');
  });

  it('pins a question during startup, cancels without a draft and rejects a changed source', async () => {
    const file = vscode.Uri.file(join(first, 'question.txt'));
    await writeFile(file.fsPath, 'question\r\n');
    const editor = await window.showTextDocument(file, {preview:false});
    editor.selection = new vscode.Selection(0,0,0,8);
    const prefills = [], windows = [];
    const subscription = api.chat.onMessage(({type,payload}) => { if (type === 'composer/prefill') prefills.push(payload); });
    // The real window opens; answers go in where its output arrives and its input is recorded.
    const { open } = api.QuestionWindow;
    api.QuestionWindow.open = (...args) => {
      const question = open(...args), sent = [], { send } = question;
      question.send = message => { sent.push(message); send.call(question, message); };
      const closed = new Promise(resolve => question.child.once('exit', resolve));
      windows.push({ question, sent, closed });
      return question;
    };
    try {
      await commands.executeCommand('pomp.askEditor');
      assert.equal(windows.length, 1);
      // The window needs neither the chat page nor a conversation, as in Visual Studio.
      let { colors, catalog } = windows[0].sent[0];
      assert.match(colors.background, /^#[0-9a-f]{6}$/);
      assert.ok(catalog.agents.length);
      await commands.executeCommand('pomp.askEditor');
      assert.equal(windows.length, 1, 'An open question is activated, not opened twice');
      assert.deepEqual(windows[0].sent[1], { type: 'activate' });
      windows[0].question.close();
      assert.equal(await windows[0].closed, 0);

      await commands.executeCommand('pomp.openChat');
      for (let i = 0; i < 300 && !catalog.activeSessionId; i++) {
        await new Promise(done => setTimeout(done, 200));
        ({ catalog } = await api.host.command('promptCatalog'));
      }
      assert.ok(catalog.activeSessionId, 'the conversation started');
      await window.showTextDocument(editor.document);

      await commands.executeCommand('pomp.askEditor');
      assert.equal(windows.length, 2);
      assert.ok(await editor.edit(b=>b.insert(new vscode.Position(0,0),'Changed ')));
      const [partnerKind,partnerId] = catalog.activeAgentKey.split('\n');
      await windows[1].question.receive({action:'draft',text:'Review',partnerKind,partnerId,sessionId:catalog.activeSessionId,startNew:false});
      assert.equal(windows[1].sent.at(-1).type, 'error');
      assert.deepEqual(prefills, []);
      windows[1].question.close();
      assert.equal(await windows[1].closed, 0);

      // The unchanged document is accepted, and accepting closes the window.
      await commands.executeCommand('pomp.askEditor');
      await windows[2].question.receive({action:'draft',text:'Review',partnerKind,partnerId,sessionId:catalog.activeSessionId,startNew:false});
      assert.equal(await windows[2].closed, 0);
      assert.equal(prefills.length, 1);
      assert.equal(prefills[0].text, 'Review');
      assert.ok(!prefills[0].send);
    } catch (error) {
      const {engineState} = await api.host.call('host/ping',{});
      throw new Error(`${error.message} (engine: ${engineState}, workTargets: ${api.chat.workTargets})`,{cause:error});
    } finally {
      api.QuestionWindow.open = open;
      for (const { question } of windows) question.close();
      subscription.dispose();
      await window.showTextDocument(editor.document);
      await commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }
  });

  it('retains the chat page across sidebar visibility changes and refocuses an already visible chat', async () => {
    await select(first);
    await commands.executeCommand('pomp.toggleFocus');
    const { page, view } = api.chat;
    assert.ok(view.visible);
    // Extensions can use the right side bar since 1.106.
    const right = Number(vscode.version.split('.')[1]) >= 106;
    await commands.executeCommand(right ? 'workbench.action.closeAuxiliaryBar' : 'workbench.action.closeSidebar');
    assert.equal(view.visible, false);
    assert.equal(api.chat.page, page);
    await commands.executeCommand('pomp.toggleFocus');
    assert.ok(view.visible);
    assert.equal(api.chat.page, page);

    if (right) {
      // The POMP button of the Activity Bar brings up the chat, too.
      await commands.executeCommand('workbench.view.explorer');
      await commands.executeCommand('workbench.action.closeAuxiliaryBar');
      assert.equal(view.visible, false);
      await commands.executeCommand('workbench.view.extension.pomp');
      for (let i = 0; i < 40 && !view.visible; i++) await new Promise(done => setTimeout(done, 50));
      assert.ok(view.visible);
      assert.equal(api.chat.page, page);
    }

    const frames = [];
    const subscription = api.chat.onMessage(frame => { if (frame.type === 'host/focus') frames.push(frame); });
    try {
      for (const command of ['pomp.toggleFocus', 'pomp.openChat']) {
        await commands.executeCommand('workbench.action.focusActiveEditorGroup');
        assert.ok(view.visible);
        // The page reports a moment later that it lost the keyboard.
        for (let i = 0; i < 40 && api.chat.keyboardFocus; i++) await new Promise(done => setTimeout(done, 50));
        await commands.executeCommand(command);
        assert.deepEqual(frames.splice(0), [{ type: 'host/focus', payload: {} }], command);
        assert.equal(api.chat.page, page);
      }
    } finally { subscription.dispose(); }
  });

  it('uses workspace associations, respects exclusions and prefers a live language override', async () => {
    await select(first);
    await mkdir(join(first, 'node_modules'));
    const files = ['src/BUILD', 'x.unit', 'y.unit', '.env.unit', 'node_modules/z.unit'];
    await Promise.all(files.map(file => writeFile(join(first, file), 'data\n')));
    await writeFile(join(first, '.gitignore'), 'y.unit\n');
    const source = new vscode.CancellationTokenSource();
    try {
      const list = api.host.handlers.get('vscode/languages.sources');
      const result = await list({}, source.token);
      const get = file => result.files.find(entry => entry.path === join(first, file));
      assert.equal(get('src/BUILD')?.languageId, 'python');
      assert.equal(get('x.unit')?.languageId, 'rust');
      for (const path of files.slice(2, 5)) assert.equal(get(path), undefined, path);
      const path = join(first, 'x.unit');
      const doc = await workspace.openTextDocument(vscode.Uri.file(path));
      await vscode.languages.setTextDocumentLanguage(doc, 'javascript');
      const live = await list({ path }, source.token);
      assert.deepEqual(live.files, [{ path, languageId: 'javascript', open: true }]);
      const info = await api.host.handlers.get('vscode/solution.getInfo')({}, source.token);
      assert.ok(info.projects.some(p => p.kind === 'acme' && p.name === 'src' && p.path === join(first, 'src', 'bundle.spec')));
    } finally { source.dispose(); }
  });

  it('resolves the active language build and executes only tasks in the selected root', async () => {
    await select(first);
    await checkTasks(vscode, api, first);
  });

  it('tracks, reverts, bookmarks and follows POMP edits in real documents', async () => {
    await select(first);
    const { catalog } = await api.host.command('promptCatalog');
    await checkLive(vscode, api, first, catalog.activeSessionId);
  });

  // The command response and composer notification travel independently over JSON-RPC.
  async function prefill(action) {
    let subscription, timeout;
    // A refusal is a status line and a log entry, not an exception.
    const log = [], { output } = api.host, { write } = output;
    output.write = (level, text) => { log.push(text); write.call(output, level, text); };
    const message = new Promise((resolve, reject) => {
      subscription = api.chat.onMessage(frame => {
        if (frame.type === 'composer/prefill') resolve(frame.payload);
      });
      timeout = setTimeout(() => reject(new Error(`No composer prefill received: ${log.join('\n')}`)), 15000);
    });
    try {
      const [, payload] = await Promise.all([action(), message]);
      return payload;
    } finally {
      clearTimeout(timeout);
      subscription.dispose();
      delete output.write;
    }
  }

  function run(id, ...args) {
    return prefill(() => commands.executeCommand(`pomp.${id}`, ...args));
  }

  /** "To Agent or Team" with an answer in place of its popup. */
  async function send(id, choice, ...args) {
    const { show } = api.targetMenu;
    let shown;
    api.targetMenu.show = async (_, items) => { shown = items; return choice(items); };
    try { return { ...await run(id, ...args), shown }; }
    finally { api.targetMenu.show = show; }
  }
  const firstItem = items => items[0].id;

  /** A refused command changes nothing in the chat; it says why in the status bar. */
  async function refused(id, ...args) {
    const prefills = [];
    const subscription = api.chat.onMessage(frame => { if (frame.type === 'composer/prefill') prefills.push(frame); });
    try { await commands.executeCommand(`pomp.${id}`, ...args); await new Promise(done => setTimeout(done, 200)); }
    finally { subscription.dispose(); }
    assert.deepEqual(prefills, [], id);
  }

  it('preserves editor snapshots and ordered mixed Explorer scopes without auto-sending a draft', async () => {
    await select(first);
    const file = vscode.Uri.file(join(first, 'sample.js'));
    const folder = vscode.Uri.file(join(first, 'src'));
    const editor = await window.showTextDocument(file, { preview: false });
    try {
      assert.ok(await editor.edit(e => e.insert(new vscode.Position(0, 0), '// unsaved\r\n')));
      editor.selection = new vscode.Selection(1, 0, 0, 0);
      const code = (await run('insertCodeReference')).codeReference;
      assert.equal(code.path, 'sample.js');
      assert.equal(code.startLine, 1);
      assert.equal(code.endLine, 1);
      assert.equal(code.text, editor.document.getText(editor.selection));
      const target = await send('sendToTarget', firstItem);
      assert.ok(target.target?.id && !target.pickTarget && !target.includeEditorContext && !target.send);
      assert.ok(target.shown.length && target.shown[0].label);
      const span = target.requestFiles[0].range;
      assert.deepEqual([span.startLine, span.startColumn, span.endLine, span.endColumn], [0, 0, 1, 0]);
      assert.equal(span.fingerprint, createHash('sha256').update(code.text).digest('hex'));
      assert.ok(editor.selection.isReversed);
      editor.selections = [editor.selection, new vscode.Selection(1, 1, 1, 2)];
      const pair = await send('sendToTarget', firstItem);
      assert.deepEqual(pair.requestFiles.map(f => [f.range.startLine, f.range.endLine, f.range.endColumn]), [[0, 1, 0], [1, 1, 2]]);
      await refused('insertCodeReference');
      editor.selection = new vscode.Selection(0, 0, 0, 0);
      const currentLine = await send('sendToTarget', firstItem);
      assert.equal(currentLine.requestFiles[0].range.endColumn, '// unsaved'.length);
      assert.ok(editor.selection.isEmpty);
      const selected = [folder, file, folder];
      const scope = await run('requestFiles', folder, selected);
      assert.ok(!scope.text && !scope.send && !scope.includeEditorContext && !scope.appendRequestFiles);
      assert.deepEqual(scope.requestFiles.map(f => [f.fullPath, f.kind]), [[folder.fsPath, 'folder'], [file.fsPath, undefined]]);
      const paths = await run('insertExplorerPaths', folder, selected);
      assert.deepEqual(paths.inlinePaths, [folder.fsPath, file.fsPath]);
      const to = await send('explorerTarget', firstItem, folder, selected);
      assert.ok(to.target?.id && !to.send && !to.includeEditorContext);
      const manifest = vscode.Uri.file(join(first, 'src', 'bundle.spec'));
      assert.equal((await run('requestFiles', manifest)).requestFiles[0].kind, 'project');
      const [whole] = (await run('requestFiles', vscode.Uri.file(first))).requestFiles;
      assert.deepEqual([whole.kind, whole.fullPath, !!whole.path], ['solution', first + '\\', true]);
      const appended = await run('addToContextBasket', file);
      assert.ok(appended.appendRequestFiles && !appended.files && !appended.send);
      assert.equal(appended.requestFiles[0].fullPath, file.fsPath);
      await refused('addToContextBasket', undefined, []);
      const crossRoot = await run('requestFiles', file, [file, vscode.Uri.file(second)]);
      assert.deepEqual(crossRoot.requestFiles.map(f => [f.fullPath, f.kind]), [[file.fsPath, undefined], [second, 'folder']]);
      await refused('requestFiles', file, [file, vscode.Uri.parse('untitled:outside.txt')]);
      // The shortcut carries no items: the Explorer selection is read through "Copy Path", and the clipboard comes back.
      await vscode.env.clipboard.writeText('kept');
      await commands.executeCommand('revealInExplorer', file);
      await commands.executeCommand('workbench.files.action.focusFilesExplorer');
      const byKey = await run('requestFiles');
      assert.deepEqual(byKey.requestFiles.map(f => f.fullPath), [file.fsPath]);
      assert.equal(await vscode.env.clipboard.readText(), 'kept');
    } finally {
      await window.showTextDocument(editor.document);
      await commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }
  });

  it('tracks only selected overloads through movement and refuses an altered declaration', async () => {
    await select(first);
    const file = join(first, 'members.txt'), uri = vscode.Uri.file(file);
    await writeFile(file, 'fn M(int x)\r\nfn M(string s)\r\nfn M(bool f)\r\n');
    const editor = await window.showTextDocument(uri, {preview:false});
    const provider = vscode.languages.registerDocumentSymbolProvider({scheme:'file',language:'plaintext'}, {
      provideDocumentSymbols(doc) {
        const symbols = [];
        for (let i=0; i<doc.lineCount; i++) {
          const row=doc.lineAt(i);
          if (row.text.startsWith('fn M(')) symbols.push(new vscode.DocumentSymbol('M', row.text.slice(4), vscode.SymbolKind.Method,
            row.range, new vscode.Range(i,3,i,4)));
        }
        return symbols;
      }
    });
    const prefills = [];
    const subscription = api.chat.onMessage(m => { if (m.type === 'composer/prefill') prefills.push(m.payload); });
    try {
      for (const line of [0,2]) {
        editor.selection = new vscode.Selection(line,5,line,5);
        await send('sendToTarget', firstItem);
      }
      assert.equal(prefills.length,2);
      const targets = prefills.map(p => {
        const {fullPath, kind, range} = p.requestFiles[0];
        assert.equal(kind,'symbol');
        assert.match(range.symbolId,/^[0-9a-f]{64}$/);
        return {path:fullPath,kind,range};
      });
      assert.notEqual(targets[0].range.symbolId, targets[1].range.symbolId);
      const args = { sessionId:prefills[0].sessionId, requestFiles:targets };
      assert.ok(await editor.edit(b=>b.insert(new vscode.Position(0,0),'// moved\r\n')));
      const added = await prefill(() => api.host.command('addReferences',args));
      assert.deepEqual(added.codeReferences.map(r=>[r.startLine,r.text]), [[2,'fn M(int x)'],[4,'fn M(bool f)']]);
      assert.ok(await editor.edit(b=>b.insert(new vscode.Position(3,5),'changed ')));
      await assert.rejects(api.host.command('addReferences',args));
      assert.equal(prefills.length,3);
    } finally {
      subscription.dispose(); provider.dispose();
      await window.showTextDocument(editor.document);
      await commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }
  });

  it('keeps flat declarations without an exact sibling as code ranges', async () => {
    await select(first);
    const uri = vscode.Uri.file(join(first, 'flat.txt'));
    await writeFile(uri.fsPath, 'function choose(x: number);\nfunction choose(x: string);\n');
    const editor = await window.showTextDocument(uri, { preview: false });
    const provider = vscode.languages.registerDocumentSymbolProvider({ scheme: 'file', language: 'plaintext' }, {
      provideDocumentSymbols(doc) {
        return [0, 1].map(line => new vscode.SymbolInformation('choose', vscode.SymbolKind.Function, '',
          new vscode.Location(doc.uri, doc.lineAt(line).range)));
      }
    });
    try {
      editor.selection = new vscode.Selection(1, 10, 1, 10);
      const [target] = (await send('sendToTarget', firstItem)).requestFiles;
      assert.equal(target.kind, 'range');
      assert.equal(target.range.symbolId, undefined);
    } finally {
      provider.dispose();
      await window.showTextDocument(editor.document);
      await commands.executeCommand('workbench.action.closeActiveEditor');
    }
  });

  it('rebinds both real TypeScript overload signatures by distinct symbol IDs after a line shift', async () => {
    await select(first);
    const path = join(first, 'overloads.ts');
    await writeFile(path, 'function choose(a: number): number;\nfunction choose(a: string): string;\nfunction choose(a: number | string) { return a; }\n');
    const editor = await window.showTextDocument(vscode.Uri.file(path), { preview: false });
    const doc = editor.document;
    const source = new vscode.CancellationTokenSource();
    const ranges = [];
    try {
      await vscode.extensions.getExtension('vscode.typescript-language-features').activate();
      const symbols = await commands.executeCommand('vscode.executeDocumentSymbolProvider', doc.uri);
      assert.deepEqual(symbols.filter(s => s.name === 'choose').map(s => s.range.start.line), [0, 1, 2]);
      for (const line of [0, 1]) {
        editor.selection = new vscode.Selection(line, 10, line, 10);
        const [{ kind, range }] = (await send('sendToTarget', firstItem)).requestFiles;
        ranges.push(range);
        assert.equal(kind, 'symbol');
        assert.match(range.symbolId, /^[0-9a-f]{64}$/);
        assert.deepEqual([range.startLine, range.nameLine, range.nameColumn, range.nameLength], [line, line, 9, 6]);
      }
      assert.notEqual(ranges[0].symbolId, ranges[1].symbolId);
      assert.ok(await editor.edit(b => b.insert(new vscode.Position(0, 0), '// moved\n\n')));
      const fingerprint = createHash('sha256').update(doc.getText()).digest('hex');
      const rebound = await api.host.handlers.get('vscode/symbols.resolve')({ path, fingerprint, ranges }, source.token);
      assert.deepEqual(rebound?.map(r => [r.symbolId, r.startLine, r.nameLine, r.nameColumn, r.nameLength]),
        ranges.map((r, i) => [r.symbolId, i + 2, i + 2, 9, 6]));
    } finally {
      source.dispose();
      await window.showTextDocument(doc);
      await commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }
  });

  it('reports declared project references separately from name-based test candidates', async () => {
    const project = join(first,'Library.csproj'), test = join(first,'UnitTests.csproj'), guess = join(first,'Library.Tests.csproj');
    await writeFile(project,'<Project/>');
    await writeFile(test,'<Project><PropertyGroup><IsTestProject>true</IsTestProject></PropertyGroup><ItemGroup><ProjectReference Include=\"Library.csproj\" /></ItemGroup></Project>');
    await writeFile(guess,'<Project/>');
    const dependencies = await api.host.call('host/projectRelations',{path:test,direction:'dependencies'});
    assert.deepEqual(dependencies.links,[{path:project,evidence:'project-reference'}]);
    const tests = await api.host.call('host/projectRelations',{path:project,direction:'tests'});
    assert.deepEqual(Object.fromEntries(tests.links.map(row=>[row.path,row.evidence])),{[test]:'test-reference',[guess]:'test-estimate'});
    await assert.rejects(api.host.call('host/projectRelations',{path:join(second,'Other.csproj'),direction:'tests'}));
  });

  it('applies POMP editor switches at the user level, not via workspace permissions', async () => {
    for (const [command, key] of [['toggleLiveBookmarks', 'liveBookmarks'], ['toggleLiveChanges', 'liveChangesVisible'],
      ['toggleLiveFollow', 'liveFollow'], ['toggleInlineCompletions', 'inlineCompletions'], ['toggleCodeCaptions', 'codeLensCaptions']]) {
      const config = () => workspace.getConfiguration('pomp');
      const before = config().get(key);
      await commands.executeCommand('pomp.' + command);
      assert.equal(config().inspect(key).globalValue, !before);
      await commands.executeCommand('pomp.' + command);
      assert.equal(config().get(key), before);
    }
  });

  it('changes only its own rows in the keybindings.json of every profile', async () => {
    const user = join(extension.exports.chat.storage, '..', '..'), other = join(user, 'profiles', 'other');
    const files = [join(user, 'keybindings.json'), join(other, 'keybindings.json')];
    const own = '// mine\r\n[\r\n  // { "key": "ctrl+alt+p", "command": "pomp.openChat", "when": "config.pomp.shortcuts.openPomp =~ /^Ctrl.Alt.P$/" },\r\n' +
      '  { "key": "ctrl+k ctrl+q", "command": "mine", "when": "config.pomp.shortcuts.openPomp =~ /^x$/" }\r\n]\r\n';
    const broken = '[ { "key": "ctrl+k", ';
    await mkdir(other, { recursive: true });
    await writeFile(files[0], own);
    await writeFile(files[1], broken);
    const config = () => workspace.getConfiguration('pomp'), before = config().inspect('shortcuts.openPomp').globalValue;
    const until = async (file, done) => {
      let text;
      for (let i = 0; i < 100; i++) {
        if (done(text = await readFile(file, 'utf8'))) return text;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.fail(text);
    };
    const mine = text => own.split('\r\n').slice(2, 4).every(line => text.includes(line));
    const set = value => config().update('shortcuts.openPomp', value, vscode.ConfigurationTarget.Global);
    try {
      await set('Ctrl+Alt+F9');
      assert.ok(mine(await until(files[0], text => text.includes('"key":"ctrl+alt+f9"'))));
      assert.equal(await readFile(files[1], 'utf8'), broken, 'a file that is no list is left alone');
      // Back to the default while one profile still cannot be written: the others are cleaned all the same.
      await set(before);
      assert.equal(await until(files[0], text => !text.includes('ctrl+alt+f9')), own);
      await set('Ctrl+Alt+F9');
      await until(files[0], text => text.includes('"key":"ctrl+alt+f9"'));
      await writeFile(files[1], '[]');
      await set('Ctrl+Alt+F10');
      for (const file of files) await until(file, text => text.includes('"key":"ctrl+alt+f10"') && !text.includes('ctrl+alt+f9'));
      await set(before);
      assert.equal(await until(files[0], text => !text.includes('ctrl+alt+f10')), own);
      await until(files[1], text => !text.includes('ctrl+alt+f10'));
      assert.deepEqual((await readdir(user)).filter(name => name.endsWith('.tmp')), []);
    } finally { await set(before); }
  });

  it('reports a configured omp path that does not exist instead of another omp of the PC', async () => {
    await select(first);
    const missing = join(first, '..', 'missing-omp.exe');
    const set = value => workspace.getConfiguration('pomp').update('ompExecutablePath', value, vscode.ConfigurationTarget.Global);
    const status = async done => {
      let engine;
      for (let i = 0; i < 50; i++) {
        if (done(engine = await commands.executeCommand('pomp.showEngineStatus'))) return engine;
        await new Promise(resolve => setTimeout(resolve, 200));
      }
      assert.fail(JSON.stringify(engine));
    };
    const usual = await commands.executeCommand('pomp.showEngineStatus');
    try {
      await set(missing);
      const engine = await status(({ error }) => error?.includes('missing-omp.exe'));
      assert.equal(engine.found, false);
      assert.ok(!engine.path);
    } finally { await set(undefined); }
    await status(({ found, path }) => found === usual.found && path === usual.path);
  });

  describe('unsaved editor transactions', () => {
    let doc, editor, file, approved;
    beforeEach(async function () {
      await select(first);
      file = join(first, `${this.currentTest.title.split(' ')[0]}.txt`);
      await writeFile(file, disk);
      doc = await workspace.openTextDocument(vscode.Uri.file(file));
      editor = await window.showTextDocument(doc, { preview: false });
      assert.ok(await editor.edit(builder => builder.insert(new vscode.Position(1, 0), '한글 🚀✨ ')));
      assert.equal(doc.eol, vscode.EndOfLine.CRLF);
      assert.equal(doc.getText(), dirty);
      assert.equal(doc.isDirty, true);
      const snapshot = await api.buffers.read(file);
      assert.equal(snapshot.uri, doc.uri.toString());
      assert.equal(snapshot.text, dirty);
      assert.equal(snapshot.contentHash, hash(dirty));
      assert.equal(snapshot.lineEnding, '\r\n');
      assert.equal(snapshot.documentVersion, doc.version);
      assert.equal(snapshot.isDirty, true);
      assert.equal(snapshot.isOpenInEditor, true);
      assert.equal(snapshot.rootGeneration, api.workspace.generation);
      approved = editRequest(snapshot, first);
    });
    afterEach(async () => {
      if (doc && !doc.isClosed) {
        await window.showTextDocument(doc);
        await commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
      }
      doc = undefined;
    });

    async function expectStale() {
      const version = doc.version, text = doc.getText();
      const result = await api.buffers.apply(approved);
      assert.equal(result.applied, false);
      assert.equal(result.stale, true);
      assert.equal(doc.version, version);
      assert.equal(doc.getText(), text);
      assert.equal(doc.isDirty, true);
      assert.equal(await readFile(file, 'utf8'), disk);
    }

    it('applies both changes in one WorkspaceEdit, preserving Korean, emoji, CRLF and one-step undo', async () => {
      const transactions = [];
      const subscription = workspace.onDidChangeTextDocument(event => {
        if (event.document === doc && event.contentChanges.length) transactions.push(event.contentChanges.length);
      });
      try {
        const result = await api.buffers.apply(approved);
        assert.equal(result.applied, true, result.error);
        assert.equal(result.stale, false);
        assert.equal(result.newDocumentVersion, doc.version);
        assert.equal(result.newContentHash, hash(proposed));
        assert.equal(transactions.length, 1, `Expected a single WorkspaceEdit transaction, got ${JSON.stringify(transactions)}`);
        assert.ok(transactions[0] >= 2, `Expected at least 2 contentChanges in transaction, got ${transactions[0]}`);
        assert.equal(doc.getText(), proposed);
        assert.equal(doc.isDirty, true);
        assert.equal(await readFile(file, 'utf8'), disk);
      } finally { subscription.dispose(); }
      await commands.executeCommand('undo');
      assert.equal(doc.getText(), dirty);
      assert.equal(doc.isDirty, true);
      assert.equal(await readFile(file, 'utf8'), disk);
    });

    it('rejects changed text and an edit-then-undo with the same hash but a newer version', async () => {
      assert.ok(await editor.edit(builder => builder.insert(new vscode.Position(0, 1), 'user edit')));
      assert.notEqual(doc.getText(), dirty);
      await expectStale();
      await commands.executeCommand('undo');
      assert.equal(doc.getText(), dirty);
      assert.ok(doc.version > approved.expectedDocumentVersion);
      const fresh = await api.buffers.read(file); // A subsequent read cannot upgrade the earlier approval.
      assert.equal(fresh.contentHash, approved.expectedContentHash);
      await expectStale();
    });

    it('invalidates old root generations even after switching away and returning to the same file', async () => {
      await select(second);
      const other = api.workspace.generation;
      assert.ok(other > approved.expectedRootGeneration);
      await expectStale();
      await select(first);
      assert.ok(api.workspace.generation > other);
      const current = await api.buffers.read(file);
      assert.equal(current.documentVersion, approved.expectedDocumentVersion);
      assert.equal(current.documentId, approved.expectedDocumentId);
      assert.equal(current.contentHash, approved.expectedContentHash);
      await expectStale();
      const applied = await api.buffers.apply(editRequest(current, first));
      assert.equal(applied.applied, true, applied.error);
      assert.equal(doc.getText(), proposed);
    });
  });

  it('reports abnormal host exit, stays responsive and supports an explicit restart', async () => {
    await select(first);
    const { host } = api;
    const { pid } = await host.call('host/ping');
    assert.ok(Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid);
    let subscription;
    const unavailable = new Promise(resolve => {
      subscription = host.onStateChanged(state => { if (!state.available) resolve(state); });
    });
    try {
      process.kill(pid, 'SIGKILL');
      const state = await unavailable;
      assert.match(state.reason, /host exited/i);
      assert.equal(host.ready, false);
      await assert.rejects(host.ensureReady(), /host exited/i);
      assert.equal(extension.isActive, true);
      await commands.executeCommand('pomp.restartHost');
      const resumed = await host.call('host/ping', { echo: 'after crash' });
      assert.notEqual(resumed.pid, pid);
      assert.equal(resumed.echo, 'after crash');
      assert.equal(typeof resumed.engineState, 'string');
    } finally { subscription.dispose(); }
  });
});
