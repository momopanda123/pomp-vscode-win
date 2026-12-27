import * as vscode from 'vscode';
import { BufferAdapter, InlineSnapshot } from '../adapters/bufferAdapter';
import { HostClient } from '../rpc/hostClient';

export function documentFits(doc: vscode.TextDocument, limit: number) {
  return doc.offsetAt(doc.lineAt(doc.lineCount - 1).range.end) <= limit;
}

export function inlineParams(doc: vscode.TextDocument, snapshot: InlineSnapshot, sessionId: string) {
  const { uri, documentVersion, documentId, languageId } = snapshot;
  return { filePath: doc.uri.fsPath, uri, documentVersion, documentId, languageId, sessionId };
}

/** Cancel only this RPC on stale editor context, not the engine's active chat turn. */
export async function withInlineRequest<T>(host: HostClient, buffers: BufferAdapter, current: () => boolean,
  token: vscode.CancellationToken, run: (token: vscode.CancellationToken) => Promise<T>) {
  const request = new vscode.CancellationTokenSource();
  const cancelIfStale = () => { if (token.isCancellationRequested || !current()) request.cancel(); };
  const subscriptions = [token.onCancellationRequested(cancelIfStale),
    host.onStateChanged(cancelIfStale), host.workspace.onChange(cancelIfStale),
    buffers.onDidChangeInlineSession(cancelIfStale), vscode.workspace.onDidCloseTextDocument(cancelIfStale),
    vscode.workspace.onDidChangeTextDocument(cancelIfStale), vscode.workspace.onDidChangeConfiguration(cancelIfStale),
    vscode.window.onDidChangeActiveTextEditor(cancelIfStale), vscode.window.onDidChangeTextEditorSelection(cancelIfStale)];
  try {
    cancelIfStale();
    if (request.token.isCancellationRequested) throw new vscode.CancellationError();
    const result = await run(request.token);
    cancelIfStale();
    if (request.token.isCancellationRequested) throw new vscode.CancellationError();
    return result;
  } catch (error) {
    if (request.token.isCancellationRequested) throw new vscode.CancellationError();
    throw error;
  } finally {
    for (const subscription of subscriptions) subscription.dispose();
    request.dispose();
  }
}
