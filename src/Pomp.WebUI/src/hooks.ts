import { createContext, useContext, useEffect, useRef, useState, type Dispatch, type RefObject } from 'react';
import { logToHost, onMessage, send } from './protocol';
import { envelopeRejection } from './limits';
import type { Translate } from './i18n';
import type { ComposerInputElement } from './components/AttachmentInputElement';
import { newId } from './format';
import { reportStatus } from './statusBar';
import { imeOwnsKey } from './shortcuts';
import type { Action, Stamped } from './state';
import { applyTheme, windowColors } from './theme';
import type { SetupUsage } from './setup';
import { MAX_DROP_BYTES } from './uiEnvelope';
import { nextUsageReset } from './usage';

/** The applied host option, shared by every account quota graph in this WebView. */
export const RemainingQuotaContext = createContext(false);
export const useRemainingQuota = (): boolean => useContext(RemainingQuotaContext);

/** The applied host option: newly mounted thinking blocks start expanded without force-toggling existing ones. */
export const AutoExpandThinkingContext = createContext(false);
export const useAutoExpandThinking = (): boolean => useContext(AutoExpandThinkingContext);

/** Streaming deltas are coalesced into one reducer pass (and one React render) per ~30 fps frame. */
const FLUSH_MS = 33;

let readySent = false;

/** Installs the host listener, then announces `ui/ready` (the host queues everything until that message). */
export function useHostPump(dispatch: Dispatch<Action>): void {
  useEffect(() => {
    let queue: Stamped[] = [];
    let timer: number | undefined;
    let lastFlush = 0;

    const flush = (): void => {
      timer = undefined;
      lastFlush = performance.now();
      const batch = queue;
      queue = [];
      if (batch.length > 0) dispatch({ type: 'host', batch });
    };

    const off = onMessage((msg) => {
      // The theme is applied immediately; it is not part of the reducer state.
      if (msg.type === 'host/theme' || msg.type === 'theme/changed') return applyTheme(msg.payload);
      if (msg.type === 'host/themeColors') return void send('ui/themeColors', { requestId: msg.payload.requestId, colors: windowColors() });
      if (msg.type === 'host/ping') return void send('ui/pong', {});
      if (msg.type === 'host/insertText') return void document.execCommand('insertText', false, msg.payload.text);
      if (msg.type === 'host/focus' || msg.type === 'host/restoreFocus' || msg.type === 'host/drop') return;
      queue.push({ msg, at: Date.now() });
      if (timer === undefined) timer = window.setTimeout(flush, Math.max(0, lastFlush + FLUSH_MS - performance.now()));
    });

    if (!readySent) {
      readySent = true; // React StrictMode runs effects twice in dev; the host must get exactly one ui/ready
      send('ui/ready', {});
    }

    return () => {
      off();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [dispatch]);
}

/** `Esc` anywhere in the tool window returns focus to the composer (it never answers or dismisses a dialog). */
export function useEscapeToComposer(input: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented && !imeOwnsKey(event)) input.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [input]);
}

/**
 * When VS Code gives the view focus (its icon or header was clicked), the webview can put it on the first tabbable control: the Chat
 * tab, drawn with a keyboard focus ring and a keyboard tooltip. A click on that tab never shows either. Focus that arrives from outside
 * the page with no key or pointer press in it moves to the composer when the Chat tab is shown, and off the tab bar otherwise.
 */
export function useHostFocusRedirect(input: RefObject<HTMLElement | null>, chatShown: () => boolean): void {
  useEffect(() => {
    let lastInput = -Infinity;
    const mark = (): void => { lastInput = performance.now(); };
    const onFocusIn = (event: FocusEvent): void => {
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>('.shell-tab') : null;
      if (!target || event.relatedTarget !== null || performance.now() - lastInput < 600) return;
      if (chatShown() && input.current) input.current.focus({ preventScroll: true });
      else target.blur();
    };
    window.addEventListener('pointerdown', mark, true);
    window.addEventListener('keydown', mark, true);
    document.addEventListener('focusin', onFocusIn, true);
    return () => {
      window.removeEventListener('pointerdown', mark, true);
      window.removeEventListener('keydown', mark, true);
      document.removeEventListener('focusin', onFocusIn, true);
    };
  }, [input, chatShown]);
}

