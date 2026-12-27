import * as vscode from 'vscode';
import { BufferAdapter } from '../adapters/bufferAdapter';
import { documentSymbols, type SymbolOutline } from '../adapters/symbolAdapter';
import { HostClient } from '../rpc/hostClient';
import { readSettings } from '../settingsManager';
import { registerCommand, showFailure, showStatus } from '../status';
import { t } from '../language';
import { captionTargets, captionWidth, moveTargets, supplement, targetAt, type CaptionTarget, type Declaration } from './captionTargets';
import { documentFits, inlineParams, withInlineRequest } from './inlineSource';
import { createTypeAfter, LineButtons } from './lineButtons';

const maxDocument = 500_000, maxTargets = 1000, maxSummaries = 50, maxExcerpt = 6000;
/** Files up to this many lines get every caption at once, longer ones those within a screen of the visible lines. */
const wholeFileLines = 3000;
const buttonMargin = 16, summaryMargin = 4;
const command = 'pomp.openCaptionDetail';
/** Languages with a native CodeLens in place of the button, as in Visual Studio. */
const lensLanguages = ['csharp', 'vb'];
const script = /^(?:java|type)script(?:react)?$/;
/** The symbols of data, style and markup files are not declarations. */
const noDeclarations = /^(?:json[cl5]?|jsonl|ya?ml|dockercompose|github-actions-workflow|toml|ini|properties|css|scss|sass|less|html|xml|xsl|markdown|latex|log)$/;
const types = new Set([vscode.SymbolKind.Class, vscode.SymbolKind.Struct, vscode.SymbolKind.Interface, vscode.SymbolKind.Enum, vscode.SymbolKind.Module]);
const members = new Set([vscode.SymbolKind.Method, vscode.SymbolKind.Function, vscode.SymbolKind.Constructor, vscode.SymbolKind.Property]);

interface Captions {
  targets: CaptionTarget[];
  /** The document version the targets were read from, when the language service answered for it. */
  version?: number;
  /** No declaration scanner reads this file. */
  unscanned?: boolean;
  /** The caption tooltip of the last request: running or failed. */
  status: string;
  request?: vscode.CancellationTokenSource;
  query?: vscode.CancellationTokenSource;
  timer?: NodeJS.Timeout;
}
interface Drawn { first: number; last: number }

function declarations({ doc, items }: SymbolOutline) {
  const found: Declaration[] = [];
  for (const { kind, name, range, nameRange } of items) {
    const isType = types.has(kind);
    // TypeScript reports fields and object keys as properties and callbacks as functions; the scanner finds its accessors.
    if (!isType && !members.has(kind) || script.test(doc.languageId) && (kind === vscode.SymbolKind.Property || name.endsWith(' callback'))) continue;
    const { line } = nameRange.start;
    found.push({ name: doc.lineAt(line).text.trim().slice(0, 120), isType, start: doc.offsetAt(range.start), end: doc.offsetAt(range.end), line });
  }
  return found;
}

class CodeCaptions {
  private settings = readSettings();
  private readonly captions = new Map<vscode.TextDocument, Captions>();
  private readonly drawn = new WeakMap<vscode.TextEditor, Drawn>();
  private readonly lensesChanged = new vscode.EventEmitter<void>();
  private types;

