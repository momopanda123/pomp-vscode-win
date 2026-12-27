import { strict as assert } from 'node:assert';
import { existsSync, linkSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { customBindings, vscodeKey, withBindings } from '../../src/features/shortcutKeys';
import { updateTextFile } from '../../src/features/textFile';

const rows = (text?: string) => JSON.parse(text!.replace(/\/\/.*/g, '').replace(/,(\s*\])/, '$1')) as { key: string; command: string; when?: string; args?: unknown }[];

describe('Shortcut settings', () => {
  it('reads the notation of the options page', () => {
    for (const [text, key] of [['Shift+Alt+Q', 'alt+shift+q'], [' ctrl + PageUp', 'ctrl+pageup'], ['F5', 'f5'], ['Alt+Esc', 'alt+escape'], ['', ''],
      ['A', undefined], ['Shift+D', undefined], ['Alt+Q+W', undefined], ['Alt+/', undefined], ['Alt', undefined]] as const) assert.equal(vscodeKey(text), key, text);
    assert.equal(vscodeKey('Alt+/', true), 'alt+/');
  });
  it('needs no row for a default or a blank value, and the default key for unusable text', () => {
    assert.deepEqual(customBindings({ openPomp: 'Shift+Alt+Q', newConversation: '', send: 'Ctrl+Enter', allow: 'Alt+Y' }), []);
    assert.deepEqual(customBindings({ openPomp: 'nonsense' }).map(row => [row.key, row.command]), [['shift+alt+q', 'pomp.openChat']]);
    const scope = customBindings({ requestFiles: 'Ctrl+Alt+R' });
    assert.deepEqual(scope.map(row => [row.key, row.command, row.args]), [['ctrl+alt+r', 'pomp.requestEditorFile', undefined],
      ['ctrl+alt+r', 'pomp.requestEditorFile', 'elsewhere'], ['ctrl+alt+r', 'pomp.requestFiles', undefined]]);
    assert.equal(scope[2].when, 'filesExplorerFocus && config.pomp.shortcuts.requestFiles =~ /^Ctrl\\u002bAlt\\u002bR$/');
  });
  it('leaves Alt+L to the find widget, but no other key of live follow', () => {
    const when = (liveFollow: string) => customBindings({ liveFollow }).map(row => [row.key, row.when]);
    assert.deepEqual(when('Ctrl+Alt+L'), [['ctrl+alt+l', 'config.pomp.shortcuts.liveFollow =~ /^Ctrl\\u002bAlt\\u002bL$/']]);
    assert.deepEqual(when('alt + l'), [['alt+l', '!findWidgetVisible && config.pomp.shortcuts.liveFollow =~ /^alt\\u0020\\u002b\\u0020l$/']]);
    assert.deepEqual(when('nonsense'), [['alt+l', '!findWidgetVisible && config.pomp.shortcuts.liveFollow =~ /^nonsense$/']]);
    assert.deepEqual(when('Alt+L'), []);
  });
  it('binds the menu command of the chosen language, so that the menu shows the key', () => {
    const values = { openPomp: 'Ctrl+Alt+P', addFileToContext: 'Ctrl+Alt+I', toggleFocus: 'Ctrl+Alt+J', requestFiles: 'Ctrl+Alt+R',
      liveFollow: 'Ctrl+Alt+L', liveBookmarks: 'Ctrl+Alt+K' };
    const plain = ['pomp.toggleFocus', 'pomp.requestEditorFile', 'pomp.requestEditorFile', 'pomp.requestFiles', 'pomp.toggleLiveFollow', 'pomp.toggleLiveBookmarks'];
    for (const language of ['ko', 'pt-BR']) {
      const bindings = customBindings(values, language);
      assert.deepEqual(bindings.map(row => row.command), [`pomp.openChat.${language}`, ...plain, `pomp.addEditorToContextBasket.${language}`]);
      assert.equal(bindings[0].when, `config.pomp.shortcuts.openPomp =~ /^Ctrl\\u002bAlt\\u002bP$/ && config.pomp.language == ${language}`);
      assert.ok(bindings.slice(1, -1).every(row => !row.when.includes('config.pomp.language')));
    }
    const auto = customBindings(values, 'auto');
    assert.deepEqual(auto.map(row => row.command), ['pomp.openChat', ...plain, 'pomp.addEditorToContextBasket']);
    assert.deepEqual(auto, customBindings(values));
    assert.deepEqual(auto, customBindings(values, 'xx'), 'a language without menu commands');
  });
  it('replaces its rows when the language changes', () => {
    const korean = customBindings({ openPomp: 'Ctrl+Alt+P' }, 'ko'), auto = customBindings({ openPomp: 'Ctrl+Alt+P' });
    assert.deepEqual(rows(withBindings(withBindings('[\n]\n', korean)!, auto)).map(row => row.command), ['pomp.openChat']);
    assert.deepEqual(rows(withBindings(withBindings('[\n]\n', auto)!, korean)).map(row => row.command), ['pomp.openChat.ko']);
  });
  it('changes only its own rows of keybindings.json', () => {
    const chosen = customBindings({ openPomp: 'Ctrl+Alt+P' }), next = customBindings({ openPomp: 'Ctrl+Alt+O' });
    assert.deepEqual(rows(withBindings('', chosen)), chosen);
    assert.deepEqual(rows(withBindings('// Place your key bindings in this file\n[\n]', chosen)), chosen);
    const user = '// mine [x]\r\n[\r\n    // keep\r\n    { "key": "ctrl+k", "command": "a", "when": "config.pomp.shortcuts.openPomp == \'\'" }\r\n]\r\n';
    const added = withBindings(user, chosen)!;
    assert.deepEqual(rows(added).map(row => row.command), ['pomp.openChat', 'a']);
    assert.equal(withBindings(added, chosen), added, 'unchanged when it is applied again');
    assert.deepEqual(rows(withBindings(added, next)).map(row => row.key), ['ctrl+alt+o', 'ctrl+k']);
    assert.equal(withBindings(added, []), user, 'back to the default leaves the file as the user had it');
    const edited = added.replace('ctrl+alt+p', 'ctrl+alt+z');
    assert.equal(withBindings(edited, chosen), edited, 'a key the user set in VS Code stays');
    assert.equal(withBindings('{ broken', chosen), undefined);
  });
  it('never drops what the user wrote', () => {
    const chosen = customBindings({ openPomp: 'Ctrl+Alt+P' }), own = JSON.stringify(chosen[0]);
    const when = `"when": ${JSON.stringify(chosen[0].when)}`;
    for (const row of [
      `{ "key": "ctrl+k", "command": "mine", ${when} }`,
      `{ "key": "ctrl+k", /* note */ "command": "pomp.openChat", ${when} }`,
      `{ "key": "ctrl+k", "command": "pomp.openChat", ${when}, }`,
      `// ${own}`, `/* ${own} */`,
      `{ "key": "ctrl+k", "command": "type", "args": { "text": "]{ // \\" }" } }`,
    ]) {
      const text = `[\n  ${row}\n]\n`, added = withBindings(text, chosen)!;
      assert.equal(withBindings(text, []), text, row);
      assert.ok(added.includes(row) && added.includes(own), row);
      assert.equal(withBindings(added, []), text, row);
    }
    const user = '{ "key": "ctrl+k", "command": "a" }';
    assert.deepEqual(rows(withBindings(`[ // note\n  ${own}, ${user}\n]`, [])), [JSON.parse(user)], 'a row on the same line does not become a comment');
    assert.deepEqual(rows(withBindings(`[${user}, ${own}]`, [])), [JSON.parse(user)]);
    for (const text of ['[', '[ { ]', '[]]', '[] x', '[ "a ]', '[ /* ]', '["a"]', '{}']) assert.equal(withBindings(text, chosen), undefined, text);
  });
  describe('file of the user', () => {
    let folder: string, file: string;
    beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'pomp-keys-')); file = join(folder, 'keybindings.json'); });
    afterEach(() => rmSync(folder, { recursive: true, force: true }));
    const only = () => assert.deepEqual(readdirSync(folder).filter(name => name.endsWith('.tmp')), []);
    it('is replaced whole, created when missing and left alone without a change', async () => {
      assert.equal(await updateTextFile(file, text => text), true);
      assert.equal(existsSync(file), false);
      assert.equal(await updateTextFile(file, text => text + 'one'), true);
      linkSync(file, join(folder, 'before'));
      assert.equal(await updateTextFile(file, text => text + ' 둘'), true);
      assert.equal(readFileSync(file, 'utf8'), 'one 둘');
      assert.equal(readFileSync(join(folder, 'before'), 'utf8'), 'one', 'the old file was not written into');
      only();
    });
    it('keeps a change made meanwhile', async () => {
      writeFileSync(file, 'a');
      let calls = 0;
      assert.equal(await updateTextFile(file, text => { if (!calls++) writeFileSync(file, 'ab'); return text + '!'; }), true);
      assert.deepEqual([readFileSync(file, 'utf8'), calls], ['ab!', 2]);
      only();
    });
    it('is not touched when it is refused or not UTF-8', async () => {
      const bytes = Buffer.from([0x5b, 0xff, 0x5d]);
      writeFileSync(file, bytes);
      assert.equal(await updateTextFile(file, () => 'x'), false);
      assert.deepEqual(readFileSync(file), bytes);
      writeFileSync(file, '\uFEFF[]');
      assert.equal(await updateTextFile(file, () => undefined), false);
      assert.equal(await updateTextFile(file, text => text + '\n'), true);
      assert.equal(readFileSync(file, 'utf8'), '\uFEFF[]\n');
      only();
    });
  });
});
