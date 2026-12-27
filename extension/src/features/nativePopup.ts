import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export interface MenuItem { id: string; label: string; enabled?: boolean }
export interface NativePopup<T> {
  /** The user's answer; undefined when the popup closed without one. */
  answer: Promise<T | undefined>;
  close(): void;
}

/**
 * A small window of `Pomp.VSCode.Prompt` at the mouse pointer. It closes itself on Esc and when it is no longer the active window.
 * Call before anything moves the focus: the process reads the pointer position as it starts, the request can follow.
 */
export function openPopup<T>(executable: string, mode: 'compare' | 'menu', request: Promise<object>): NativePopup<T> {
  // The extension host is a child of the VS Code process that owns the windows.
  const child = spawn(executable, [String(process.ppid), 'pointer', mode], { stdio: 'pipe' });
  const answer = new Promise<T | undefined>((resolve, reject) => {
    let stderr = '';
    child.stdin.on('error', () => undefined); // The window can close while the request is on its way; 'close' follows.
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    child.once('error', reject);
    child.once('close', code => code ? reject(new Error(stderr.trim() || `exit ${code}`)) : resolve(undefined));
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', line => resolve(JSON.parse(line)));
    request.then(value => child.stdin.write(JSON.stringify(value) + '\n'), error => { child.stdin.end(); reject(error); });
  });
  return { answer, close: () => child.stdin.end() };
}

/** A context menu whose window has started but does not show before it has its items. */
export interface NativeMenu {
  /** Resolves to the chosen item's id. */
  show(items: MenuItem[], colors: Record<string, string>): Promise<string | undefined>;
  close(): void;
}

/** Like {@link openPopup}, call before the first await. `close` also ends a window that never got its items. */
export function openMenu(executable: string): NativeMenu {
  let send!: (request: object) => void;
  const popup = openPopup<{ id: string }>(executable, 'menu', new Promise<object>(resolve => { send = resolve; }));
  popup.answer.catch(() => undefined); // A window that fails while the items are collected is reported by `show`.
  return {
    show: async (items, colors) => {
      send({ items, colors });
      return (await popup.answer)?.id;
    },
    close: popup.close,
  };
}
