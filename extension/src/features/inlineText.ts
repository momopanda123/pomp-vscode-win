import type { TextChange } from './textTracking';

export const typingDelay = 450;
const maxTyped = 16, maxSuggestion = 2000;
const singleLineConfig = /\.(?:ini|cfg|conf|inf|properties|env|toml|editorconfig)$/i;
const suffixCharacter = /[\s)\]};,>"']/;
const space = /\s/;

export function isSingleLineConfig(path: string, languageId: string) {
  return singleLineConfig.test(path) || languageId === 'ini' || languageId === 'properties';
}

/** Code follows the caret on its line. Only white space and closing characters an editor adds by itself leave room for a suggestion. */
export function suppressedBySuffix(lineSuffix: string) {
  return /[^\s)\]};,>"']/.test(lineSuffix);
}

/**
 * Fits a model's completion to the text around the caret: it never repeats the line's own beginning or end or the lines right below, and
 * stays on one line in the middle of a line and in configuration files.
 */
export function fitSuggestion(raw: string, linePrefix: string, lineSuffix: string, nextLines: readonly string[], eol: string, singleLineOnly: boolean) {
  let text = raw.replace(/\r\n?/g, '\n');
  if (linePrefix) {
    const prefix = linePrefix.trimStart();
    // A lone operator may be the start of //, ++, ==, etc., not an echoed prefix.
    if (prefix.length !== 1 || /[\p{L}\p{Nd}]/u.test(prefix)) {
      if (text.startsWith(linePrefix)) text = text.slice(linePrefix.length);
      else if (prefix.length >= 2 && text.startsWith(prefix)) text = text.slice(prefix.length);
    }
  }
  const newline = text.indexOf('\n');
  if (singleLineOnly || lineSuffix) {
    if (newline >= 0) text = text.slice(0, newline);
    if (lineSuffix) text = trimRepeatedSuffix(text, lineSuffix);
  } else if (newline >= 0) text = trimRepeatedLines(text, nextLines, eol);
  if (!text.trim()) return '';
  if (text.length <= maxSuggestion) return text;
  return text.slice(0, /[\r\ud800-\udbff]/.test(text[maxSuggestion - 1]) ? maxSuggestion - 1 : maxSuggestion);
}

function trimRepeatedSuffix(text: string, suffix: string) {
  // Match the longest trailing run against the start of the suffix. The editor's own spacing stays, even if the model wrote ");" where
  // the editor has " ) ;".
  if (!suffix.trim()) return text.trimEnd();
  let start = text.length;
  while (start > 0 && suffixCharacter.test(text[start - 1])) start--;
  const compact = suffix.replace(/\s+/g, '');
  for (let cut = start; cut < text.length; cut++) {
    if (space.test(text[cut]) || !compact.startsWith(text.slice(cut).replace(/\s+/g, ''))) continue;
    const kept = text.slice(0, preservePairs(text, cut));
    return space.test(suffix[0]) ? kept.trimEnd() : kept;
  }
  return text;
}

function trimRepeatedLines(text: string, nextLines: readonly string[], eol: string) {
  const lines = text.split('\n');
  let count = lines.length;
  while (count > 1 && !lines[count - 1].trim()) count--;
  let next = 0;
  while (next < nextLines.length && !nextLines[next].trim()) next++;
  // Only a complete end of the proposal can overlap the following code. A matching line in the middle says nothing about the statements
  // after it.
  for (let n = Math.min(count - 1, nextLines.length - next); n > 0; n--) {
    const first = count - n;
    if (!lines.slice(first, count).every((line, index) => line.trim() === nextLines[next + index].trim())) continue;
    const cut = lines.slice(0, first).join('\n').length;
    if (preservePairs(text, cut) !== cut) continue;
    count = first;
    while (count > 1 && !lines[count - 1].trim()) count--;
    break;
  }
  return lines.slice(0, count).join(eol);
}

/**
 * A closing token belongs to the insertion if its opener is in the retained text: before ");", keep both characters of "()" in "bar()",
 * but not the extra ");".
 */
function preservePairs(text: string, cut: number) {
  const pairs: { close: string; start: number }[] = [];
  let end = cut;
  for (let i = 0; i < text.length && (i < cut || pairs.length); i++) {
    const c = text[i];
    // An unmatched '<' in e.g. check(a<b) is a comparison, not a generic argument.
    if (c === ')' || c === ']' || c === '}') while (pairs.at(-1)?.close === '>') pairs.pop();
    const pair = pairs.at(-1);
    if (pair) {
      if (c === pair.close) {
        pairs.pop();
        if (pair.start < cut && i >= cut) end = i + 1;
        continue;
      }
      if (/["'`]/.test(pair.close)) {
        if (c === '\\') i++;
        continue;
      }
    }
    if (c === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) {
      const block = text[i + 1] === '*';
      i = text.indexOf(block ? '*/' : '\n', i + 2);
      if (i < 0) break;
      if (block) i++;
      continue;
    }
    const close = c === '(' ? ')' : c === '[' ? ']' : c === '{' ? '}' : c === '"' || c === "'" || c === '`' ? c :
      c === '<' && i > 0 && !space.test(text[i - 1]) ? '>' : '';
    if (close) pairs.push({ close, start: i });
  }
  return end;
}

/** What the last edits allow: a new request, or the rest of the suggestion the user is typing along with. */
export class InlineTyping {
  private suggestion?: { document: object; offset: number; text: string };
  private typed?: { document: object; version: number; at: number; blocked?: boolean };

  /** `replayed`: an undo or redo, which can insert text too, even the text of the suggestion. */
  change(document: object, version: number, changes: readonly TextChange[], replayed: boolean, now: number) {
    const { suggestion } = this;
    this.clear();
    if (replayed) return;
    const [first] = changes;
    if (suggestion?.document === document && changes.length === 1 && !first.rangeLength && first.text &&
        first.rangeOffset === suggestion.offset && suggestion.text.startsWith(first.text)) {
      // Typed to its end or accepted: nothing more to show, and no request either.
      const text = suggestion.text.slice(first.text.length);
      if (text) this.suggestion = { document, offset: suggestion.offset + first.text.length, text };
      return;
    }
    const inserted = changes.reduce((sum, change) => sum + change.text.length, 0);
    if (inserted > 0 && inserted <= maxTyped) this.typed = { document, version, at: now };
  }

  show(document: object, offset: number, text: string) {
    this.typed = undefined;
    this.suggestion = { document, offset, text };
  }

  remaining(document: object, offset: number) {
    return this.suggestion?.document === document && this.suggestion.offset === offset ? this.suggestion.text : undefined;
  }

  /** How long to wait before a request for the text just typed; undefined when it must not be sent. */
  delay(document: object, version: number, listOpen: boolean, now: number) {
    const { typed } = this;
    if (typed?.document !== document || typed.version !== version) return;
    const wait = Math.max(0, typed.at + typingDelay - now);
    if (listOpen) typed.blocked = true;
    // The completion list was open when the request was due. Closing the list later is not typing.
    return listOpen || typed.blocked && !wait ? undefined : wait;
  }

  caret(document: object, offset?: number) {
    if (this.suggestion?.document === document && this.suggestion.offset !== offset) this.suggestion = undefined;
  }

  clear() { this.suggestion = this.typed = undefined; }
}
