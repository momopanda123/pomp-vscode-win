const maxText = 20000;
const withheld = '[withheld]';
// Whole words of a camelCase, dotted or dashed name, so that "maxTokenizationLineLength" is not a token.
const secretName = /(^|[._-])(token|secret|password|passwd|passphrase|credentials?|authorization|cookie|api[_-]?key|private[_-]?key|access[_-]?key)s?($|[._-])/i;
const secretMap = /(^|\.)(env|headers)(\.|$)/i;

export function page<T>(rows: readonly T[], offset: number, size: number): { items: T[]; total: number; nextOffset?: number } {
  const end = offset + size;
  return { items: rows.slice(offset, end), total: rows.length, ...(end < rows.length && { nextOffset: end }) };
}

function secret(key: string) {
  return secretMap.test(key) || secretName.test(key.replace(/([a-z0-9])([A-Z])/g, '$1_$2'));
}

/** What the model may see of a setting: values under a secret-looking name, environments and headers are withheld. */
export function redact(value: unknown, key = ''): unknown {
  if (Array.isArray(value)) return value.map(item => redact(item, key));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, redact(item, key ? `${key}.${name}` : name)]));
  }
  return value !== undefined && value !== null && secret(key) ? withheld : value;
}

export function settingText(value: unknown): { value?: string; truncated?: true } {
  const text = JSON.stringify(value);
  if (text === undefined) return {};
  return text.length > maxText ? { value: text.slice(0, maxText), truncated: true } : { value: text };
}

/** An agent must not loosen its own approvals or the workspace's trust, even with an approval that looks like an ordinary setting. */
export function requireChangeable(key: string) {
  if (!/^(\[[\w-]+\])+$|^[\w-]+(\.[\w-]+)*$/.test(key)) throw new Error('Pass one exact setting key.');
  if (/^(pomp|security|chat\.tools)(\.|$)/i.test(key)) throw new Error(`${key} protects this session. Ask the user to change it in VS Code Settings.`);
}