  constructor(context: vscode.ExtensionContext, private readonly host: HostClient, private readonly buffers: BufferAdapter,
    private readonly getSession: () => string, private readonly buttons: LineButtons) {
    this.types = this.createTypes();
    buttons.add((editor, line) => this.boxes(editor, line));
    context.subscriptions.push(this.lensesChanged,
      new vscode.Disposable(() => {
        for (const doc of [...this.captions.keys()]) this.forget(doc);
        this.disposeTypes();
      }),
      registerCommand(command, (uri?: string, line?: number) => this.open(uri, line)),
      vscode.languages.registerCodeLensProvider(lensLanguages.map(language => ({ language, scheme: 'file' })), {
        onDidChangeCodeLenses: this.lensesChanged.event,
        provideCodeLenses: doc => this.lens(doc) ? this.captions.get(doc)?.targets.slice(0, maxTargets).map(({ line }) =>
          new vscode.CodeLens(new vscode.Range(line, 0, line, 0), { title: 'POMP AI', tooltip: t('POMP AI summary', 'POMP AI 요약'),
            command, arguments: [doc.uri.toString(), line] })) : []
      }),
      host.onStateChanged(() => this.refresh()), host.workspace.onChange(() => this.refresh()),
      vscode.workspace.onDidChangeConfiguration(e => {
        // Live creates its marks again after a change of its settings; the captions have to stay to the right of them.
        if (!e.affectsConfiguration('pomp')) return;
        this.settings = readSettings();
        this.disposeTypes();
        this.types = this.createTypes();
        this.refresh();
      }),
      vscode.workspace.onDidOpenTextDocument(doc => this.schedule(doc)),
      vscode.workspace.onDidCloseTextDocument(doc => this.forget(doc)),
      vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
        const captions = this.captions.get(document);
        if (!captions || !contentChanges.length) return;
        if (!captions.request) captions.status = '';
        const { targets, moved } = moveTargets(captions.targets, contentChanges, document);
        captions.targets = targets;
        // The editor moves the captions along with text typed in a line, but a new line would take them with it.
        if (moved || contentChanges.some(({ range, text }) => !range.isSingleLine || /[\r\n]/.test(text))) this.draw(document);
        this.schedule(document);
      }),
      vscode.window.onDidChangeVisibleTextEditors(() => this.refresh()),
      vscode.window.onDidChangeActiveTextEditor(editor => { if (editor) this.schedule(editor.document); }),
      vscode.window.onDidChangeTextEditorVisibleRanges(({ textEditor, visibleRanges }) => {
        const drawn = this.drawn.get(textEditor);
        if (drawn && textEditor.document.lineCount > wholeFileLines &&
            (visibleRanges[0].start.line < drawn.first || visibleRanges[visibleRanges.length - 1].end.line > drawn.last)) this.drawEditor(textEditor);
      }));
    this.refresh();
  }

  private createTypes() {
    const label = t('AI summary', 'AI 설명');
    const width = captionWidth(label) + 10;
    const color = new vscode.ThemeColor('pomp.captionForeground');
    // The attachment options have no font size; the rest of the look goes the same way.
    const button = (opacity: number) => createTypeAfter(this.buttons.drawnTypes, {
      rangeBehavior: vscode.DecorationRangeBehavior.OpenOpen,
      after: { contentText: label, color, width: `${width}px`, margin: `0 0 0 ${buttonMargin}px`, border: '1px solid',
        borderColor: new vscode.ThemeColor('pomp.captionBorder'), backgroundColor: new vscode.ThemeColor('pomp.captionBackground'),
        textDecoration: `none; font-size: 10px; line-height: 13px; text-align: center; vertical-align: middle; border-radius: 2px; overflow: hidden; cursor: pointer; opacity: ${opacity}` }
    });
    const ready = button(.95), busy = button(.43);
    // Out of the line's layout: a long sentence ends at the edge of the editor and adds nothing to scroll to.
    const summary = createTypeAfter([...this.buttons.drawnTypes, ready, busy], {
      rangeBehavior: vscode.DecorationRangeBehavior.OpenOpen,
      after: { color, fontStyle: 'italic', margin: `0 0 0 ${summaryMargin}px`, textDecoration: 'none; font-size: 10px; opacity: .65; position: absolute; white-space: pre' }
    });
    return { ready, busy, summary, width };
  }
  private disposeTypes() {
    this.types.ready.dispose();
    this.types.busy.dispose();
    this.types.summary.dispose();
  }

  private lens({ languageId }: vscode.TextDocument) {
    return this.settings.codeLensCaptions && this.settings.nativeCodeLensCaptions && lensLanguages.includes(languageId);
  }
  private enabled(doc: vscode.TextDocument) {
    return this.settings.codeLensCaptions && !doc.isClosed && this.host.workspace.owns(doc.uri) &&
      !noDeclarations.test(doc.languageId) && documentFits(doc, maxDocument);
  }
  private forget(doc: vscode.TextDocument) {
    const captions = this.captions.get(doc);
    if (!captions) return;
    this.captions.delete(doc);
    clearTimeout(captions.timer);
    captions.query?.cancel();
    captions.request?.cancel();
  }

  private refresh() {
    for (const doc of [...this.captions.keys()]) if (!this.enabled(doc)) this.forget(doc);
    for (const editor of vscode.window.visibleTextEditors) {
      this.drawEditor(editor);
      this.schedule(editor.document);
    }
    this.lensesChanged.fire();
  }
  private schedule(doc: vscode.TextDocument) {
    if (!vscode.window.visibleTextEditors.some(editor => editor.document === doc)) return;
    if (!this.enabled(doc)) {
      if (!this.captions.has(doc)) return;
      this.forget(doc);
      return this.draw(doc);
    }
    let captions = this.captions.get(doc);
    if (!captions) this.captions.set(doc, captions = { targets: [], status: '' });
    if (captions.version === doc.version) return;
    clearTimeout(captions.timer);
    captions.timer = setTimeout(() => void this.find(doc, captions).catch(error => this.host.output.appendLine(String(error))), 350);
  }

  /** Reads the declarations from the language service, and from the host's scanner what that leaves out or cannot tell. */
  private async find(doc: vscode.TextDocument, captions: Captions) {
    captions.query?.cancel();
    const { token } = captions.query = new vscode.CancellationTokenSource();
    const { version } = doc;
    const { status, outline } = await documentSymbols(doc, { token });
    const obsolete = () => token.isCancellationRequested || doc.version !== version || this.captions.get(doc) !== captions;
    if (obsolete()) return;
    let found = status === 'ok' ? declarations(outline) : [];
    if (this.host.ready && !captions.unscanned && (status !== 'ok' || !lensLanguages.includes(doc.languageId))) {
      try {
        const { declarations: scanned } = await this.host.call<{ declarations?: { name: string; isType: boolean; start: number; length: number }[] }>(
          'host/declarations', { filePath: doc.uri.fsPath, languageId: doc.languageId, text: doc.getText() }, token);
        if (obsolete()) return;
        captions.unscanned = !scanned;
        if (scanned) found = supplement(found, scanned.map(({ name, isType, start, length }) =>
          ({ name, isType, start, end: start + length, line: doc.positionAt(start).line })));
      } catch (error) {
        if (obsolete()) return;
        this.host.output.appendLine(`Code captions: ${error}`);
      }
    }
    captions.targets = captionTargets(found, captions.targets, doc);
    captions.version = status === 'ok' ? version : undefined;
    this.draw(doc);
    if (this.lens(doc)) this.lensesChanged.fire();
  }

  private draw(doc: vscode.TextDocument) {
    for (const editor of vscode.window.visibleTextEditors) if (editor.document === doc) this.drawEditor(editor);
  }
  private drawEditor(editor: vscode.TextEditor) {
    const { document: doc } = editor;
    const captions = this.captions.get(doc);
    if (!captions && !this.drawn.delete(editor)) return;
    const buttons: vscode.DecorationOptions[] = [], summaries: vscode.DecorationOptions[] = [];
    if (captions) {
      const lens = this.lens(doc);
      let first = 0, last = doc.lineCount - 1;
      if (last >= wholeFileLines) {
        const top = editor.visibleRanges[0]?.start.line ?? 0, bottom = editor.visibleRanges.at(-1)?.end.line ?? 0;
        first = top - (bottom - top + 1);
        last = bottom + (bottom - top + 1);
      }
      this.drawn.set(editor, { first, last });
      for (const target of captions.targets.filter(({ line }) => line >= first && line <= last).slice(0, maxTargets)) {
        const { end } = doc.lineAt(target.line).range, range = new vscode.Range(end, end);
        if (!lens) buttons.push({ range, hoverMessage: this.hover(doc, captions, target) });
        if (target.summary) summaries.push({ range, hoverMessage: lens ? this.hover(doc, captions, target) : undefined,
          renderOptions: { after: { contentText: target.summary.text.replace(/\r\n?|\n/g, ' ') } } });
      }
    }
    editor.setDecorations(this.types.ready, captions?.request ? [] : buttons);
    editor.setDecorations(this.types.busy, captions?.request ? buttons : []);
    editor.setDecorations(this.types.summary, summaries);
  }
  private hover(doc: vscode.TextDocument, { status, request }: Captions, { name, line, summary }: CaptionTarget) {
    const hover = new vscode.MarkdownString();
    hover.isTrusted = { enabledCommands: [command] };
    if (summary) hover.appendText(summary.text).appendMarkdown('\n\n---\n\n');
    hover.appendText(status || name);
    if (!request) hover.appendMarkdown(`\n\n[${t('AI summary', 'AI 설명')}](command:${command}?${encodeURIComponent(JSON.stringify([doc.uri.toString(), line]))})`);
    return hover;
  }

  private boxes(editor: vscode.TextEditor, line: number) {
    const { document: doc } = editor;
    const captions = this.captions.get(doc), drawn = this.drawn.get(editor);
    if (!captions || !drawn || line < drawn.first || line > drawn.last) return [];
    const target = captions.targets.find(target => target.line === line);
    if (!target) return [];
    const { summary } = target;
    return [
      ...this.lens(doc) ? [] : [{ type: captions.request ? this.types.busy : this.types.ready, margin: buttonMargin, width: this.types.width,
        run: captions.request ? undefined : () => this.describe(doc, captions, target) }],
      ...summary ? [{ type: this.types.summary, margin: summaryMargin, width: captionWidth(summary.text), run: async () => {
        // The full sentence is in the hover; a hover opens only at the caret.
        const { end } = doc.lineAt(target.line).range;
        editor.selection = new vscode.Selection(end, end);
        await vscode.commands.executeCommand('editor.action.showHover', { focus: 'noAutoFocus' });
      } }] : []
    ];
  }

  /** The link in the hover, the CodeLens, or, without arguments, the declaration around the caret. */
  private open(uri?: string, line?: number) {
    const editor = vscode.window.visibleTextEditors.find(({ document }) => document.uri.toString() === uri) ?? vscode.window.activeTextEditor;
    const captions = editor && this.captions.get(editor.document);
    if (!captions) throw new Error(t('Native CodeLens captions are off or POMP is not open.', '네이티브 CodeLens 캡션이 꺼져 있거나 POMP가 열려 있지 않아요'));
    const target = line === undefined ? targetAt(captions.targets, editor.document.offsetAt(editor.selection.active)) :
      captions.targets.find(target => target.line === line);
    if (!target) throw new Error(t('The declaration changed or left the workspace.', '선언이 바뀌었거나 작업 영역 밖이에요'));
    return this.describe(editor.document, captions, target);
  }

  private async describe(doc: vscode.TextDocument, captions: Captions, target: CaptionTarget) {
    if (captions.request) return;
    const request = captions.request = new vscode.CancellationTokenSource();
    const lens = this.lens(doc), line = doc.lineAt(target.line).text;
    captions.status = t('Requesting summary', '요약 요청 중');
    if (lens) showStatus(captions.status);
    this.draw(doc);
    let failure: unknown, text: string | undefined;
    try {
      await this.host.ensureReady();
      const sessionId = this.getSession();
      if (!sessionId) throw new Error(t('POMP is not connected or its extensions are off.', 'POMP에 연결되어 있지 않거나 확장이 꺼져 있어요.'));
      const snapshot = this.buffers.captureInline(doc);
      // Text typed meanwhile only moves the declaration. The host compares the document when it sends the excerpt.
      const current = () => this.captions.get(doc) === captions && this.getSession() === sessionId && this.buffers.matchesInlineSession(snapshot);
      const exactText = doc.getText(new vscode.Range(doc.positionAt(target.start), doc.positionAt(Math.min(target.end, target.start + maxExcerpt))))
        .replace(/[\ud800-\udbff]$/, '');
      const reply = await withInlineRequest(this.host, this.buffers, current, request.token, token =>
        this.host.call<{ summary?: string; error?: string }>('host/inlineCaption', { ...inlineParams(doc, snapshot, sessionId), exactText, position: target.start }, token));
      if (reply.error) throw new Error(reply.error);
      text = reply.summary?.trim();
    } catch (error) { failure = error; }
    captions.request = undefined;
    request.dispose();
    const cancelled = failure instanceof vscode.CancellationError;
    if (lens && cancelled) showStatus(t('Summary request cancelled or timed out.', '요약 요청이 취소되었거나 시간이 초과됐어요'));
    else if (failure) showFailure(failure);
    else if (lens) showStatus(text ? t('AI summary: ', 'AI 요약: ') + text : t('No summary returned.', '요약을 받지 못했어요'));
    if (this.captions.get(doc) !== captions) return;
    captions.status = !failure || cancelled ? '' : failure instanceof Error ? failure.message : String(failure);
    if (text && captions.targets.includes(target) && doc.lineAt(target.line).text === line) {
      if (captions.targets.filter(({ summary }) => summary).length >= maxSummaries) for (const other of captions.targets) other.summary = undefined;
      target.summary = { text, line };
    }
    this.draw(doc);
  }
}

export function registerCaptions(context: vscode.ExtensionContext, host: HostClient, buffers: BufferAdapter, getSession: () => string, buttons: LineButtons) {
  new CodeCaptions(context, host, buffers, getSession, buttons);
}
