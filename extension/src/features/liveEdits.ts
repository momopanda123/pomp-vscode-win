import * as vscode from 'vscode';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { eol } from '../adapters/bufferAdapter';
import { contentHash } from '../adapters/contentHash';
import { planLineEdits, type TextLineEdit } from '../adapters/editPlan';
import { HostClient } from '../rpc/hostClient';
import { samePath } from '../workspace/paths';
import { t } from '../language';
import { readSettings } from '../settingsManager';
import { registerCommand, showStatus } from '../status';
import { ChatViewProvider } from '../webview/chatViewProvider';
import { LineButtons, type LineButton } from './lineButtons';
import { createLook } from './liveMarks';
import { centerLine, recorded, showLine, titled } from './liveShared';
import { inSequence, LiveFile, matches, move, moveOffset, record, touches, undoEdits, type LiveChange, type Replacement, type TextEdit } from './liveTracker';
import { openPopup, type NativePopup } from './nativePopup';

/** A changed block of a file on disk. Offsets and texts count a line break as one character; `line` breaks are before it. */
interface Hunk { start: number; line: number; before: string; after: string }
/**
 * An edit POMP is about to make in a document (`edits`), or has made on disk (`hunks`). It becomes a change once the document holds
 * its result: right after an applied edit, or when VS Code has reloaded the file.
 */
interface LiveEdit {
  sessionId: string; taskId: string; title: string; path: string; beforeHash: string; afterHash: string;
  edits?: TextLineEdit[]; hunks?: Hunk[];
}
interface Report {
  owner: Pick<LiveEdit, 'sessionId' | 'taskId' | 'title'>;
  beforeHash: string; afterHash: string;
  edits?: Replacement[]; hunks?: Hunk[];
}
interface FileState {
  path: string;
  file?: LiveFile;
  /** Reports whose result the document does not hold yet, each one made to the text the one before it leads to. */
  pending: Report[];
  /** The text a revert leads to: that edit is not the user's. */
  revert?: { text: string; change: LiveChange };
}

const contextLines = 2;
/** The user typed or used the mouse this recently: a follow waits for a pause. */
const typingPause = 1200;
/** At most this many waits (about 10 s); then the follow is dropped, never forced into the typing. */
const maxFollowWaits = 25;
const followDelay = 400;

const fingerprint = (text: string) => createHash('sha1').update(text).digest('base64');

/** What POMP changed in the open files: tracked while the user edits, drawn in the editors, compared, reverted and followed. */
export class LiveEdits {
  private readonly files = new Map<string, FileState>();
  /** Per conversation, the request whose edits the marks show now: "last editing request only" drops older ones. */
  private readonly markedTask = new Map<string, string>();
  /** The displayed conversation. */
  private session = '';
  private settings = readSettings();
  private look = createLook(this.settings.liveChangeMarkPosition === 'left');
  private readonly decorated = new WeakSet<vscode.TextEditor>();
  private comparison?: { change: LiveChange; popup: NativePopup<object>; closed?: number };
  private following?: { state: FileState; offset: number; line: number; waits: number };
  private followTimer?: NodeJS.Timeout;
  /** Best knowledge: VS Code does not tell which part of the window has the keyboard. */
  private editorFocused = false;
  private chatSettings = Promise.resolve();

