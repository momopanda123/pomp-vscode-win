import { send } from './protocol';

/**
 * Remembers the element the user put the focus on (`data-pomp-last-focus`), so the extension can put the focus back there
 * (`host/restoreFocus`, after a build or run). While VS Code moves its own panes around, the WebView gets and loses
 * the focus several times and Chromium then moves it to the first focusable element (the Chat tab), so neither
 * `document.activeElement` nor the element active at the last blur is reliable. A focus counts when it lands on a text field (Chromium
 * never moves the focus to one on its own), on the element the user just pressed the pointer on, or right after a key that moves the
 * focus (Tab, the arrows of a list).
 */
const ATTRIBUTE = 'data-pomp-last-focus';
/** A focus this soon after the pointer press or the navigation key is that input's. */
const USER_INPUT_MS = 1000;
const NAVIGATION_KEYS: ReadonlySet<string> = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);

/** The field the user last put the focus on, else the one that has it now; null when neither is on screen. */
export function lastFocused(): HTMLElement | null {
  return [document.querySelector(`[${ATTRIBUTE}]`), document.activeElement].find((element): element is HTMLElement =>
    element instanceof HTMLElement && element !== document.body && element.getClientRects().length > 0) ?? null;
}

/** VS Code does not tell the extension whether a view has the keyboard, nor that a click brought it there. */
function reportFocus(): void {
  let focused: boolean | undefined;
  let since = Number.NEGATIVE_INFINITY;
  let pressed = Number.NEGATIVE_INFINITY;
  const report = (): void => {
    if (focused === document.hasFocus()) return;
    focused = !focused;
    since = performance.now();
    send('ui/focusState', { focused, clicked: focused && since - pressed <= USER_INPUT_MS });
  };
  focused = !document.hasFocus();
  report();
  window.addEventListener('focus', report);
  window.addEventListener('blur', report);
  window.addEventListener('pointerdown', () => {
    // The press arrives before the focus it brings, or right after it.
    if (!focused) pressed = performance.now();
    else if (performance.now() - since <= USER_INPUT_MS) send('ui/focusState', { focused, clicked: true });
  }, true);
  // VS Code runs its build and run keys itself. The extension only learns that they were pressed here.
  window.addEventListener('keydown', event => {
    if (event.altKey || event.metaKey) return;
    if (event.key === 'F5' && !event.shiftKey || event.ctrlKey && event.shiftKey && event.code === 'KeyB') send('ui/focusState', { launch: true });
  }, true);
}

export function installFocusMemory(): void {
  rememberComposerIme();
  reportFocus();
  let pressed: { target: Node; at: number } | undefined;
  let navigated = Number.NEGATIVE_INFINITY;
  window.addEventListener('pointerdown', event => { if (event.target instanceof Node) pressed = { target: event.target, at: performance.now() }; }, true);
  window.addEventListener('keydown', event => { if (NAVIGATION_KEYS.has(event.key) && !event.ctrlKey && !event.altKey) navigated = performance.now(); }, true);
  document.addEventListener('focusin', event => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || target === document.body) return;
    const now = performance.now();
    const byPointer = pressed !== undefined && now - pressed.at <= USER_INPUT_MS && (target === pressed.target || target.contains(pressed.target));
    if (!isTextField(target) && !byPointer && now - navigated > USER_INPUT_MS) return;
    document.querySelectorAll(`[${ATTRIBUTE}]`).forEach(element => { if (element !== target) element.removeAttribute(ATTRIBUTE); });
    target.setAttribute(ATTRIBUTE, '');
  }, true);
}

// Losing the *window* is different from choosing another field. Chromium keeps activeElement
// across an application switch, but its Windows IME context can come back in Latin mode.
function rememberComposerIme(): void {
  let field: HTMLElement | undefined;
  let suspended = false;
  let mode: 'sample' | 'hangul' | 'latin' | undefined;
  function observe(action: NonNullable<typeof mode>) {
    if (action !== 'sample' && mode === action) return;
    mode = action;
    send('ui/composerIme', { action });
  }
  function focused() {
    const target = document.activeElement;
    if (!document.hasFocus() || !(target instanceof HTMLElement)) return;
    if (target.hasAttribute('data-pomp-composer')) {
      if (target !== field) { field = target; observe('sample'); }
      else if (suspended) send('ui/composerIme', { action: 'resume' });
      suspended = false;
    } else if (isTextField(target) || !suspended) field = undefined;
  }
  function suspend() {
    if (field && !document.hasFocus()) suspended = true;
  }
  window.addEventListener('blur', suspend);
  window.addEventListener('focus', focused);
  document.addEventListener('focusout', event => {
    if (event.target !== field) return;
    if (!document.hasFocus()) suspend();
    else field = undefined;
  }, true);
  document.addEventListener('focusin', focused, true);
  document.addEventListener('compositionupdate', event => {
    if (event.target === field && !suspended && /\p{Script=Hangul}/u.test(event.data)) observe('hangul');
  }, true);
  // An intentional 한/영 switch wins, even if the user leaves before typing another syllable.
  document.addEventListener('keyup', event => {
    if (event.target === field && !suspended && (event.key === 'HangulMode' || event.code === 'Lang1' || event.code === 'AltRight')) observe('sample');
  }, true);
  document.addEventListener('input', event => {
    if (event.target !== field || suspended || !(event instanceof InputEvent)) return;
    const data = event.data ?? '';
    if ((event.inputType === 'insertText' || event.inputType === 'insertCompositionText') && /[\u3000\uFF01-\uFF5E]/.test(data)) {
      send('ui/composerIme', { action: 'halfwidth' });
      return;
    }
    if (!event.isComposing && event.inputType === 'insertText' && /^[A-Za-z]$/.test(data)) observe('latin');
  }, true);
}

function isTextField(element: HTMLElement): boolean {
  return element instanceof HTMLTextAreaElement || element.isContentEditable
    || (element instanceof HTMLInputElement && !['button', 'checkbox', 'radio', 'range', 'submit', 'reset', 'file', 'color'].includes(element.type));
}
