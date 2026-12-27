import { env, workspace } from 'vscode';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import manifest from '../package.json';

/** The languages POMP is available in, with the codes of PompLanguage.All in the host. */
export const languages = (Object.assign({}, ...manifest.contributes.configuration.map(group => group.properties)) as
  Record<string, { enum: string[] }>)['pomp.language'].enum.slice(1); // after "auto"

/** The POMP language of a VS Code display language ("pt-br", "zh-tw"); English when there is none. */
export function languageOf(locale: string) {
  const [language, ...parts] = locale.toLowerCase().split('-');
  const code = language === 'zh' ? (parts.some(part => ['hant', 'cht', 'tw', 'hk', 'mo'].includes(part)) ? 'zh-Hant' : 'zh-Hans')
    : language === 'pt' ? 'pt-BR' : language === 'no' || language === 'nn' ? 'nb' : language;
  return languages.includes(code) ? code : 'en';
}

export function currentLanguage() {
  const choice = workspace.getConfiguration('pomp').get<string>('language') ?? 'auto';
  return languages.includes(choice) ? choice : languageOf(env.language);
}

let texts: { language: string; table: Record<string, string> } | undefined;

/** The translations of a language, keyed by the English text (texts/<code>.json). */
function translations(language: string) {
  if (texts?.language !== language) {
    let table: Record<string, string> = {};
    try { table = JSON.parse(readFileSync(join(__dirname, '..', 'texts', `${language}.json`), 'utf8')); } catch { /* English is shown */ }
    texts = { language, table };
  }
  return texts!.table;
}

/** The text in the POMP language, with its `{0}`-style places filled in. A text without a translation is shown in English. */
export function t(english: string, korean: string, ...values: unknown[]) {
  const language = currentLanguage();
  const text = language === 'ko' ? korean : language === 'en' ? english : translations(language)[english] ?? english;
  return values.length ? text.replace(/\{(\d+)\}/g, (place, index) => index < values.length ? String(values[index]) : place) : text;
}