  constructor(private readonly context: vscode.ExtensionContext, private readonly host: HostClient, private readonly chat: ChatViewProvider, buttons: LineButtons) {
    context.subscriptions.push(
      new vscode.Disposable(() => {
        this.stopFollow();
        this.comparison?.popup.close();
        this.look.dispose();
      }),
      registerCommand('pomp.toggleLiveFollow', () => this.toggle('liveFollow')),
      registerCommand('pomp.toggleLiveBookmarks', () => this.toggle('liveBookmarks')),
      registerCommand('pomp.toggleLiveChanges', () => this.toggle('liveChangesVisible')),
      registerCommand('pomp.clearLiveChanges', () => this.clear()),
      registerCommand('pomp.compareLiveChange', (at: { uri: vscode.Uri | string; lineNumber: number }) => this.compareAt(at)),
      vscode.window.onDidChangeTextEditorSelection(({ textEditor, kind }) => {
        if (kind === vscode.TextEditorSelectionChangeKind.Keyboard || kind === vscode.TextEditorSelectionChangeKind.Mouse) {
          this.editorFocused = textEditor.document.uri.scheme !== 'output';
        }
      }),
      // Not on a change of the active terminal: a task that starts in the background changes it without taking the keyboard.
      vscode.window.onDidChangeActiveTextEditor(editor => {
        if (!editor || editor.document.uri.scheme === 'output') this.editorFocused = false;
      }),
      vscode.window.onDidChangeWindowState(({ focused }) => { if (!focused) this.editorFocused = false; }),
      chat.onFocusChanged(focused => { if (focused) this.editorFocused = false; }),
      vscode.window.onDidChangeVisibleTextEditors(() => this.render()),
      vscode.window.onDidChangeTextEditorVisibleRanges(({ textEditor }) => {
        if (this.settings.liveChangeSymbols && !this.settings.liveChangeBackground) this.draw(textEditor);
      }),
      vscode.workspace.onDidChangeTextDocument(event => this.track(event)),
      vscode.workspace.onDidOpenTextDocument(document => this.reopen(document)),
      vscode.workspace.onDidSaveTextDocument(document => {
        const state = this.settings.liveChangeRetention === 'untilSaved' && this.stateOf(document);
        if (!state || !state.file) return;
        state.file = undefined;
        this.changed();
      }),
      vscode.workspace.onDidChangeConfiguration(event => {
        if (!event.affectsConfiguration('pomp') && !event.affectsConfiguration('editor.fontSize') && !event.affectsConfiguration('editor.lineHeight')) return;
        this.settings = readSettings();
        if (!this.settings.liveFollow) this.stopFollow();
        if (['pomp.language', 'pomp.liveChangeMarkPosition', 'editor.fontSize', 'editor.lineHeight'].some(key => event.affectsConfiguration(key))) {
          this.look.dispose();
          this.look = createLook(this.settings.liveChangeMarkPosition === 'left');
        }
        this.changed();
      }),
      chat.onMessage(({ type, payload }) => {
        if (type === 'session/info' && typeof payload?.sessionId === 'string') {
          titled.fire({ sessionId: payload.sessionId, title: typeof payload.sessionName === 'string' ? payload.sessionName : '' });
        }
      }));
    buttons.add((editor, line) => this.buttonsOn(editor, line), () => this.look.afterLine);
    host.on('host/liveEdit', async (edit: LiveEdit) => {
      try { await this.receive(edit); }
      catch (error) {
        host.output.appendLine(`Following the edit of '${edit.path}': ${error instanceof Error ? error.stack : error}`);
        showStatus(t('POMP: the edit was applied, but its Live/Bookmark display failed: ', 'POMP: 수정은 적용했지만 Live·책갈피 표시를 갱신하지 못했어요: ') + reason(error));
      }
    });
  }

  select(session: string) {
    this.stopFollow();
    this.session = session && this.key(session);
    this.changed();
  }

  /** Only a user-initiated chat request has a requestId. Do not write initial state or settings echoes back. */
  editorFollow(payload?: Record<string, unknown>) {
    if (!this.host.ready || !payload?.requestId || payload.error) return;
    // The chat can acknowledge a second click before VS Code finishes writing the first one.
    const generation = this.host.generation;
    this.chatSettings = this.chatSettings.then(async () => {
      const config = vscode.workspace.getConfiguration('pomp'), settings = readSettings();
      for (const [key, value] of [['liveFollow', payload.live], ['liveBookmarks', payload.bookmarks]] as const) {
        if (typeof value !== 'boolean' || value === settings[key]) continue;
        if (!this.host.ready || generation !== this.host.generation) return;
        await config.update(key, value, vscode.ConfigurationTarget.Global);
      }
    }).catch(error => {
      this.host.output.appendLine(`POMP Live: ${error}`);
      showStatus(t('POMP: Could not update the Live change display: ', 'POMP: Live 변경 표시를 갱신하지 못했어요: ') + reason(error));
      void this.host.updateSettings().catch(failure => this.host.output.appendLine(String(failure)));
    });
  }

