/** The VS Code page, extension and host bound compact JSON in UTF-16 units, not prompt/NDJSON bytes. */
export const MAX_ENVELOPE_CHARS = 4_000_000;
/** File contents of one drop, sent beside the envelope as ArrayBuffers. */
export const MAX_DROP_BYTES = 32 * 1024 * 1024;

export function envelopeChars(frame: unknown): number {
  const json = JSON.stringify(frame);
  // JSON.NET serializes these as six-character escapes even though JSON.stringify leaves them literal.
  const separator = /[\u0085\u2028\u2029]/g;
  let chars = json.length;
  while (separator.test(json)) chars += 5;
  return chars;
}
