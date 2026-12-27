import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { send } from '../protocol';
import './context-menu.css';

export interface ContextMenuItem {
  id: string;
  label: string;
  testId?: string;
  /** A show/hide style choice: rendered as a menuitemcheckbox with a check mark when true. */
  checked?: boolean;
  onSelect: () => void;
}

/** Non-empty text currently selected in the page, optionally requiring the selection to intersect `container`. */
export function selectedTextIn(container?: HTMLElement | null): string | undefined {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return undefined;
  const text = selection.toString();
  if (!text) return undefined;
  if (!container) return text;
  for (let i = 0; i < selection.rangeCount; i++) {
    if (selection.getRangeAt(i).intersectsNode(container)) return text;
  }
  return undefined;
}

/**
 * Renderless context-menu host. Call `menuProps(items)` on a target element: right-click
 * (or the ContextMenu key / Shift+F10 while it is focused) opens a role=menu popup at the
 * pointer, clamped inside the viewport. Esc, outside pointerdown/scroll, or focus leaving
 * the menu closes it and returns focus to the invoker. Never pass items when no actions
 * apply. Editable fields keep their native menu.
 */
export function useContextMenu() {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const invokerRef = useRef<HTMLElement | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const itemsRef = useRef<ContextMenuItem[]>([]);
  // Focus the first item only for keyboard opens; pointer users keep their position.
  const focusFirstRef = useRef(false);

  const close = useCallback((restoreFocus = true): void => {
    const invoker = invokerRef.current;
    invokerRef.current = null;
    itemsRef.current = [];
    setPos(null);
    if (restoreFocus && invoker?.isConnected) invoker.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!pos) return;
    if (focusFirstRef.current) {
      focusFirstRef.current = false;
      menuRef.current?.querySelector<HTMLButtonElement>('[role^="menuitem"]')?.focus();
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      close();
    };
    // A short pane scrolls the composer's list of controls inside the menu itself.
    const onScroll = (event: Event): void => {
      if (event.target !== menuRef.current) close(false);
    };
    const onFocusOut = (): void => {
      window.requestAnimationFrame(() => {
        if (!menuRef.current?.contains(document.activeElement)) close(false);
      });
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('scroll', onScroll, true);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('focusout', onFocusOut);
    };
  }, [pos, close]);

  const openAt = useCallback(
    (invoker: HTMLElement, clientX: number, clientY: number, items: ContextMenuItem[], keyboard: boolean): void => {
      if (items.length === 0) return;
      const margin = 8;
      const width = 240;
      const height = Math.min(window.innerHeight - 2 * margin, 8 + items.length * 34);
      // Focus goes back to what had it inside the target (a button, the message box), not to a container that cannot take focus.
      const focused = document.activeElement;
      invokerRef.current = focused instanceof HTMLElement && focused !== invoker && invoker.contains(focused) ? focused : invoker;
      itemsRef.current = items;
      focusFirstRef.current = keyboard;
      setPos({
        x: Math.max(margin, Math.min(clientX, window.innerWidth - width - margin)),
        y: Math.max(margin, Math.min(clientY, window.innerHeight - height - margin)),
      });
    },
    [],
  );

  function menuProps(items: () => ContextMenuItem[]) {
    return {
      onContextMenu: (event: React.MouseEvent): void => {
        if (event.target instanceof Element && event.target.closest(fieldSelector)) return;
        const resolved = items();
        if (resolved.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        openAt(event.currentTarget as HTMLElement, event.clientX, event.clientY, resolved, false);
      },
      onKeyDown: (event: React.KeyboardEvent): void => {
        if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
        if (event.target instanceof Element && event.target.closest(fieldSelector)) return;
        const resolved = items();
        if (resolved.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
        openAt(event.currentTarget as HTMLElement, rect.left + rect.width / 2, rect.top + rect.height / 2, resolved, true);
      },
    };
  }

  function renderMenu(): ReactNode {
    if (!pos) return null;
    const items = itemsRef.current;
    return (
      <div ref={menuRef} role="menu" data-testid="context-menu" className="context-menu" style={{ left: pos.x, top: pos.y }}>
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
            aria-checked={item.checked}
            data-testid={item.testId ?? `context-menu-item-${item.id}`}
            className={item.checked === undefined ? 'context-menu-item' : 'context-menu-item checkable'}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              const run = item.onSelect;
              run();
              close(false);
            }}
            onKeyDown={(event) => {
              const menu = (event.currentTarget as HTMLElement).closest('[data-testid="context-menu"]');
              const entries = menu ? Array.from(menu.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')) : [];
              const at = entries.indexOf(event.currentTarget as HTMLButtonElement);
              let next = -1;
              if (event.key === 'ArrowDown') next = (at + 1) % entries.length;
              else if (event.key === 'ArrowUp') next = (at + entries.length - 1) % entries.length;
              else if (event.key === 'Home') next = 0;
              else if (event.key === 'End') next = entries.length - 1;
              else if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                close();
                return;
              } else if (event.key === 'Tab') {
                event.preventDefault();
                next = event.shiftKey ? (at + entries.length - 1) % entries.length : (at + 1) % entries.length;
              } else if (event.key === ' ' || event.key === 'Enter') {
                // Native button activation runs onClick; only stop propagation so the
                // bubble-level menu key handler does not reopen the menu.
                event.stopPropagation();
                return;
              } else return;
              event.preventDefault();
              event.stopPropagation();
              entries[next]?.focus();
            }}
          >
            {item.checked !== undefined && <span className="context-menu-check" aria-hidden="true">{item.checked ? '✓' : ''}</span>}
            {item.label}
          </button>
        ))}
      </div>
    );
  }

  return { menuProps, renderMenu, closeMenu: close };
}