  private async toggle(key: 'liveFollow' | 'liveBookmarks' | 'liveChangesVisible') {
    const enabled = !readSettings()[key];
    await vscode.workspace.getConfiguration('pomp').update(key, enabled, vscode.ConfigurationTarget.Global);
    if (key === 'liveChangesVisible') showStatus(enabled
      ? t('POMP: Live changes are shown.', 'POMP: Live 변경 내용을 표시해요.')
      : t('POMP: Live changes are hidden; the change record is kept.', 'POMP: Live 변경 내용을 숨겼어요. 변경 기록은 그대로예요.'));
    else if (key === 'liveFollow') showStatus(enabled
      ? t('POMP: Live edit following is on.', 'POMP: Live 변경 따라가기를 켰어요.')
      : t('POMP: Live edit following is off.', 'POMP: Live 변경 따라가기를 껐어요.'));
    else showStatus(enabled ? t('POMP: edit bookmarks are on.', 'POMP: 변경 북마크를 켰어요.')
      : t('POMP: edit bookmarks are off.', 'POMP: 변경 북마크를 껐어요.'));
  }

  private clear() {
    let count = 0;
    for (const { file } of this.files.values()) count += file?.marks.get(this.session)?.length ?? 0;
    this.forget(this.session);
    this.markedTask.delete(this.session);
    this.changed();
    showStatus(t('POMP: cleared {0} Live change mark(s); the code is unchanged.', 'POMP: 변경 내용 표시 {0}개를 지웠어요. 코드는 그대로예요.', count));
  }

  // ---- Tracking

  private key(sessionId: string) { return this.host.workspace.root.toLowerCase() + '\n' + sessionId; }
  private get recording() { return this.settings.liveFollow || this.settings.liveBookmarks; }
  private stateOf(document: vscode.TextDocument) {
    return document.uri.scheme === 'file' ? this.files.get(document.uri.fsPath.toLowerCase()) : undefined;
  }
  private changesIn(document: vscode.TextDocument) { return this.stateOf(document)?.file?.marks.get(this.session) ?? []; }
  private forget(session: string) {
    for (const state of this.files.values()) if (state.file && !state.file.drop(session)) state.file = undefined;
  }

  /** For an edit of an open document everything up to `pending` happens before VS Code gets the edit itself. */
  private async receive({ path, edits, hunks, beforeHash, afterHash, sessionId, taskId, title }: LiveEdit) {
    if (!this.recording) return;
    const document = vscode.workspace.textDocuments.find(doc => doc.uri.scheme === 'file' && samePath(doc.uri.fsPath, path));
    const report: Report = { owner: { sessionId, taskId, title }, beforeHash, afterHash, hunks };
    if (edits) {
      const text = document?.getText();
      if (!document || text === undefined || contentHash(text) !== beforeHash) return;
      let plan;
      try { plan = planLineEdits(text, edits, eol(document)); }
      catch { return; } // The edit itself is refused, too.
      report.afterHash = contentHash(plan.proposedText);
      report.edits = plan.replacements.map(({ start, end, text: after }) => ({ start, before: text.slice(start, end), after }));
    } else if (document?.isDirty) return; // Unsaved text can be the same by chance; it is not the agent's.
    const key = path.toLowerCase();
    let state = this.files.get(key);
    if (!state) this.files.set(key, state = { path, pending: [] });
    if (state.pending.length && state.pending[state.pending.length - 1].afterHash !== beforeHash) state.pending = [];
    state.pending.push(report);
    if (document) {
      if (this.settle(state, document)) this.changed();
    } else await vscode.workspace.openTextDocument(vscode.Uri.file(path)); // reopen() records it.
  }

