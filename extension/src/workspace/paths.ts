import { realpathSync } from 'node:fs';
import * as path from 'node:path';

export function samePath(a: string, b: string) {
  return !!a && !!b && path.isAbsolute(a) && path.isAbsolute(b) && path.relative(a, b) === '';
}

export function contains(root: string, file: string) {
  const relative = path.relative(root, file);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

/** Reject device paths, alternate streams and traversal before touching the filesystem. */
export function localPath(value: string) {
  return typeof value === 'string' && value.length > 0 && value.length <= 32767 &&
    !/^[\\/]{2}/.test(value) && !/[\x00-\x1f<>"|?*:]/.test(value.replace(/^[a-z]:[\\/]/i, '')) &&
    !value.split(/[\\/]/).some(s => s === '..' || (s !== '.' && /[. ]$/.test(s)) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s));
}

export function workspacePath(root: string, value: string, openDocument = false) {
  if (!root || !localPath(value)) throw new Error('Invalid workspace path.');
  const file = path.resolve(root, value);
  if (!contains(root, file)) throw new Error('Path outside the selected POMP workspace.');
  let physical: string | undefined;
  for (let existing = file; physical === undefined; existing = path.dirname(existing)) {
    try { physical = realpathSync.native(existing); }
    catch (error) {
      // An open document or an attachment can outlive its disk file. Its nearest existing directory still counts.
      if (!openDocument || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  if (!contains(realpathSync.native(root), physical)) throw new Error('Path outside the selected POMP workspace.');
  return file;
}