/**
 * Documents that a POMP menu claimed this right-click. The document-level guard
 * (installContextMenuGuard) suppresses the browser menu everywhere else; targets
 * that open a POMP menu call markMenuHandled(event) so the guard leaves them alone.
 */
const HANDLED = 'pomp-menu-handled';

export function markMenuHandled(event: Event): void {
  (event as Event & { [HANDLED]?: boolean })[HANDLED] = true;
}

export function isMenuHandled(event: Event): boolean {
  return (event as Event & { [HANDLED]?: boolean })[HANDLED] === true;
}

const fieldSelector = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

function inEditable(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const field = target.closest(fieldSelector);
  if (!field) return false;
  if (field instanceof HTMLSelectElement) return false;
  if (field instanceof HTMLInputElement && (field.type === 'checkbox' || field.type === 'radio')) return false;
  return true;
}

let guardInstalled = false;

/**
 * Keep POMP's menus. A text field gets VS Code's editing menu, selected text only Copy, and the rest of the
 * chat no menu. VS Code reads the attribute after this listener; package.json has the entries.
 */
export function installContextMenuGuard(): void {
  if (guardInstalled) return;
  guardInstalled = true;
  document.addEventListener(
    'contextmenu',
    (event: MouseEvent) => {
      if (isMenuHandled(event)) return;
      const pompTextField = inEditable(event.target);
      if (!pompTextField && !selectedTextIn()) return event.preventDefault();
      document.body.dataset.vscodeContext = JSON.stringify({ pompTextField, preventDefaultContextMenuItems: !pompTextField });
    },
    false,
  );
}

export function installPlainPaste(): void {
  window.addEventListener('keydown', event => {
    if (!event.ctrlKey || !event.shiftKey || event.altKey || event.code !== 'KeyV' || !inEditable(event.target)
      || event.target instanceof Element && event.target.closest('.xterm')) return; // The terminal pastes by itself.
    event.preventDefault();
    if (!event.repeat) send('ui/pastePlain', {});
  }, true);
}
