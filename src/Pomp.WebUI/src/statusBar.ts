import { useEffect, useSyncExternalStore } from 'react';
import { send } from './protocol';

export type StatusLevel = 'error' | 'warning' | 'info';

/** Last notice that could not reach the VS Code status bar; null once one gets through again. */
let undelivered: { text: string; level: StatusLevel } | null = null;
const listeners = new Set<() => void>();
const setUndelivered = (value: typeof undelivered): void => {
  if (value?.text === undelivered?.text && value?.level === undelivered?.level) return;
  undelivered = value;
  for (const listener of listeners) listener();
};

/**
 * Show a short notice in the VS Code status bar. If the extension is unreachable,
 * keep it for the page's banner (useUndeliveredStatus).
 */
export function reportStatus(text: string, level: StatusLevel = 'error'): void {
  const line = text.replace(/\s+/gu, ' ').trim();
  if (!line) return;
  if (send('ui/status', { text: line, level })) setUndelivered(null);
  else setUndelivered({ text: line, level });
}

/** Reports `text` each time it becomes a new non-empty value (an unchanged notice is not repeated on every render). */
export function useStatusReport(text: string | null | undefined, level: StatusLevel = 'error'): void {
  useEffect(() => { if (text) reportStatus(text, level); }, [text, level]);
}

/** The notice for the banner above the chat, if any. */
export function useUndeliveredStatus(): { text: string; level: StatusLevel } | null {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => undelivered);
}

/** The banner dismissed: nothing to show until the next notice fails. */
export function dismissUndeliveredStatus(): void { setUndelivered(null); }
