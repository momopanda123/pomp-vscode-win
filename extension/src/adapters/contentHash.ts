import { createHash } from 'node:crypto';

export const lineBreak = /\r\n|[\r\n\u0085\u2028\u2029]/;

/** Pomp.Tools.TextUtil.SplitLines: a final separator terminates, rather than creates, a line. */
export function splitLines(text: string): string[] {
  const lines = text.split(lineBreak);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** Pomp.Adapters.ContentHash: normalize CR but not Unicode separators, then SHA-256 of WTF-8. */
export function contentHash(text: string): string {
  const normalized = text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
  const hash = createHash('sha256');
  // Unicode regex mode consumes valid surrogate pairs as a single scalar. Only lone units match.
  let cursor = 0;
  for (const match of normalized.matchAll(/[\ud800-\udfff]/gu)) {
    hash.update(normalized.slice(cursor, match.index));
    const unit = match[0].charCodeAt(0);
    hash.update(Buffer.from([0xe0 | (unit >> 12), 0x80 | ((unit >> 6) & 63), 0x80 | (unit & 63)]));
    cursor = match.index + 1;
  }
  return hash.update(normalized.slice(cursor)).digest('hex');
}
