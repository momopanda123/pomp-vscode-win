import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const vscode = createRequire(import.meta.url)('vscode');

describe('Restricted Mode in the real Extension Host', () => {
  it('cannot start POMP, inspect the selected root or submit a project from an untrusted window', async () => {
    assert.equal(vscode.workspace.isTrusted, false, 'This run must not disable Workspace Trust');
    const extension = vscode.extensions.getExtension('momopanda123.pomp-vscode-win');
    const { host, workspace } = await extension.activate();
    const folder = vscode.workspace.workspaceFolders[0].uri;
    workspace.update(folder.fsPath);
    assert.equal(workspace.root, folder.fsPath);
    assert.equal(workspace.available, false);
    assert.equal(workspace.owns(folder), false);
    await assert.rejects(host.ensureReady(), /Restricted Mode|제한 모드/);
    // A command reports a refusal in the status bar and the log, not as a rejection VS Code would show in a pop-up.
    const logged = [], { write } = host.output;
    host.output.write = (level, text) => { logged.push(text); };
    try { await vscode.commands.executeCommand('pomp.requestFiles', folder); }
    finally { host.output.write = write; }
    assert.ok(logged.some(text => /Restricted Mode|제한 모드/.test(text)), logged.join('\n'));
    assert.equal(host.ready, false);
    assert.equal(host.child, undefined);
  });
});