/** The Windows paths of the `file:` URIs in a `text/uri-list` (comment lines and other schemes are left out). */
export function fileUriPaths(list: string): string[] {
  const paths: string[] = [];
  for (const line of list.split(/\r?\n/)) {
    const value = line.trim();
    if (!value || value.startsWith('#')) continue;
    try {
      const url = new URL(value);
      if (url.protocol !== 'file:') continue;
      const path = decodeURIComponent(url.pathname).replace(/^\/(?=[A-Za-z]:)/, '').replace(/\//g, '\\');
      paths.push(url.host ? `\\\\${url.host}${path}` : path);
    } catch { /* not a URI */ }
  }
  return paths;
}

/** The resources of a drag from VS Code's Explorer or editor tabs. */
const CODE_URIS = 'application/vnd.code.uri-list';

/** Leave text-only drags from the editor to the browser. */
export function isFileDrag(types: readonly string[]): boolean {
  return types.includes('Files') || types.includes('text/uri-list') || types.includes(CODE_URIS);
}

function draggedPaths(data: DataTransfer): string[] {
  const listed = fileUriPaths(data.getData(CODE_URIS) || data.getData('text/uri-list'));
  return listed.length ? listed : data.getData('text/plain').split(/\r?\n/).map(line => line.trim()).filter(line => /^(?:[A-Za-z]:[\\/]|\\\\)/.test(line));
}

interface DropOptions { dispatch: Dispatch<Action>; t: Translate }
interface DropSlot { sessionId: string; requestId: string }

/**
 * Accepts a file drag that is over the page. The effect must be one the source allows, or the browser refuses the drop. A move is never
 * accepted, since the source would then remove its file.
 */
export function acceptFileDrag(event: DragEvent): void {
  const data = event.dataTransfer!;
  event.preventDefault();
  data.dropEffect = data.effectAllowed === 'link' || data.effectAllowed === 'linkMove' ? 'link' : 'copy';
}

/**
 * Sends the files of a drop to the host (`ui/dropFiles`); false when nothing was sent. A drag from VS Code names its files. A drag from
 * Windows Explorer or a browser gives the page only their contents: the host looks for the same file in the workspace, else keeps a
 * copy. Folders are left out.
 * `input`: the drop landed on the message input, which reserved a place for the files; the host answers with `ui/pasteFilesResult`
 * instead of adding them to the basket.
 */
function sendDroppedFiles(dropped: DataTransfer | string[], options: DropOptions, input?: DropSlot): boolean {
  const data = Array.isArray(dropped) ? undefined : dropped;
  const paths = Array.isArray(dropped) ? dropped : draggedPaths(dropped);
  if (paths.length) {
    const payload = { ...input, paths };
    if (!envelopeRejection({ type: 'ui/dropFiles', payload })) return send('ui/dropFiles', payload);
    reportStatus(options.t('composer.tooLargeEncoded'), 'warning');
    return false;
  }
  if (!data) return false;
  // Readable only during the event itself.
  const files = [...data.items].flatMap(item => item.kind === 'file' && !item.webkitGetAsEntry()?.isDirectory ? item.getAsFile() ?? [] : []);
  if (files.length) void sendFileContents(files, options, input);
  else if (!data.types.includes('Files')) reportStatus(options.t('composer.dropUnsupported'), 'warning');
  return files.length > 0;
}

async function sendFileContents(files: File[], { dispatch, t }: DropOptions, input?: DropSlot): Promise<void> {
  let room = MAX_DROP_BYTES;
  let error = t('error.hostUnavailable');
  try {
    const contents = [];
    for (const file of files) {
      const { name, size, lastModified } = file;
      const data = size <= room ? await file.arrayBuffer() : undefined;
      room -= data?.byteLength ?? 0;
      contents.push({ name, size, lastModified, data });
    }
    if (send('ui/dropFiles', { ...input, files: contents })) return;
  } catch { error = t('composer.filesFailed'); }
  if (input) releaseSlot(dispatch, input, error);
  else reportStatus(error);
}

/** Gives a reserved place back when no host answer will come for it. */
export function releaseSlot(dispatch: Dispatch<Action>, slot: DropSlot, error?: string): void {
  dispatch({ type: 'host', batch: [{ at: Date.now(), msg: { type: 'ui/pasteFilesResult', payload: { ...slot, files: [], error } } }] });
}

/** Files dropped on the message input at `at`, as chips and with them in the basket. They follow a selection instead of replacing it. */
export function dropIntoInput(dropped: DataTransfer | string[], input: ComposerInputElement, options: DropOptions, sessionId: string, focus: boolean, at: { clientX: number; clientY: number }): void {
  if (focus) {
    if ('placeCaretAt' in input) input.placeCaretAt(at);
    else {
      const caret = document.caretPositionFromPoint?.(at.clientX, at.clientY);
      if (caret?.offsetNode === input) input.setSelectionRange(caret.offset, caret.offset);
    }
    // Where the browser cannot tell the place.
    if (input.selectionStart !== input.selectionEnd) input.setSelectionRange(input.selectionEnd, input.selectionEnd);
    input.focus({ preventScroll: true });
  }
  const slot = { sessionId, requestId: newId() };
  options.dispatch({ type: 'queueDraftReference', sessionId, reference: { pasteId: slot.requestId } });
  if (!sendDroppedFiles(dropped, options, slot)) releaseSlot(options.dispatch, slot);
}

/**
 * Tells the host where the page is on the screen: it takes the files dragged onto the chat, because VS Code keeps them from the page.
 * Only a mouse event knows the position; the size is known at once.
 */
function useChatArea(): void {
  useEffect(() => {
    const report = (event?: MouseEvent): void => {
      send('ui/chatArea', { width: window.innerWidth, height: window.innerHeight, scale: window.devicePixelRatio,
        ...(event && { windowX: event.screenX - window.screenX, windowY: event.screenY - window.screenY, pageX: event.clientX, pageY: event.clientY }) });
    };
    const resized = (): void => report();
    report();
    window.addEventListener('resize', resized);
    document.documentElement.addEventListener('mouseenter', report);
    return () => {
      window.removeEventListener('resize', resized);
      document.documentElement.removeEventListener('mouseenter', report);
    };
  }, []);
}

/**
 * Files dropped anywhere on the page go into the context basket (`sendDroppedFiles`); the message input takes its own drops first and
 * shows them as chips too. The drop is always cancelled, which keeps the WebView from navigating to the file.
 * Plain text dragged from the editor still drops into the composer.
 * Most drags reach the host instead (`useChatArea`), which names the files in `host/drop`. One that still comes here ends on the
 * document: VS Code's own listeners on the window would take it back unless Shift is held.
 */
export function useFileDrops(options: DropOptions & { blocked: () => boolean; inputRef: RefObject<ComposerInputElement | null>; sessionId?: string; composing: boolean }): void {
  useChatArea();
  const latest = useRef(options); latest.current = options;
  useEffect(() => {
    const handled = (event: DragEvent): boolean => !!event.dataTransfer && isFileDrag(event.dataTransfer.types);
    // Text goes where the browser puts it, unless VS Code's listeners on the window take it back.
    const text = (event: DragEvent): void => {
      if (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable]:not([contenteditable="false"])')) event.stopPropagation();
    };
    const over = (event: DragEvent): void => {
      if (!handled(event)) return text(event);
      acceptFileDrag(event); event.stopPropagation();
    };
    const off = onMessage(({ type, payload }) => {
      if (type !== 'host/drop') return;
      const { blocked, composing, inputRef: { current: input }, sessionId } = latest.current;
      if (blocked()) return;
      const on = document.elementFromPoint(payload.x, payload.y);
      if (on && input?.contains(on) && !input.readOnly && !input.disabled && sessionId)
        dropIntoInput(payload.paths, input, latest.current, sessionId, !composing, { clientX: payload.x, clientY: payload.y });
      else sendDroppedFiles(payload.paths, latest.current);
    });
    const drop = (event: DragEvent): void => {
      if (!handled(event)) return text(event);
      event.preventDefault();
      if (!latest.current.blocked()) sendDroppedFiles(event.dataTransfer!, latest.current);
    };
    document.addEventListener('dragenter', over);
    document.addEventListener('dragover', over);
    document.addEventListener('drop', drop);
    return () => {
      off();
      document.removeEventListener('dragenter', over);
      document.removeEventListener('dragover', over);
      document.removeEventListener('drop', drop);
    };
  }, []);
}

/** Forwards uncaught page errors to the host log (`ui/log`). */
export function useGlobalErrorLogging(): void {
  useEffect(() => {
    const onError = (event: ErrorEvent): void =>
      logToHost('error', `${event.message} (${event.filename}:${event.lineno}:${event.colno})`);
    const onRejection = (event: PromiseRejectionEvent): void =>
      logToHost('error', `Unhandled rejection: ${String(event.reason)}`);
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, []);
}

/** Current time, refreshed every `intervalMs` while `active` (drives countdowns). */
export function useNow(active: boolean, intervalMs = 250): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [active, intervalMs]);
  return now;
}

