import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const hash = text => createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex');

/** Live marks, bookmarks and following on real documents. The reports are the host's; `sessionId` is the displayed conversation. */
export async function checkLive(vscode, api, root, sessionId) {
  const { workspace, window, commands } = vscode;
  const config = () => workspace.getConfiguration('pomp');
  const handler = method => params => api.host.handlers.get(method)(params, new vscode.CancellationTokenSource().token);
  const liveEdit = handler('host/liveEdit'), addBookmark = handler('vscode/bookmarks.add');
  const report = (path, before, rest, taskId = 'task') => liveEdit({ sessionId, taskId, title: 'Live test', path, beforeHash: hash(before), ...rest });
  const changes = doc => api.live.changesIn(doc).map(({ before, after, conflict }) => [before, after, conflict]);
  const bookmarks = async path => (await handler('vscode/bookmarks.list')({ sessionId })).filter(b => b.file === path).map(b => [b.name, b.line]);
  async function until(check, message) {
    for (let i = 0; i < 100; i++) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.fail(message());
  }
  async function open(name, text) {
    const path = join(root, name);
    await writeFile(path, text);
    const doc = await workspace.openTextDocument(vscode.Uri.file(path));
    return { path: doc.uri.fsPath, doc, editor: await window.showTextDocument(doc, { preview: false }) };
  }
  async function edit(path, edits, taskId) {
    const { text, contentHash, uri, documentVersion, documentId, editorEpoch, rootGeneration } = await api.buffers.read(path);
    await report(path, text, { edits }, taskId);
    const result = await api.buffers.apply({ path, uri, expectedDocumentVersion: documentVersion, expectedDocumentId: documentId, expectedEditorEpoch: editorEpoch,
      expectedRootGeneration: rootGeneration, expectedWorkspaceRoot: root, expectedContentHash: contentHash, edits });
    assert.ok(result.applied, result.error);
  }

  const settings = { liveFollow: true, liveBookmarks: true, liveChangesVisible: true, liveChangeRetention: 'lastRequest' };
  const previous = Object.keys(settings).map(key => [key, config().inspect(key).globalValue]);
  for (const [key, value] of Object.entries(settings)) await config().update(key, value, vscode.ConfigurationTarget.Global);
  const { command } = api.host;
  // The person at this computer may be typing.
  api.host.command = (name, ...args) => name === 'sinceLastInput' ? Promise.resolve({ milliseconds: 5000 }) : command.call(api.host, name, ...args);
  const focus = Object.getOwnPropertyDescriptor(api.chat, 'keyboardFocus');
  const chatFocus = value => Object.defineProperty(api.chat, 'keyboardFocus', { value, configurable: true, writable: true });
  chatFocus(true);
  try {
    const source = 'one\r\ntwo\r\nthree\r\nfour\r\nfive\r\n';
    const { path, doc, editor } = await open('live-buffer.txt', source);
    await edit(path, [{ startLine: 2, endLine: 2, newLines: ['TWO', 'extra'] }, { startLine: 5, endLine: 5, newLines: [] }]);
    assert.deepEqual(changes(doc), [['two\r\n', 'TWO\r\nextra\r\n', false], ['five\r\n', '', false]]);
    assert.deepEqual(await bookmarks(path), [['[POMP] live-buffer.txt:2', 2]]);

    // The user's own edits move the marks. They stay revertible, one by one.
    assert.ok(await editor.edit(builder => { builder.insert(new vscode.Position(0, 0), 'zero\r\n'); builder.insert(new vscode.Position(3, 0), 'near '); }));
    assert.deepEqual(changes(doc).map(change => change[2]), [false, false]);
    assert.deepEqual(await bookmarks(path), [['[POMP] live-buffer.txt:2', 3]]);
    const edited = doc.getText();
    await api.live.revert(doc, api.live.changesIn(doc)[0]);
    assert.equal(doc.getText(), 'zero\r\none\r\ntwo\r\nnear three\r\nfour\r\n');
    assert.ok(doc.isDirty);
    assert.deepEqual(changes(doc), [['five\r\n', '', false]]);
    await commands.executeCommand('undo');
    assert.equal(doc.getText(), edited);
    assert.equal(changes(doc).length, 2, 'Undo restores the reverted change with its mark');
    assert.ok(await editor.edit(builder => builder.insert(new vscode.Position(2, 1), '!')));
    assert.deepEqual(changes(doc).map(change => change[2]), [true, false]);
    const conflicted = doc.getText();
    await api.live.revert(doc, api.live.changesIn(doc)[0]);
    assert.equal(doc.getText(), conflicted, 'A conflict is not reverted');
    for (let i = 0; i < 5 && doc.getText() !== source; i++) await commands.executeCommand('undo');
    assert.equal(doc.getText(), source);
    assert.deepEqual(changes(doc), []);
    await commands.executeCommand('redo');
    assert.deepEqual(changes(doc).map(change => change[2]), [false, false], 'Redo restores the marks of that version');

    // Two edits of one conversation are one change against the first text; the way back removes it.
    await edit(path, [{ startLine: 2, endLine: 4, newLines: ['2', '3'] }]);
    assert.deepEqual(changes(doc)[0], ['two\r\nthree\r\n', '2\r\n3\r\n', false]);
    await edit(path, [{ startLine: 2, endLine: 3, newLines: ['two', 'three'] }]);
    assert.deepEqual(changes(doc), [['five\r\n', '', false]]);

    await config().update('liveFollow', false, vscode.ConfigurationTarget.Global);
    assert.equal(api.live.shown(doc).length, 0, 'Live off draws nothing');
    assert.equal(api.live.changesIn(doc).length, 1, 'Bookmarks alone still record');
    await config().update('liveFollow', true, vscode.ConfigurationTarget.Global);
    await window.showTextDocument(doc);
    await commands.executeCommand('workbench.action.revertAndCloseActiveEditor');

    // A tool writes a file: only the changed blocks are marked, whether its report or VS Code's reload comes first.
    for (const reportFirst of [true, false]) {
      const disk = await open(`live-disk-${reportFirst}.txt`, source);
      const after = 'ONE\r\ntwo\r\nthree\r\nfour\r\nadded\r\nfive\r\n';
      const tell = () => report(disk.path, source, { afterHash: hash(after), hunks: [
        { start: 0, line: 0, before: 'one\n', after: 'ONE\n' }, { start: 19, line: 4, before: '', after: 'added\n' }] }, `disk-${reportFirst}`);
      if (reportFirst) await tell();
      await writeFile(disk.path, after);
      await until(() => disk.doc.getText() === after, () => 'VS Code did not reload the file');
      if (!reportFirst) await tell();
      assert.deepEqual(changes(disk.doc), [['one\r\n', 'ONE\r\n', false], ['', 'added\r\n', false]]);
      assert.deepEqual(await bookmarks(disk.path), [[`[POMP] live-disk-${reportFirst}.txt:1`, 1]]);
      assert.ok(!disk.doc.isDirty);
      await commands.executeCommand('workbench.action.closeActiveEditor');
    }

    // The keyboard is in the chat: a file that is not on screen stays closed.
    const closed = join(root, 'live-closed.txt');
    const made = Array.from({ length: 200 }, (_, i) => `line ${i + 1}\n`).join('');
    await writeFile(closed, made);
    const shown = () => window.visibleTextEditors.find(e => e.document.uri.fsPath.toLowerCase() === closed.toLowerCase());
    const last = { hunks: [{ start: made.length - 9, line: 199, before: '', after: 'line 200\n' }], afterHash: hash(made) };
    await report(closed, made.replace('line 200\n', ''), last, 'follow');
    await new Promise(resolve => setTimeout(resolve, 1000));
    assert.ok(!shown(), 'Live opened a file while the user was typing in the chat');
    // Otherwise the file opens at the edit and takes no focus.
    chatFocus(false);
    api.live.editorFocused = false;
    const changed = made.replace('line 200\n', 'LINE 200\n');
    await writeFile(closed, changed);
    await report(closed, made, { hunks: [{ start: made.length - 9, line: 199, before: 'line 200\n', after: 'LINE 200\n' }], afterHash: hash(changed) }, 'follow');
    await until(() => shown()?.selection.active.line === 199, () => 'Live did not follow the edit');
    assert.deepEqual(changes(shown().document), [['', 'LINE 200\n', false]]);
    await until(() => shown().visibleRanges.some(range => range.contains(shown().selection.active)), () => 'The followed line is not on screen');

    // Explicit bookmarks: any line, once, never twice on one line.
    assert.deepEqual(await addBookmark({ file: closed, line: 7, sessionId }), { added: true });
    assert.equal(shown().selection.active.line, 6);
    assert.deepEqual(await addBookmark({ file: closed, line: 7, sessionId }), { added: false });
    assert.ok((await addBookmark({ file: closed, line: 900, sessionId })).error);
    await commands.executeCommand('pomp.cleanupPompBookmarks');
    assert.deepEqual(await handler('vscode/bookmarks.list')({ sessionId }), []);
    await commands.executeCommand('workbench.action.closeActiveEditor');
  } finally {
    api.host.command = command;
    if (focus) Object.defineProperty(api.chat, 'keyboardFocus', focus); else delete api.chat.keyboardFocus;
    for (const [key, value] of previous) await config().update(key, value, vscode.ConfigurationTarget.Global);
  }
}
