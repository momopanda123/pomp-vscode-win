import { strict as assert } from 'node:assert';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import * as vscode from 'vscode';
import { contentHash } from '../../src/adapters/contentHash';
import { editDocument } from '../../src/adapters/bufferAdapter';

export async function run() {
  const extension = vscode.extensions.getExtension('momopanda123.pomp-vscode-win');
  assert.ok(extension);
  await extension.activate();
  if (vscode.workspace.isTrusted && vscode.workspace.workspaceFolders?.length === 1) {
    const status = await vscode.commands.executeCommand<{ found: boolean; path?: string }>('pomp.showEngineStatus');
    assert.equal(typeof status.found, 'boolean');
    if (status.found) assert.ok(status.path, 'A found omp reports its path');
    await vscode.commands.executeCommand('pomp.restartHost');
    const again = await vscode.commands.executeCommand<{ found: boolean }>('pomp.showEngineStatus');
    assert.equal(again.found, status.found);
  }
  const root = await mkdtemp(join(tmpdir(), 'pomp-editor-'));
  const file = join(root, 'example.txt');
  const original = '첫 줄\r\nsecond\r\nlast\r\n';
  await writeFile(file, original);
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  const editor = await vscode.window.showTextDocument(doc);
  try {
    assert.ok(await editor.edit(edit => edit.insert(new vscode.Position(1, 0), 'unsaved ')));
    const before = doc.getText();
    const context = { rootGeneration: 1, workspaceRoot: root, documentId: 'example', editorEpoch: 1 };
    const request = { path: file, uri: doc.uri.toString(), expectedDocumentVersion: doc.version,
      expectedWorkspaceRoot: root, expectedRootGeneration: 1, expectedContentHash: contentHash(before),
      edits: [{ startLine: 1, endLine: 1, newLines: ['start'] }, { startLine: 3, endLine: 3, newLines: ['end'] }] };
    assert.ok((await editDocument(doc, request, context)).applied);
    assert.equal(doc.getText(), 'start\r\nunsaved second\r\nend\r\n');
    assert.ok(doc.isDirty);
    assert.equal(await readFile(file, 'utf8'), original);
    await vscode.commands.executeCommand('undo');
    assert.equal(doc.getText(), before);
    assert.ok((await editDocument(doc, request, context)).stale);
    assert.equal(doc.getText(), before);
  } finally {
    if (vscode.window.activeTextEditor === editor) await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    await rm(root, { recursive: true, force: true });
  }
}
