// VS Code takes menu texts from package.nls*.json in its own display language. The original's menus follow POMP's language option, so each
// command of a right-click menu or a view title gets a twin with a fixed title for every language (".ko", ".en", ...), chosen by `config.pomp.language`; the
// command itself stays for "auto". Exactly one of them shows, and has the shortcut. Run after changing a menu, its texts or its shortcuts.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const surfaces = ['editor/context', 'explorer/context', 'pomp.editor', 'pomp.explorer', 'webview/context', 'editor/lineNumber/context',
  'view/title', 'view/item/context'];
const file = name => fileURLToPath(new URL(`../extension/${name}`, import.meta.url));
const read = name => readFileSync(file(name), 'utf8');
const auto = 'config.pomp.language == auto';
const source = read('package.json'), manifest = JSON.parse(source);
const languages = manifest.contributes.configuration.map(group => group.properties['pomp.language']).find(Boolean).enum.filter(code => code !== 'auto');
const twins = new RegExp(`\\.(?:${languages.join('|')})$`);
const twin = command => twins.test(command ?? '');
const both = (when, language) => when ? `${/\|\|/.test(when) ? `(${when})` : when} && ${language}` : language;
function bare(when) {
  if (when === auto) return undefined;
  const rest = when?.endsWith(` && ${auto}`) ? when.slice(0, -auto.length - 4) : when;
  return rest !== when ? rest.replace(/^\((.*\|\|.*)\)$/, '$1') : when;
}
const entry = (row, when) => {
  const { command, key, group, when: _, ...rest } = row;
  return { command, ...key && { key }, ...rest, ...when && { when }, ...group && { group } };
};

function update(contributes, texts) {
  const { menus } = contributes;
  const translated = new Set(surfaces.flatMap(surface => menus[surface].map(row => row.command)).filter(command => command && !twin(command)));
  const expand = rows => rows.filter(row => !twin(row.command)).flatMap(row => {
    if (!translated.has(row.command)) return [row];
    const when = bare(row.when);
    return [entry(row, both(when, auto)), ...languages.map(language =>
      entry({ ...row, command: `${row.command}.${language}` }, both(when, `config.pomp.language == ${language}`)))];
  });
  for (const surface of surfaces) menus[surface] = expand(menus[surface]);
  contributes.keybindings = expand(contributes.keybindings);
  contributes.commands = contributes.commands.filter(({ command }) => !twin(command)).flatMap(row => !translated.has(row.command) ? [row] :
    [row, ...languages.map(language => ({ ...row, command: `${row.command}.${language}`, title: texts[language][row.title.slice(1, -1)] }))]);
  menus.commandPalette = [...menus.commandPalette.filter(({ command }) => !twin(command)),
    ...contributes.commands.filter(({ command }) => twin(command)).map(({ command }) => ({ command, when: 'false' }))];
}

/** Rows of a list on one line each, as the file is written by hand. */
function format(value, pad = '', depth = 0) {
  const flat = JSON.stringify(value, null, 1).replace(/\n\s*/g, ' ');
  if (value === null || typeof value !== 'object' || depth >= 3 && flat.length < 260) return flat;
  const inner = pad + '  ', list = Array.isArray(value);
  const rows = Object.entries(value).map(([key, item]) => inner + (list ? '' : `${JSON.stringify(key)}: `) + format(item, inner, depth + 1));
  return rows.length ? `${list ? '[' : '{'}\n${rows.join(',\n')}\n${pad}${list ? ']' : '}'}` : flat;
}

// VS Code's own names of the languages it writes in another way.
const files = { en: 'package.nls.json', 'zh-Hans': 'package.nls.zh-cn.json', 'zh-Hant': 'package.nls.zh-tw.json', 'pt-BR': 'package.nls.pt-br.json' };
update(manifest.contributes, Object.fromEntries(languages.map(code => [code, JSON.parse(read(files[code] ?? `package.nls.${code}.json`))])));
const result = (format(manifest) + '\n').replace(/\n/g, source.includes('\r\n') ? '\r\n' : '\n');
if (process.argv[2] !== '--check') writeFileSync(file('package.json'), result);
else if (JSON.stringify(JSON.parse(source)) !== JSON.stringify(manifest)) throw new Error('Run node build/menu-languages.mjs: the menu translations are out of date.');
