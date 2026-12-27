import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const requireExtension = createRequire(new URL('../extension/package.json', import.meta.url));
const ts = requireExtension('typescript');
const { outputText } = ts.transpileModule(
  readFileSync(new URL('../extension/src/settingsManager.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } },
);

function readSettings(values = {}) {
  const exports = {};
  const vscode = {
    env: { language: 'en-US' },
    workspace: { getConfiguration: () => ({ inspect: key => values[key] }) },
  };
  runInNewContext(outputText, { exports, require: id => id === 'vscode' ? vscode : id === './language' ? { languageOf: tag => tag } : requireExtension(id === '../package.json' ? './package.json' : id) });
  return exports.readSettings();
}

test('a number outside its range takes the nearest limit, anything else the default', () => {
  for (const [value, expected] of [[0, 1], [17, 16], [1.5, 1], [null, 4], ['3', 4], [true, 4]]) {
    const { modePolicy } = readSettings({
      'modePolicy.maxUltraWorkers': { globalValue: value }, 'modePolicy.confirm': { globalValue: false }, 'modePolicy.maxMinutes': { globalValue: 30 },
    });
    assert.deepEqual([modePolicy.confirm, modePolicy.maxMinutes, modePolicy.maxUltraWorkers], [false, 30, expected]);
  }
});

test('only user settings reach the host, as the objects it expects', () => {
  const workspaceOnly = value => ({ workspaceValue: value, workspaceFolderValue: value, globalLanguageValue: value });
  const defaults = readSettings({ defaultWorkScopeMode: workspaceOnly('strict'), 'modePolicy.maxUltraWorkers': workspaceOnly(2) });
  assert.equal(defaults.defaultStrictWorkScope, false);
  assert.equal(defaults.showRemainingQuota, false);
  assert.equal(defaults.modePolicy.maxUltraWorkers, 4);
  assert.equal(defaults.shortcuts.permissionMode, 'Alt+Q');
  assert.deepEqual([defaults.model, defaults.thinkingLevel, defaults.dictation.language, defaults.defaultAgent], [null, null, null, 'pomp']);
  const user = readSettings({ defaultWorkScopeMode: { globalValue: 'strict' }, usageGraphBasis: { globalValue: 'remaining' },
    model: { globalValue: ' custom/model ' }, 'modelRoles.slow': { globalValue: 'a/b' } });
  assert.ok(user.defaultStrictWorkScope && user.showRemainingQuota);
  assert.equal(user.model, 'custom/model');
  assert.equal(user.modelRoles.slow, 'a/b');
});