  private track({ document, contentChanges, reason }: vscode.TextDocumentChangeEvent) {
    const state = this.stateOf(document);
    if (!state || !contentChanges.length) return;
    const edits = contentChanges.map(({ rangeOffset, rangeLength, text }): TextEdit => ({ start: rangeOffset, length: rangeLength, text }));
    if (this.following?.state === state) this.following.offset = moveOffset(this.following.offset, edits);
    const { file, revert } = state;
    if (file) {
      const text = document.getText(), print = fingerprint(text);
      if (reason === undefined || !file.restore(print, reason === vscode.TextDocumentChangeReason.Undo)) {
        const reverted = revert?.text === text ? revert.change : undefined;
        const moved = reverted ? [{ start: reverted.start, length: reverted.length, text: reverted.before }] : edits;
        const marks = new Map([...file.marks].map(([session, changes]) =>
          [session, move(reverted ? changes.filter(change => change !== reverted) : changes, moved, text)] as const));
        file.save(print, marks, this.settings.liveHistoryLimit);
      }
    }
    // Any other text means that the edit was refused, or that a file on disk stays unread because of unsaved changes.
    if (!this.settle(state, document) && document.isDirty) state.pending = [];
    this.changed();
  }

  /** A file that was closed has its marks again when its text is the same. */
  private reopen(document: vscode.TextDocument) {
    const state = this.stateOf(document);
    if (!state) return;
    this.settle(state, document);
    if (state.file && state.file.print !== fingerprint(document.getText())) {
      this.host.output.appendLine('POMP Live cleared stale ranges after the reopened document changed: ' + state.path);
      state.file = undefined;
    }
    this.changed();
  }

  /** Turns the reported edits whose result the document holds into changes. */
  private settle(state: FileState, document: vscode.TextDocument) {
    if (!state.pending.length) return false;
    const text = document.getText();
    const last = state.pending.map(report => report.afterHash).lastIndexOf(contentHash(text));
    if (last < 0 || !this.recording || state.pending[last].hunks && document.isDirty) return false;
    const reports = state.pending.splice(0, last + 1);
    const steps = reports.map(({ edits, hunks }) => edits ?? inDocument(hunks!, eol(document)));
    const texts = [text];
    for (const edits of steps.slice().reverse()) texts.unshift(undoEdits(texts[0], edits));

    const known = state.file?.marksOf(fingerprint(texts[0]));
    const marks = new Map(known);
    reports.forEach(({ owner: { sessionId, taskId } }, step) => {
      const session = this.key(sessionId);
      if (this.settings.liveChangeRetention === 'lastRequest' && taskId) {
        // A new request's first edit drops the earlier request's marks in every file.
        if ((this.markedTask.get(session) ?? taskId) !== taskId) {
          this.forget(session);
          marks.delete(session);
        }
        this.markedTask.set(session, taskId);
      }
      const [before, after] = [texts[step], texts[step + 1]];
      const own = record(marks.get(session) ?? [], before, after, steps[step]);
      for (const [other, changes] of marks) if (other !== session) marks.set(other, move(changes, inSequence(steps[step]), after));
      marks.set(session, own);
    });
    const file = state.file ??= new LiveFile(fingerprint(texts[0]));
    // The document never held the text before: earlier marks give way where the edits overlap them.
    if (!known && file.print === fingerprint(text)) for (const [session, changes] of file.marks) {
      const own = marks.get(session) ?? [];
      const kept = changes.filter(change => !own.some(other =>
        touches([change.start, change.start + change.length], [other.start, other.start + other.length])));
      marks.set(session, [...own, ...kept].sort((a, b) => a.start - b.start));
    }
    file.save(fingerprint(text), marks, this.settings.liveHistoryLimit);

    reports.forEach(({ owner }, step) => {
      let offset = steps[step][0].start;
      for (const later of steps.slice(step + 1)) offset = moveOffset(offset, inSequence(later));
      const { line } = document.positionAt(offset);
      if (this.settings.liveBookmarks) {
        if (owner.taskId) recorded.fire({ ...owner, path: state.path, line: line + 1 });
        else this.host.output.appendLine('Live bookmark provenance unavailable: no authoritative active task.');
      }
      // The editor follows the conversation it displays: a background tab's edit is recorded and bookmarked, not navigated to.
      if (this.settings.liveFollow && this.key(owner.sessionId) === this.session) {
        this.following = { state, offset, line, waits: 0 };
        this.followLater();
      }
    });
    return true;
  }

  // ---- Drawing

  private changed() {
    this.comparison?.popup.close();
    this.render();
  }

  private render() {
    for (const editor of vscode.window.visibleTextEditors) this.draw(editor);
  }

