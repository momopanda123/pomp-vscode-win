import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const vscode = createRequire(import.meta.url)('vscode');

describe('POMP before account setup', () => {
  it('asks for model setup rather than sending to an unbound session; reference insertion stays local', async () => {
    const api = await vscode.extensions.getExtension('momopanda123.pomp-vscode-win').activate();
    const folder = vscode.workspace.workspaceFolders[0].uri;
    api.workspace.update(folder.fsPath);
    await api.host.ensureReady();
    const file = vscode.Uri.joinPath(folder, 'src', 'bundle.spec');
    const editor = await vscode.window.showTextDocument(file);
    editor.selection = new vscode.Selection(0,0,0,7);
    const prefills = [];
    const subscription = api.chat.onMessage(({type,payload}) => {
      if (type === 'composer/prefill') prefills.push(payload);
    });
    const config = vscode.workspace.getConfiguration('pomp');
    const previous = config.inspect('language').globalValue;
    const logged = [], { write } = api.host.output;
    api.host.output.write = (level, text) => { logged.push(text); };
    try {
      for (const [language, warning] of [['en', /Set up a model/], ['ko', /모델을 설정/], ['ja', /モデル/], ['en', /Set up a model/]]) {
        await config.update('language', language, vscode.ConfigurationTarget.Global);
        logged.length = 0;
        await vscode.commands.executeCommand('pomp.addEditorToContextBasket');
        assert.ok(logged.some(text => warning.test(text)), logged.join('\n'));
      }
      assert.deepEqual(prefills, []);
      // The command response and composer/prefill notification travel independently over JSON-RPC.
      const arrived = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`No composer/prefill received: ${logged.join('|')}`)), 5000);
        const wait = api.chat.onMessage(({ type, payload }) => {
          if (type !== 'composer/prefill') return;
          clearTimeout(timer);
          wait.dispose();
          resolve(payload);
        });
      });
      await vscode.commands.executeCommand('pomp.insertCodeReference');
      const prefill = await arrived;
      assert.equal(prefills.length, 1, logged.join('|'));
      assert.equal(prefill.codeReference.text, 'project');
      assert.ok(!prefill.send);
    } finally {
      api.host.output.write = write;
      subscription.dispose();
      await config.update('language', previous, vscode.ConfigurationTarget.Global);
    }
  });
});
