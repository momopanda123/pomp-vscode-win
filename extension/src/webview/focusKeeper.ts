import * as vscode from 'vscode';
import { HostClient } from '../rpc/hostClient';

/** Focus changes this long after a build or run began or ended are VS Code's own (it shows the terminal, the debug console, the editor). */
const GRACE_MS = 2000;
/** A build that does not lead into a run within this time was all there was to it. */
const BUILD_END_MS = 1500;
/** The focus moves once the window has been active this long, after VS Code's own activation. */
const SETTLE_MS = 300;
/** How long VS Code can still move the focus away again after it was returned. */
const WATCH_MS = 3000;
/** A build or run that begins this soon after its key in the chat was started by that key. */
const LAUNCH_KEY_MS = 10_000;

interface Chat { readonly keyboardFocus: boolean; restoreFocus(): Promise<void> }
export interface PageFocus { focused?: boolean; clicked?: boolean; launch?: boolean }

/**
 * Puts the keyboard focus back into the chat when a build or run that started while the chat had it has ended and VS Code left it
 * elsewhere, as ChatFocusKeeper does in Visual Studio. Never against the user: a click on another pane, a Ctrl chord that leaves the
 * chat, the chat's own focus toggle, and a stop at a breakpoint all cancel it. Clicking back into the chat arms it again.
 */
export class FocusKeeper {
  private readonly debugging = new Set<string>();
  private readonly tasks = new Set<vscode.TaskExecution>();
  private active = false;
  private ran = false;
  private restore = false;
  private moved = false;
  private waiting = false;
  private graceUntil = 0;
  private launchKey = -Infinity;
  private readySince?: number;
  private restoredAt = -Infinity;
  private buildEnd?: NodeJS.Timeout;
  private timer?: NodeJS.Timeout;

  constructor(context: vscode.ExtensionContext, private readonly host: HostClient, private readonly chat: Chat) {
    context.subscriptions.push({ dispose: () => { clearTimeout(this.buildEnd); this.stop(); } },
      vscode.tasks.onDidStartTask(({ execution }) => {
        if (execution.task.isBackground) return;
        if (!this.active) this.begin();
        this.tasks.add(execution);
      }),
      vscode.tasks.onDidEndTask(({ execution }) => {
        if (!this.tasks.delete(execution) || !this.active || this.ran) return;
        this.grace();
        // A run follows its build a moment later.
        clearTimeout(this.buildEnd);
        this.buildEnd = setTimeout(() => { if (this.active && !this.ran && !this.tasks.size) this.end(); }, BUILD_END_MS);
      }),
      vscode.debug.onDidStartDebugSession(session => {
        if (!this.active) this.begin();
        this.debugging.add(session.id);
        this.ran = true;
        this.grace();
      }),
      vscode.debug.onDidTerminateDebugSession(session => {
        if (!this.debugging.delete(session.id) || this.debugging.size || !this.active) return;
        this.grace();
        this.end();
      }),
      // VS Code shows the code where the program stopped, and the user debugs there.
      vscode.debug.onDidChangeActiveStackItem(item => { if (this.active && item && 'frameId' in item) this.moved = true; }),
      vscode.window.onDidChangeTextEditorSelection(({ kind }) => {
        if (kind === vscode.TextEditorSelectionChangeKind.Mouse) this.userLeftChat();
      }),
      vscode.window.onDidChangeWindowState(({ focused }) => { if (focused && this.waiting) this.resume(); }));
  }

  /** The user sent the focus elsewhere themselves: it stays there. */
  userLeftChat() {
    if (this.active || this.waiting) this.moved = true;
  }

  /** What the page reports: gaining or losing the keyboard, and the keys that build or run. */
  async pageFocus({ focused, clicked, launch }: PageFocus) {
    const now = Date.now();
    if (launch) this.launchKey = now;
    if (focused === undefined || !this.active && !this.waiting) return;
    if (focused) {
      if (!clicked) return;
      this.restore = true;
      this.moved = false;
      if (this.waiting) this.resume();
      return;
    }
    const input = await this.host.call<{ clicked: boolean; ctrl: boolean }>('host/focusInput', { processId: process.ppid });
    if (input.clicked || input.ctrl && now >= this.graceUntil) this.userLeftChat();
  }

  private grace() { this.graceUntil = Date.now() + GRACE_MS; }
  private begin() {
    // A return that is still due (a build whose run started late) carries over.
    const carried = this.waiting && this.restore && !this.moved;
    this.stop();
    this.active = true;
    this.ran = this.moved = false;
    this.restore = carried || this.chat.keyboardFocus || Date.now() - this.launchKey < LAUNCH_KEY_MS;
    this.launchKey = -Infinity;
    this.grace();
  }
  private end() {
    this.active = false;
    this.tasks.clear();
    this.debugging.clear();
    if (!this.restore || this.moved) return;
    this.waiting = true;
    this.resume();
  }
  private resume() {
    clearInterval(this.timer);
    this.readySince = undefined;
    this.restoredAt = -Infinity;
    this.timer = setInterval(() => this.tick(), 100);
  }
  private stop() {
    this.waiting = false;
    clearInterval(this.timer);
  }
  private tick() {
    if (this.moved || !this.restore) return this.stop();
    // The started program, or a dialog, is in front. Coming back to VS Code resumes.
    if (!vscode.window.state.focused) return clearInterval(this.timer);
    const now = Date.now();
    this.readySince ??= now;
    if (now - this.readySince < SETTLE_MS) return;
    // Once, and again when VS Code moves it away during its own layout change.
    if (!this.chat.keyboardFocus && now - this.restoredAt >= SETTLE_MS) {
      this.restoredAt = now;
      void this.chat.restoreFocus().catch(error => this.host.output.write('WARNING', `Returning the focus to the chat: ${error}`));
    }
    if (now - this.readySince > WATCH_MS) this.stop();
  }
}
