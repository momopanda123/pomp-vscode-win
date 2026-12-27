import * as vscode from 'vscode';
import { samePath } from '../workspace/paths';

/** An edit POMP made and the document now holds; `line` (from 1) is its first one. */
export interface RecordedEdit { path: string; line: number; sessionId: string; taskId: string; title: string }
/** Live reports each edit that gets a bookmark. */
export const recorded = new vscode.EventEmitter<RecordedEdit>();
/** The displayed conversation has or got this title. */
export const titled = new vscode.EventEmitter<{ sessionId: string; title: string }>();

/** Shows a file at a line (from 0) in the center, in the tab it already has. The keyboard stays where it is. */
export async function showLine(document: vscode.TextDocument, line: number, keepSelection: boolean) {
  const tab = vscode.window.tabGroups.all.flatMap(group => group.tabs)
    .find(({ input }) => input instanceof vscode.TabInputText && samePath(input.uri.fsPath, document.uri.fsPath));
  const editor = await vscode.window.showTextDocument(document, { viewColumn: tab?.group.viewColumn, preserveFocus: true, preview: false });
  centerLine(editor, line, keepSelection);
}

/** `keepSelection`: a selection in the file is the user's; only the view moves then. */
export function centerLine(editor: vscode.TextEditor, line: number, keepSelection: boolean) {
  const at = new vscode.Position(line, 0);
  if (!keepSelection || !vscode.window.visibleTextEditors.some(other => other.document === editor.document && other.selections.some(s => !s.isEmpty))) {
    editor.selection = new vscode.Selection(at, at);
  }
  editor.revealRange(new vscode.Range(at, at), vscode.TextEditorRevealType.InCenter);
}
