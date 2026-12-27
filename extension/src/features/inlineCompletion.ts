import * as vscode from 'vscode';
import { setTimeout as delay } from 'node:timers/promises';
import { BufferAdapter, eol, inlineWritable } from '../adapters/bufferAdapter';
import { HostClient } from '../rpc/hostClient';
import { readSettings } from '../settingsManager';
import { t } from '../language';
import { documentFits, inlineParams, withInlineRequest } from './inlineSource';
import { fitSuggestion, InlineTyping, isSingleLineConfig, suppressedBySuffix } from './inlineText';

const maxDocument = 2_000_000;

export function registerInlineCompletion(context: vscode.ExtensionContext, host: HostClient, buffers: BufferAdapter, getSession: () => string) {
  let settings = readSettings();
  const typing = new InlineTyping();
  let pending: vscode.CancellationTokenSource | undefined;
  function setPending(source?: vscode.CancellationTokenSource) {
    if (!pending !== !source) void vscode.commands.executeCommand('setContext', 'pomp.inlinePending', !!source);
    pending = source;
  }
  function dismiss() {
    typing.clear();
    pending?.cancel();
  }
  const suggest = (text: string, position: vscode.Position) => [new vscode.InlineCompletionItem(text, new vscode.Range(position, position))];

  context.subscriptions.push(
    vscode.commands.registerCommand('pomp.cancelInlineCompletion', dismiss),
    host.onStateChanged(dismiss), buffers.onDidChangeInlineSession(dismiss),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (!event.affectsConfiguration('pomp')) return;
      settings = readSettings();
      dismiss();
    }),
    vscode.window.onDidChangeWindowState(({ focused }) => { if (!focused) dismiss(); }),
    vscode.workspace.onDidChangeTextDocument(({ document, contentChanges, reason }) => {
      if (contentChanges.length && settings.inlineCompletions && document.uri.scheme === 'file') {
        typing.change(document, document.version, contentChanges, reason !== undefined, Date.now());
      }
    }),
    vscode.window.onDidChangeTextEditorSelection(({ textEditor: { document }, selections: [selection, ...others] }) =>
      typing.caret(document, others.length || !selection.isEmpty ? undefined : document.offsetAt(selection.active))),
    vscode.languages.registerInlineCompletionItemProvider({ scheme: 'file' }, {
      async provideInlineCompletionItems(doc, position, { selectedCompletionInfo }, token) {
        const sessionId = getSession();
        if (!settings.inlineCompletions || !sessionId || !host.ready || doc.languageId === 'plaintext' || doc.isClosed ||
            !host.workspace.owns(doc.uri)) return;
        const wait = typing.delay(doc, doc.version, !!selectedCompletionInfo, Date.now());
        if (selectedCompletionInfo) return;
        const offset = doc.offsetAt(position);
        const remaining = typing.remaining(doc, offset);
        if (remaining) return suggest(remaining, position);
        const line = doc.lineAt(position.line).text;
        const lineSuffix = line.slice(position.character);
        if (wait === undefined || suppressedBySuffix(lineSuffix) || !documentFits(doc, maxDocument)) return;

        const source = new vscode.CancellationTokenSource(), abort = new AbortController();
        const links = [token.onCancellationRequested(() => source.cancel()), source.token.onCancellationRequested(() => abort.abort())];
        const snapshot = buffers.captureInline(doc);
        const current = () => {
          const editor = vscode.window.activeTextEditor;
          return settings.inlineCompletions && getSession() === sessionId && !source.token.isCancellationRequested &&
            buffers.matchesInlineSession(snapshot) && buffers.matchesInline(doc, snapshot) &&
            editor?.document === doc && editor.selections.length === 1 &&
            editor.selection.isEmpty && editor.selection.active.isEqual(position);
        };
        setPending(source);
        try {
          if (token.isCancellationRequested) return;
          await delay(wait, undefined, { signal: abort.signal });
          if (!current() || !await inlineWritable(doc.uri) || !current()) return;
          // Only the edges of the context can move to keep a character whole.
          const prefix = doc.getText(new vscode.Range(doc.positionAt(Math.max(0, offset - 3200)), position)).replace(/^[\udc00-\udfff]/, '');
          const suffix = doc.getText(new vscode.Range(position, doc.positionAt(offset + 800))).replace(/[\ud800-\udbff]$/, '');
          const reply = await withInlineRequest(host, buffers, current, source.token, inlineToken =>
            host.call<{ completion?: string; error?: string }>('host/inlineComplete', {
              ...inlineParams(doc, snapshot, sessionId), prefix, suffix, line: position.line + 1, character: position.character + 1
            }, inlineToken, (settings.inlineCompletionTimeoutSeconds + 5) * 1000));
          typing.clear();
          if (!reply.completion) {
            if (reply.error) host.output.appendLine(t('Inline completion: {0}', '인라인 자동완성: {0}', reply.error));
            return;
          }
          const singleLine = !!lineSuffix || isSingleLineConfig(doc.uri.fsPath, doc.languageId);
          const nextLines: string[] = [];
          for (let next = position.line + 1; !singleLine && next < doc.lineCount && nextLines.length < 5; next++) nextLines.push(doc.lineAt(next).text);
          const text = fitSuggestion(reply.completion, line.slice(0, position.character), lineSuffix, nextLines, eol(doc), singleLine);
          if (!text) return;
          typing.show(doc, offset, text);
          return suggest(text, position);
        } catch (error) {
          if (!current()) return;
          typing.clear();
          host.output.appendLine(t('Inline completion: {0}', '인라인 자동완성: {0}', error));
        } finally {
          for (const link of links) link.dispose();
          source.dispose();
          if (pending === source) setPending();
        }
      }
    }));
}