/**
 * The time usage is shown at: it moves on at each limit's reset time, so a limit that reset shows its new window (0%) then, without
 * waiting for another render; checked again at least hourly (a computer that slept past a reset).
 */
export function useUsageNow(usage: SetupUsage | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  const next = nextUsageReset(usage, now);
  useEffect(() => {
    const wait = Math.min(3_600_000, next === undefined ? 3_600_000 : Math.max(0, next - Date.now()) + 500);
    const id = window.setTimeout(() => setNow(Date.now()), wait);
    return () => window.clearTimeout(id);
  }, [next, now]);
  return now;
}

/** After a countdown hits zero the host normally sends *_dismiss; if it never does, drop the request locally. */
const EXPIRY_GRACE_MS = 2500;

/**
 * Remaining milliseconds until `receivedAt + timeoutMs` (null without a timeout). `onExpired` fires once, a short
 * grace period after the countdown reached zero.
 */
export function useCountdown(receivedAt: number, timeoutMs: number | undefined, onExpired?: () => void): number | null {
  const enabled = timeoutMs !== undefined && timeoutMs > 0;
  const now = useNow(enabled);
  const remaining = enabled ? Math.max(0, receivedAt + timeoutMs - now) : null;

  const callback = useRef(onExpired);
  callback.current = onExpired;
  const expired = remaining === 0;
  useEffect(() => {
    if (!expired) return;
    const id = window.setTimeout(() => callback.current?.(), EXPIRY_GRACE_MS);
    return () => window.clearTimeout(id);
  }, [expired]);

  return remaining;
}