  /** Hidden changes keep being tracked; only the drawing stops. */
  private shown(document: vscode.TextDocument) {
    return this.settings.liveFollow && this.settings.liveChangesVisible ? this.changesIn(document) : [];
  }

  private draw(editor: vscode.TextEditor) {
    const { document } = editor;
    const changes = this.shown(document);
    if (!this.decorated.delete(editor) && !changes.length) return;
    if (changes.length) this.decorated.add(editor);
    const { look, settings: { liveChangeBackground: background, liveChangeSymbols: symbols } } = this;
    const drawn = new Map(look.types.map(type => [type, [] as vscode.DecorationOptions[]]));
    const add = (type: vscode.TextEditorDecorationType, range: vscode.Range, hoverMessage?: vscode.MarkdownString) =>
      drawn.get(type)!.push({ range, hoverMessage });
    for (const change of changes) {
      const [first, last] = lines(document, change), kept = !change.conflict && !!change.after;
      const kind = change.before ? 'modified' : 'added', whole = new vscode.Range(first, 0, last, 0);
      add(look.ruler[change.after ? kind : 'deleted'], whole);
      if (kept && background) add(look.band[kind], whole);
      if (!symbols) continue;
      const { range } = document.lineAt(first);
      add(change.conflict ? look.conflict : change.after ? look.added : look.deleted, look.left ? range : new vscode.Range(range.end, range.end),
        this.tooltip(document, change, first));
      // The first line's mark already says "+". Only the visible part: a change can be most of a large file.
      if (kept && !background) for (const visible of editor.visibleRanges) {
        const end = Math.min(visible.end.line, last);
        for (let line = Math.max(first + 1, visible.start.line); line <= end; line++) {
          const { range } = document.lineAt(line);
          add(look.next, new vscode.Range(range.end, range.end));
        }
      }
    }
    for (const [type, options] of drawn) editor.setDecorations(type, options);
  }

  private tooltip(document: vscode.TextDocument, change: LiveChange, line: number) {
    const text = t('POMP change: click to compare and revert', 'POMP 변경: 눌러서 이전·이후 비교와 원복') +
      (change.conflict ? t(' (edited independently; cannot revert)', ' (직접 고쳐서 원복할 수 없음)') : '');
    // VS Code reports no click beside the line numbers, nor one after a line where the caret already is: the hover has a link.
    const link = encodeURIComponent(JSON.stringify([{ uri: document.uri.toString(), lineNumber: line + 1 }]));
    const message = new vscode.MarkdownString(`[${text}](command:pomp.compareLiveChange?${link})`);
    message.isTrusted = { enabledCommands: ['pomp.compareLiveChange'] };
    return message;
  }

  /** What draw() puts after the end of a line. */
  private buttonsOn({ document }: vscode.TextEditor, line: number) {
    const { look, settings: { liveChangeBackground: background, liveChangeSymbols: symbols } } = this;
    const buttons: LineButton[] = [];
    if (symbols && !look.left) for (const change of this.shown(document)) {
      const [first, last] = lines(document, change);
      if (line === first) {
        const type = change.conflict ? look.conflict : change.after ? look.added : look.deleted;
        buttons.push({ type, ...look.button, width: change.conflict ? look.conflictWidth : look.button.width, run: () => this.compare(document, change) });
      } else if (!background && !change.conflict && change.after && line > first && line <= last) buttons.push({ type: look.next, ...look.symbol });
    }
    return buttons;
  }

  // ---- Comparison and revert

