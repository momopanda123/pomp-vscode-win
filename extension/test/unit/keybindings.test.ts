import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

interface Keybinding {
  command: string;
  key: string;
  when?: string;
}

interface MenuRow { command?: string; submenu?: string; when?: string; group?: string }
interface Setting { enum?: string[]; enumItemLabels?: string[] }

const manifest = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as {
  contributes: {
    commands: { command: string; icon?: string; enablement?: string }[]; keybindings: Keybinding[];
    menus: Record<string, MenuRow[]>; configuration: { properties: Record<string, Setting> }[];
  };
};
const settings: Record<string, Setting> = Object.assign({}, ...manifest.contributes.configuration.map(group => group.properties));
const languages = settings['pomp.language'].enum!.filter(code => code !== 'auto');
const twin = new RegExp(`\\.(?:${languages.join('|')})$`);

describe('Contributed keybindings', () => {
  const { keybindings, commands } = manifest.contributes;
  const knownCommands = new Set(commands.map(entry => entry.command));

  it('uses the shortcuts of the Visual Studio extension, each on one key slot', () => {
    // PompOptionsPage.cs, "Shortcuts". VS Code has no solution explorer scope for one command, so the request scope has two.
    const original = {
      openChat: 'shift+alt+q', newConversation: 'shift+alt+n', toggleFocus: 'alt+j', requestEditorFile: 'shift+alt+l', requestFiles: 'shift+alt+l',
      toggleLiveFollow: 'alt+l', toggleLiveBookmarks: 'alt+k', addEditorToContextBasket: 'shift+alt+i', askEditor: 'alt+m', addToKnowledge: 'alt+/',
    };
    for (const [command, key] of Object.entries(original)) {
      const keys = new Set(keybindings.filter(item => item.command.replace(twin, '') === `pomp.${command}`).map(item => item.key));
      assert.deepEqual([...keys], [key], command);
    }
    const seen = new Set<string>();
    for (const item of keybindings) {
      assert.ok(knownCommands.has(item.command), `Unknown command ${item.command}`);
      const slot = `${item.key.toLowerCase()}\0${item.when ?? ''}`;
      assert.ok(!seen.has(slot), `Duplicate keybinding slot: ${item.key} (${item.when ?? 'global'})`);
      seen.add(slot);
    }
  });
});

describe('Contributed commands, menus and settings', () => {
  const { commands, menus } = manifest.contributes;

  it('labels each disk edit policy with its own text', () => {
    const policy = settings['pomp.diskEditPolicy'];
    assert.deepEqual(policy.enum, ['guarded', 'deny']);
    assert.deepEqual(policy.enumItemLabels, ['%pomp.settings.diskEditPolicy.guarded%', '%pomp.settings.diskEditPolicy.deny%']);
  });
  it('offers "Add to Context" only while POMP is active, with its icon', () => {
    const { enablement, icon } = commands.find(entry => entry.command === 'pomp.addToContextBasket')!;
    assert.deepEqual({ enablement, icon }, { enablement: 'pomp.active', icon: '$(add)' });
  });
  it('offers "Add to Knowledge" for one selection of an editor', () => {
    assert.ok(commands.find(entry => entry.command === 'pomp.addToKnowledge')!.enablement?.includes('pomp.singleSelection'));
    assert.deepEqual(menus.commandPalette.filter(row => row.command === 'pomp.addToKnowledge'),
      [{ command: 'pomp.addToKnowledge', when: '!filesExplorerFocus' }]);
  });
  it('compares a live change from the line numbers wherever the marks are', () => {
    const rows = menus['editor/lineNumber/context'].filter(row => row.command?.replace(twin, '') === 'pomp.compareLiveChange');
    assert.equal(rows.length, languages.length + 1);
    for (const row of rows) assert.ok(!row.when?.includes('liveChangeMarkPosition'), `${row.command}: ${row.when}`);
  });
  it('shows the view menus in the language of POMP', () => {
    for (const surface of ['view/title', 'view/item/context']) {
      const rows = menus[surface], bases = rows.filter(row => !twin.test(row.command!));
      assert.ok(bases.length, surface);
      for (const base of bases) for (const language of ['auto', ...languages]) {
        const id = language === 'auto' ? base.command : `${base.command}.${language}`;
        const matching = rows.filter(row => row.command === id);
        assert.equal(matching.length, 1, `${surface}: ${id}`);
        assert.ok(matching[0].when?.endsWith(`config.pomp.language == ${language}`), `${surface}: ${id}: ${matching[0].when}`);
      }
    }
  });
  it('names the reference commands of the top-level menus like the original', () => {
    const labels = (name: string) => {
      const texts = JSON.parse(readFileSync(join(process.cwd(), name), 'utf8'));
      return ['copyCodeReference', 'insertCodeReference', 'copyExplorerPaths', 'insertExplorerPaths'].map(id => texts[`pomp.${id}`]);
    };
    assert.deepEqual(labels('package.nls.json'), ['Copy Code Reference for POMP', 'Insert Code Reference into POMP Input',
      'Copy Path Reference for POMP', 'Insert Path Reference into POMP Input']);
    assert.deepEqual(labels('package.nls.ko.json'), ['POMP용 코드 참조 복사', 'POMP 입력창에 코드 참조 삽입',
      'POMP용 경로 참조 복사', 'POMP 입력창에 경로 참조 삽입']);
  });
});
