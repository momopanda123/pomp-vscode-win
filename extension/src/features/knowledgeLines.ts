import * as vscode from 'vscode';
import { HostClient } from '../rpc/hostClient';
import { t } from '../language';
import { documentFits } from './inlineSource';
import { KnowledgeTracker, maxKnowledgeText, type KnowledgeMark } from './knowledgeTracker';

export function registerKnowledgeLines(context: vscode.ExtensionContext, host: HostClient) {
  const styles = new Map<string, vscode.TextEditorDecorationType>();
  // A document keeps its tracker while it is open, also in a hidden tab: its edited lines stay colored.
  const trackers = new Map<vscode.TextDocument, KnowledgeTracker>();
  const loaded = new Set<vscode.TextDocument>();
  const edited = new Set<vscode.TextDocument>();
  let loading: NodeJS.Timeout | undefined, relocating: NodeJS.Timeout | undefined;
  let epoch = 0;

  function clear() {
    clearTimeout(loading);
    clearTimeout(relocating);
    for (const style of styles.values()) style.dispose();
    styles.clear();
    trackers.clear();
    loaded.clear();
    edited.clear();
  }
  function paint(doc: vscode.TextDocument) {
    const editors = vscode.window.visibleTextEditors.filter(editor => editor.document === doc);
    if (!editors.length) return;
    const ranges = trackers.get(doc)?.ranges() ?? new Map<string, never>();
    for (const color of ranges.keys()) {
      if (!styles.has(color)) styles.set(color, vscode.window.createTextEditorDecorationType({ isWholeLine: true, backgroundColor: color + '2e',
        rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed }));
    }
    for (const [color, style] of styles) {
      const lines = (ranges.get(color) ?? []).map(({ first, last }) => new vscode.Range(first, 0, last, doc.lineAt(last).text.length));
      for (const editor of editors) editor.setDecorations(style, lines);
    }
  }
  async function load() {
    const version = epoch;
    for (const { document: doc } of vscode.window.visibleTextEditors) {
      if (loaded.has(doc) || !host.workspace.owns(doc.uri)) continue;
      loaded.add(doc);
      let marks: KnowledgeMark[] = [];
      if (documentFits(doc, maxKnowledgeText)) {
        try {
          ({ marks = [] } = await host.call<{ marks?: KnowledgeMark[] }>('host/command', { command: 'knowledgeLines', args: { filePath: doc.uri.fsPath } }));
        } catch (error) {
          if (version === epoch) host.output.appendLine(t('Knowledge: {0}', '지식: {0}', error));
        }
        if (version !== epoch) return;
        if (doc.isClosed) continue;
      }
      trackers.set(doc, new KnowledgeTracker(doc, documentFits(doc, maxKnowledgeText) ? marks : []));
      paint(doc);
    }
  }
  function schedule() {
    clearTimeout(loading);
    if (host.ready && vscode.workspace.getConfiguration('pomp').get('knowledgeLineColors')) loading = setTimeout(() => void load(), 250);
    else clear();
  }
  /** The knowledge, the conversation or the settings changed: read the pieces of every document again. */
  function refresh() {
    epoch++;
    loaded.clear();
    schedule();
  }
  function relocate() {
    for (const doc of edited) {
      const tracker = trackers.get(doc);
      if (!tracker) continue;
      if (!documentFits(doc, maxKnowledgeText)) tracker.clear();
      else if (!tracker.relocate()) continue;
      paint(doc);
    }
    edited.clear();
  }

  host.on('host/knowledgeChanged', refresh);
  context.subscriptions.push(new vscode.Disposable(clear), host.onStateChanged(refresh),
    vscode.window.onDidChangeVisibleTextEditors(editors => {
      for (const doc of new Set(editors.map(editor => editor.document))) if (trackers.has(doc)) paint(doc);
      schedule();
    }),
    vscode.workspace.onDidOpenTextDocument(schedule),
    vscode.workspace.onDidCloseTextDocument(doc => { trackers.delete(doc); loaded.delete(doc); edited.delete(doc); }),
    vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('pomp.knowledgeLineColors')) refresh(); }),
    vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      const tracker = trackers.get(document);
      if (!contentChanges.length || !tracker || tracker.empty) return;
      if (tracker.change(contentChanges)) paint(document);
      edited.add(document);
      clearTimeout(relocating);
      relocating = setTimeout(relocate, 600);
    }));
  return refresh;
}
