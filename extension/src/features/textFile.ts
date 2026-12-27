import { randomUUID } from 'node:crypto';
import { open, readFile, realpath, rename, rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const missing = (error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; return undefined; };

/**
 * Changes a UTF-8 file of the user in one step: a crash leaves the old or the new file, and a change someone else made meanwhile is read
 * again instead of overwritten. False, with the file untouched, when it is not UTF-8 or `change` returns undefined.
 */
export async function updateTextFile(file: string, change: (text: string) => string | undefined): Promise<boolean> {
  for (let attempt = 1; ; attempt++) {
    // Settings are often links into a dotfiles folder: renaming over the link would cut it.
    const target = await realpath(file).catch(missing) ?? file;
    const before = await readFile(target).catch(missing);
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(before); } catch { return false; }
    const next = change(text);
    if (next === undefined) return false;
    if (next === text) return true;
    const temporary = `${target}.pomp-${randomUUID()}.tmp`;
    try {
      const handle = await open(temporary, 'wx');
      try {
        await handle.writeFile(next);
        await handle.sync();
      } finally { await handle.close(); }
      const now = await readFile(target).catch(missing);
      if (now && before ? now.equals(before) : now === before) {
        await rename(temporary, target);
        return true;
      }
      if (attempt === 5) throw new Error(`${target} keeps changing.`);
    } catch (error) {
      // Another program may have the file open for a moment.
      if (attempt === 5 || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    } finally { await rm(temporary, { force: true }); }
    await delay(attempt * 50);
  }
}
