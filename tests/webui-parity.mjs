// node tests/webui-parity.mjs <clean POMP checkout>. Uses React's server renderer, not a running IDE.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
const root = fileURLToPath(new URL('../', import.meta.url));
const { build } = createRequire(new URL('../extension/package.json', import.meta.url))('esbuild');
const modules = resolve(root, 'src/Pomp.WebUI/node_modules');

// Use the same renderer for both editions. Expose only the translation tables from each in-memory bundle.
async function load(directory) {
  const result = await build({
    stdin: { resolveDir: resolve(directory, 'src/Pomp.WebUI/src'), loader: 'tsx', contents: `
      import { renderToStaticMarkup } from 'react-dom/server';
      import { I18nContext, LocaleContext, makeTranslate, tables } from './i18n';
      import { EditorModelSection } from './components/EditorModelSection';
      import { ProvidersSection } from './components/ProvidersSection';
      export { tables };
      export function cards(locale, providers, busy) {
        const cmd = { feedback: () => ({pending:false}), sent: {} };
        return renderToStaticMarkup(<LocaleContext.Provider value={locale}>
          <I18nContext.Provider value={makeTranslate(locale)}>
            <EditorModelSection setup={{providers, models:[]}} cmd={cmd} connected inert={busy} />
            <ProvidersSection signIns={providers} loading={!providers.length} required={false} busy={busy} inert={false} />
          </I18nContext.Provider>
        </LocaleContext.Provider>);
      }` },
    bundle: true, write: false, platform: 'node', format: 'esm', jsx: 'automatic', loader: { '.css': 'empty' },
    define: { 'import.meta.env.DEV': 'false', 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'host-independent-renderer', setup(context) {
      context.onResolve({ filter: /^react(?:-dom)?(?:\/|$)/ }, args => ({
        path: pathToFileURL(createRequire(resolve(modules, '../package.json')).resolve(args.path)).href, external: true,
      }));
      context.onLoad({ filter: /[\\/]src[\\/]i18n\.ts$/ }, async args => ({
        loader: 'ts', contents: (await readFile(args.path, 'utf8')) + '\nexport { tables };',
      }));
    }}],
  });
  return import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'));
}

// Differences tied to VS-only APIs rather than a rename of the IDE.
function translated(key, text, locale) {
  if (key === 'composer.dropUnsupported') return locale === 'ko' ? '클립 버튼이나 붙여넣기로 첨부하세요'
    : 'Attach with the clip button or paste instead';
  if (key === 'bundled.skill.vs-project') return text.replace('Visual Studio', '.NET');
  if (key === 'slash.workspaceManaged') text = locale === 'ko'
    ? text.replace('솔루션이나 폴더를', '폴더나 작업 영역을')
    : text.replace('the solution or folder', 'a folder or workspace');
  return text.replace(/\b(?:Visual Studio|VS)\b/g, 'VS Code');
}

if (!process.argv[2]) throw new Error('Pass a clean original POMP checkout');
const upstream = await load(resolve(process.argv[2])), local = await load(root);

// Tool presets, skill scopes, rule choices and the texts moved out of components for translation come from the original after v0.7.9. Drop this once a tag has them.
const addedKeys = [...['delete', 'deleteQuestion', 'empty', 'label', 'missing', 'name', 'nameRequired', 'new', 'none', 'save', 'users'].map(key => `presets.${key}`),
  'tools.agentTools', 'skills.custom', 'rules.nameInvalid', 'basket.title', 'terminal.findings', 'terminal.truncated',
  ...['noReply', 'title', 'capture', 'truncated', 'pause', 'play', 'rewind', 'speed', 'position', 'empty'].map(key => `playback.${key}`),
  ...['ChatTitle', 'Open', 'Collapse', 'Waiting', 'Assignment', 'NoMessages', 'Loading'].map(key => `mode.worker${key}`),
  ...Object.keys(local.tables.ko).filter(key => key.startsWith('toolHelp.'))];
const changedTexts = {
  ko: { 'agents.tools.all': '기본', 'basket.totalHint': '작업 대상·첨부 파일 경로·지식·규칙 토큰 합계', 'knowledge.ruleNameHint': '한글·영문 소문자·숫자·하이픈 2~40자 (.mdc 파일명)' },
  en: { 'composer.filesTruncated': 'Showing the first {count} files', 'update.localFirstNote': 'Local settings are updated first',
    'update.apiKeysFirstNote': 'API keys are updated first', 'ext.requires': 'Also installs: {titles}',
    'agents.tools.all': 'Default', 'basket.totalHint': 'Total tokens for targets, attached file paths, knowledge and rules', 'knowledge.ruleNameHint': '2–40 lowercase letters, Hangul, digits, or hyphens (.mdc filename)' },
};
function afterTag(table, locale) {
  const { 'tools.conversation': _, 'ext.installed': _installed, 'skills.kind.omp': _omp, 'composer.targetPartnerTitle': _partnerTitle, ...rest } = table;
  return { ...rest, ...changedTexts[locale] };
}

const accounts = [
  { id: 'anthropic', name: 'Anthropic', authenticated: true, available: true, accounts: [{}, {}] },
  { id: 'sarvam', name: 'Sarvam', authenticated: false, available: false },
];
for (const locale of ['ko', 'en']) {
  const original = afterTag(upstream.tables[locale], locale), actual = local.tables[locale];
  assert.deepEqual(Object.keys(actual).sort(), [...Object.keys(original), ...addedKeys].sort());
  for (const [key, value] of Object.entries(original)) assert.equal(actual[key], translated(key, value, locale), `${locale}: ${key}`);
  for (const providers of [[], accounts]) for (const busy of [false, true]) {
    assert.equal(local.cards(locale, providers, busy), upstream.cards(locale, providers, busy));
  }
  console.log(`PASS ${locale}: ${Object.keys(original).length} translations and 4 model/subscription renders`);
}
