import * as vscode from 'vscode';
import { existsSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { showFailure } from '../status';
import { t } from '../language';
import { customBindings, withBindings } from './shortcutKeys';
import { updateTextFile } from './textFile';

/** Keeps keybindings.json in step with pomp.shortcuts and pomp.language. */
export function registerShortcuts(context: vscode.ExtensionContext) {
  const apply = async () => {
    const settings = vscode.workspace.getConfiguration('pomp');
    const bindings = customBindings(settings.get<Record<string, unknown>>('shortcuts') ?? {}, settings.get<string>('language', 'auto'));
    const state = JSON.stringify(bindings);
    if (state === context.globalState.get('shortcutBindings', '[]')) return;
    try {
      const storage = dirname(context.globalStorageUri.fsPath), user = dirname(storage);
      if (basename(storage) !== 'globalStorage') return;
      // The setting is one for all profiles; each profile has its own file.
      const profiles = join(user, 'profiles');
      const folders = existsSync(profiles) ? readdirSync(profiles, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => join(profiles, entry.name)) : [];
      // Some files may change and others not: until all have, no state counts as written.
      await context.globalState.update('shortcutBindings', 'partial');
      let failure: unknown;
      for (const file of [user, ...folders].map(folder => join(folder, 'keybindings.json'))) {
        // A file that cannot be changed must not keep the other profiles from theirs.
        try {
          if (!await updateTextFile(file, text => withBindings(text, bindings))) {
            throw new Error(t('POMP: keybindings.json is not valid, so the shortcut was not changed.', 'POMP: keybindings.json 형식이 잘못되어 단축키를 바꾸지 못했어요.'));
          }
        } catch (error) { failure ??= error; }
      }
      if (failure) throw failure;
      await context.globalState.update('shortcutBindings', state);
    } catch (error) { showFailure(error); }
  };
  let last = apply();
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
    if (event.affectsConfiguration('pomp.shortcuts') || event.affectsConfiguration('pomp.language')) last = last.then(apply);
  }));
}