  private async compareAt({ uri, lineNumber }: { uri: vscode.Uri | string; lineNumber: number }) {
    const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(uri.toString()));
    const covering = this.shown(document).filter(change => {
      const [first, last] = lines(document, change);
      return first < lineNumber && lineNumber <= last + 1;
    });
    if (covering.length) return this.compare(document, covering.find(change => lines(document, change)[0] === lineNumber - 1) ?? covering[0]);
    showStatus(t('POMP: No edits to compare', 'POMP: 비교할 변경 없음'));
  }

  private async compare(document: vscode.TextDocument, change: LiveChange) {
    const previous = this.comparison;
    previous?.popup.close();
    // The click that closed this comparison (it was outside of it) does not open it again.
    if (previous?.change === change && (previous.closed === undefined || Date.now() - previous.closed < 400)) return;
    const request = this.comparisonRequest(document, change);
    const popup = openPopup<{ action: 'revert' }>(this.context.asAbsolutePath('bundled/prompt/Pomp.VSCode.Prompt.exe'), 'compare',
      this.chat.themeColors().then(colors => ({ ...request, colors })));
    const comparison = this.comparison = { change, popup, closed: undefined as number | undefined };
    try {
      if (!await popup.answer) return;
    } finally { comparison.closed = Date.now(); }
    await this.revert(document, change);
  }

  private comparisonRequest(document: vscode.TextDocument, change: LiveChange) {
    const kind = !change.before ? t('addition', '추가') : !change.after ? t('deletion', '삭제') : t('replacement', '변경');
    let above = '', below = '';
    // A conflicted change has no trustworthy surroundings: none shown.
    if (!change.conflict) {
      const start = document.positionAt(change.start), end = document.positionAt(change.start + change.length);
      above = document.getText(new vscode.Range(Math.max(0, start.line - contextLines), 0, start.line, start.character));
      const last = Math.min(document.lineCount - 1, end.line + (end.character === 0 && change.length > 0 ? contextLines - 1 : contextLines));
      if (last >= end.line) below = document.getText(new vscode.Range(end, document.lineAt(last).range.end));
    }
    const editor = vscode.workspace.getConfiguration('editor', document);
    return {
      title: `POMP ${kind}` + (change.conflict
        ? t(' · conflict: recorded text, not the current buffer', ' · 충돌: 기록된 내용이라 지금 편집기 내용과 달라요')
        : t(' · compared with before this conversation first changed it', ' · 이 대화에서 처음 고치기 전과 비교')),
      horizontal: this.settings.liveCompareLayout === 'horizontal', above, below,
      before: { title: t('Before', '이전 (변경 전)'), text: change.before, empty: t('(nothing here — added)', '(없던 내용 — 새로 추가됨)'),
        name: t('Text before the POMP change, read only', 'POMP 변경 전 내용, 읽기 전용') },
      after: { title: t('After', '이후 (변경 후)'), text: change.after, empty: t('(deleted)', '(삭제됨)'),
        name: t('Text after the POMP change, read only', 'POMP 변경 후 내용, 읽기 전용') },
      omitted: t('… {0} more lines (only the first part is shown here)', '… {0}줄 더 있음 (여기에는 앞부분만 보여요)'),
      revert: { label: t('Revert', '원복'), name: t('Revert POMP {0}', 'POMP {0} 원복', kind), enabled: !change.conflict,
        tip: change.conflict ? t('This range was edited independently and cannot be reverted.', '이 구간을 직접 고쳐서 원복할 수 없어요.')
          : t('Revert only this range to before this conversation first changed it. Not saved; Undo restores it.',
            '이 구간만 이 대화에서 처음 고치기 전으로 되돌려요. 저장하지 않고, 실행 취소로 되살릴 수 있어요.') },
      fontFamily: editor.get<string>('fontFamily', ''), fontSize: editor.get<number>('fontSize', 14), lineHeight: this.look.lineHeight,
    };
  }

  private async revert(document: vscode.TextDocument, change: LiveChange) {
    const state = this.stateOf(document), text = document.getText();
    if (!state || document.isClosed || !this.changesIn(document).includes(change) || !matches(change, text)) {
      return showStatus(t('Cannot revert the POMP change: the recorded range or its surroundings changed.', 'POMP 변경을 원복할 수 없어요: 기록된 구간이나 주변 내용이 바뀌었어요.'));
    }
    const end = change.start + change.length;
    const edit = new vscode.WorkspaceEdit();
    edit.replace(document.uri, new vscode.Range(document.positionAt(change.start), document.positionAt(end)), change.before);
    state.revert = { text: text.slice(0, change.start) + change.before + text.slice(end), change };
    try {
      // VS Code refuses it when the document has changed since.
      if (!await vscode.workspace.applyEdit(edit)) throw new Error(t('VS Code rejected the edit.', 'VS Code에서 편집을 거부했어요.'));
      showStatus(t('POMP change reverted to before this conversation first changed it. Not saved; Undo restores it.',
        'POMP 변경을 이 대화에서 처음 고치기 전으로 되돌렸어요. 저장하지 않았고, 실행 취소로 되살릴 수 있어요.'));
    } catch (error) {
      this.host.output.appendLine(`Reverting a POMP change: ${error}`);
      showStatus(t('Could not revert the POMP change: ', 'POMP 변경을 원복하지 못했어요: ') + reason(error));
    } finally { state.revert = undefined; }
  }

  // ---- Following

  private stopFollow() {
    clearTimeout(this.followTimer);
    this.following = undefined;
  }
  private followLater() {
    clearTimeout(this.followTimer);
    this.followTimer = setTimeout(() => void this.follow().catch(error => {
      this.stopFollow();
      this.host.output.appendLine(`Following a POMP edit: ${error}`);
      showStatus(t('POMP Live could not show the edited file: ', 'POMP Live: 고친 파일을 열지 못했어요: ') + reason(error));
    }), followDelay);
  }
  /** The user types or reads in an editor: Live does not navigate then. */
  private get editorActive() { return this.editorFocused && vscode.window.state.focused && !this.chat.keyboardFocus; }

  private async follow() {
    const target = this.following;
    if (!target || this.editorActive) return this.stopFollow();
    const { path } = target.state, file = basename(path);
    const open = vscode.workspace.textDocuments.find(doc => this.stateOf(doc) === target.state);
    if (open) target.line = open.positionAt(target.offset).line;
    const { line } = target;
    // The keyboard is in the chat (a message being typed): Live opens, selects and brings forward nothing. An edit in a document
    // already on screen is still scrolled into view, which moves no focus.
    if (this.chat.keyboardFocus) {
      this.stopFollow();
      const editor = vscode.window.visibleTextEditors.find(({ document }) => document === open);
      if (editor) {
        centerLine(editor, line, true);
        showStatus(t('POMP Live scrolled to line {1} of {0}, which POMP edited. The chat keeps the keyboard.',
          'POMP Live: POMP가 고친 {0} {1}번째 줄로 스크롤했어요. 채팅 입력은 그대로예요.', file, line + 1));
      } else showStatus(t('POMP Live did not move to line {1} of {0}, which POMP edited: the chat has the keyboard.',
        'POMP Live: 채팅에 입력 중이라 POMP가 고친 {0} {1}번째 줄로 이동하지 않았어요.', file, line + 1));
      return;
    }
    // Typing somewhere else (the terminal, another pane): wait for a pause, and give up rather than switch tabs in the middle of it.
    const { milliseconds } = await this.host.command<{ milliseconds?: number }>('sinceLastInput');
    if (this.following !== target) return;
    if (milliseconds !== undefined && milliseconds < typingPause) {
      if (++target.waits <= maxFollowWaits) return this.followLater();
      this.stopFollow();
      showStatus(t('POMP Live did not move to line {1} of {0}, which POMP edited: you were typing.',
        'POMP Live: 입력 중이라 POMP가 고친 {0} {1}번째 줄로 이동하지 않았어요.', file, line + 1));
      return;
    }
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(path));
    if (this.following !== target) return;
    this.stopFollow();
    if (this.editorActive) return;
    await showLine(document, Math.min(line, document.lineCount - 1), true);
    showStatus(t('POMP Live opened {0} because POMP edited line {1}.', 'POMP Live: {0} {1}번째 줄을 POMP가 고쳐서 열었어요.', file, line + 1));
  }
}

function reason(error: unknown) { return error instanceof Error ? error.message : String(error); }

/** The first and last line of a change. */
function lines(document: vscode.TextDocument, { start, length }: LiveChange) {
  return [document.positionAt(start).line, document.positionAt(Math.max(start, start + length - 1)).line] as const;
}

/** Hunks in the offsets and line breaks of a document. */
function inDocument(hunks: readonly Hunk[], lineEnding: string): Replacement[] {
  if (lineEnding === '\n') return hunks.slice();
  return hunks.map(({ start, line, before, after }) =>
    ({ start: start + line, before: before.replaceAll('\n', lineEnding), after: after.replaceAll('\n', lineEnding) }));
}
