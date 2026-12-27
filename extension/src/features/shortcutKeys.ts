import manifest from '../../package.json';

// VS Code reads the keys of commands from the manifest and from keybindings.json only. The manifest holds the default of each
// pomp.shortcuts setting, active while the setting has that value. Any other key goes to the user's keybindings.json, as the original
// puts its option values into the Visual Studio key bindings. `when` names the setting and its value: it marks the rows POMP owns, and
// a row whose setting has changed since does nothing.
export interface Binding { key: string; command: string; args?: unknown; when: string }

const defaults = (manifest.contributes.keybindings as { key: string; command: string; args?: unknown; when?: string }[]).flatMap(row => {
  const setting = /config\.pomp\.shortcuts\.(\w+) == '([^ ]+)'/.exec(row.when ?? '');
  // Only a command with a twin for each language has this condition, see build/menu-languages.mjs.
  const language = / && config\.pomp\.language == (\S+)$/.exec(row.when ?? '')?.[1];
  return setting ? [{ ...row, language, setting: setting[1], condition: setting[0], preset: setting[2], when: row.when!.replace(' && config.pomp.language == auto', '') }] : [];
});
const named: Record<string, string> = { control: 'ctrl', return: 'enter', esc: 'escape', del: 'delete', ins: 'insert' };

/** The key of VS Code for an option value like "Ctrl+Alt+T"; "" for none and undefined for text that is no usable shortcut (UiShortcutChords). */
export function vscodeKey(text: string, slash = false): string | undefined {
  if (!text.trim()) return '';
  const parts = text.split('+').map(part => part.trim().toLowerCase()).filter(Boolean).map(part => named[part] ?? part);
  const modifiers = ['ctrl', 'alt', 'shift'].filter(name => parts.includes(name));
  const keys = parts.filter(part => !modifiers.includes(part));
  if (parts.length > 4 || keys.length !== 1) return undefined;
  const [key] = keys, special = /^f([1-9]|1[0-2])$/.test(key);
  if (!special && !/^([a-z0-9]|enter|escape|space|tab|backspace|delete|insert|home|end|pageup|pagedown|up|down|left|right)$/.test(key) &&
    !(slash ? key === '/' : ",.;'".includes(key))) return undefined;
  if (!special && !modifiers.includes('ctrl') && !modifiers.includes('alt')) return undefined; // It would be typed.
  return [...modifiers, key].join('+');
}

/** The rows keybindings.json needs for these settings: none while each has its default. A menu shows the key of its own command only, so the rows name the commands of the menus in `language`. */
export function customBindings(values: Record<string, unknown>, language = 'auto'): Binding[] {
  const localized = defaults.some(row => row.language === language) ? language : 'auto';
  return defaults.flatMap(({ key, command, args, when, language: own, setting, condition, preset }) => {
    const value = values[setting];
    if (own && own !== localized || typeof value !== 'string' || value === preset) return [];
    const chosen = vscodeKey(value, setting === 'knowledgeTag') ?? key;
    if (!chosen) return [];
    // Every other character as an escape: it stands for itself alone and cannot end the literal.
    const exact = value.replace(/[^A-Za-z0-9]/g, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
    const same = `config.pomp.shortcuts.${setting} =~ /^${exact}$/`;
    // Alt+L belongs to the find widget while that is open; any other key does not.
    const scope = setting === 'liveFollow' && chosen !== 'alt+l' ? when.replace('!findWidgetVisible && ', '') : when;
    return [{ key: chosen, command, ...args !== undefined && { args }, when: scope.replace(condition, () => same) }];
  });
}

/** One object of the list, and the comma after it. */
interface Row { start: number; end: number; comma?: number }

/** Where the list of keybindings.json opens and its rows are; "empty" for a file without one and undefined for text that is no list of objects. */
function readList(text: string): { open: number; rows: Row[] } | 'empty' | undefined {
  const tokens = /\/\/.*|\/\*[\s\S]*?\*\/|"(?:[^"\\\r\n]|\\.)*"|\S/g;
  const rows: Row[] = [], closing: string[] = [];
  let open: number | undefined;
  for (const { 0: token, index } of text.matchAll(tokens)) {
    if (token.startsWith('//') || token.startsWith('/*')) continue;
    if (open === undefined) {
      if (token !== '[') return undefined;
      open = index;
      closing.push(']');
    } else if (!closing.length || token === '"') return undefined; // Text after the list, or a string without its end.
    else if (token === '{' || token === '[') {
      if (closing.length === 1) {
        if (token === '[') return undefined;
        rows.push({ start: index, end: index });
      }
      closing.push(token === '{' ? '}' : ']');
    } else if (token === '}' || token === ']') {
      if (closing.pop() !== token) return undefined;
      if (closing.length === 1) rows[rows.length - 1].end = index + 1;
    } else if (closing.length === 1) {
      if (token !== ',') return undefined;
      if (rows.length) rows[rows.length - 1].comma ??= index;
    }
  }
  return closing.length ? undefined : open === undefined ? 'empty' : { open, rows };
}

/** A row in the form POMP writes. One the user wrote, commented out or added a comment to is the user's. */
function ownRow(text: string): Binding | undefined {
  let row: Partial<Binding>;
  try { row = JSON.parse(text); } catch { return undefined; }
  return typeof row.command === 'string' && row.command.startsWith('pomp.') && typeof row.when === 'string' && /config\.pomp\.shortcuts\.\w+ =~ /.test(row.when) &&
    Object.keys(row).every(name => ['key', 'command', 'args', 'when'].includes(name)) ? row as Binding : undefined;
}

/** The file with exactly these POMP rows, or undefined when it holds no list. The user's own text stays as it is, and so does a POMP row whose key the user changed there. */
export function withBindings(text: string, bindings: Binding[]): string | undefined {
  // Nothing to add and no row of POMP to remove: even a file POMP cannot read is fine.
  if (!bindings.length && !text.includes('config.pomp.shortcuts.')) return text;
  let list = readList(text);
  if (list === 'empty') {
    if (!bindings.length) return text;
    text += (text && !text.endsWith('\n') ? '\n' : '') + '[\n]\n';
    list = readList(text);
  }
  if (!list || list === 'empty') return undefined;
  const id = ({ command, args, when }: Binding) => JSON.stringify([command, args, when]);
  const missing = new Map(bindings.map(binding => [id(binding), binding]));
  const removed = list.rows.filter(({ start, end }) => {
    const row = ownRow(text.slice(start, end));
    return row && !missing.delete(id(row));
  });
  let result = text;
  for (const { start, end, comma } of removed.reverse()) {
    let after = result.slice(end);
    if (comma !== undefined) after = (after.slice(0, comma - end) + after.slice(comma - end + 1)).replace(/^[ \t]+(?=\r?\n|$)/, '');
    // The line goes with its row. Text that follows on it must not move up behind a comment.
    const before = result.slice(0, start);
    result = (/^(\r?\n|$)/.test(after) ? before.replace(/(\r?\n)?[ \t]*$/, '') : before) + after;
  }
  if (!missing.size) return result;
  // First in the list: a later row of the user wins.
  const line = result.includes('\r\n') ? '\r\n' : '\n', rest = result.slice(list.open + 1);
  const rows = [...missing.values()].map(binding => `${line}  ${JSON.stringify(binding)}`).join(',');
  return result.slice(0, list.open + 1) + rows + (list.rows.length > removed.length ? ',' : '') + (/^[ \t]*\r?\n/.test(rest) ? '' : line) + rest;
}
