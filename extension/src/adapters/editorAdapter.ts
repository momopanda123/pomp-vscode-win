import * as path from 'node:path';
import { readFile } from 'node:fs/promises';
import * as vscode from 'vscode';
import { HostClient } from '../rpc/hostClient';
import { hostDocument } from './editorPaths';
import { WorkspaceManager } from '../workspace/workspaceManager';
import { t } from '../language';

const safeCommands = ['editor.action.showHover', 'workbench.action.showAllSymbols', 'workbench.action.gotoSymbol',
  'workbench.action.focusActiveEditorGroup', 'workbench.actions.view.problems'];

export function activeDocument(workspace: WorkspaceManager) {
  const editor = vscode.window.activeTextEditor;
  if (!editor || !workspace.owns(editor.document.uri)) return null;
  const { document: doc, selection: { active, start, end } } = editor;
  workspace.path(doc.uri.fsPath, true);
  const limit = doc.positionAt(doc.offsetAt(start) + 20_000);
  return { path: doc.uri.fsPath, uri: doc.uri.toString(), documentVersion: doc.version, language: doc.languageId,
    lineCount: doc.lineCount, caretLine: active.line + 1, caretColumn: active.character + 1,
    selectionStartLine: start.line + 1, selectionStartColumn: start.character + 1, selectionEndLine: end.line + 1,
    selectionEndColumn: end.character + 1, selectedText: doc.getText(new vscode.Range(start, end.isBefore(limit) ? end : limit)),
    isDirty: doc.isDirty };
}

export async function openDocument(workspace: WorkspaceManager, filePath: string, line = 1, preserveFocus = false) {
  return showDocument(vscode.Uri.file(workspace.path(filePath)), line, preserveFocus);
}

async function showDocument(uri: vscode.Uri, line = 1, preserveFocus = false) {
  const at = new vscode.Position(Math.max(0, line - 1), 0);
  await vscode.window.showTextDocument(uri, { selection: new vscode.Range(at, at), preserveFocus, preview: true });
  return { opened: true };
}

export function registerEditor(context: vscode.ExtensionContext, host: HostClient) {
  const { workspace } = host;
  const storage = context.globalStorageUri.fsPath;
  const skills = path.join(context.asAbsolutePath('bundled'), 'omp-extension', 'catalog', 'skills');
  // Virtual Markdown documents keep installed skills read-only. Never resolve a supplied URI as a file path.
  const skillScheme = 'pomp-skill';
  const documents = new Map<string, string>();
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(skillScheme, {
    provideTextDocumentContent: uri => documents.get(uri.path)
  }));
  host.on('vscode/editor.getActiveDocument', () => activeDocument(workspace));
  host.on('vscode/editor.getOpenDocuments', () => vscode.workspace.textDocuments.filter(doc => workspace.owns(doc.uri)).map(doc => ({
    path: doc.uri.fsPath, uri: doc.uri.toString(), documentVersion: doc.version,
    isActive: doc === vscode.window.activeTextEditor?.document, isDirty: doc.isDirty
  })));
  host.on('vscode/editor.openDocument', async ({ path: file, line }: { path: string; line?: number }) => {
    const kind = hostDocument(storage, skills, file);
    if (!kind) return openDocument(workspace, file, line);
    if (kind === 'profile') return showDocument(vscode.Uri.file(file), line);
    const uri = vscode.Uri.from({ scheme: skillScheme, path: `/${path.basename(path.dirname(file))}/SKILL.md` });
    documents.set(uri.path, await readFile(file, 'utf8'));
    try { return await showDocument(uri, line); }
    finally { documents.delete(uri.path); }
  });
  host.on('vscode/editor.executeCommand', async ({ commandName, arguments: args }: { commandName: string; arguments?: string }) => {
    if (args || !safeCommands.includes(commandName) || (commandName.startsWith('editor.') && !activeDocument(workspace))) {
      return { succeeded: false, message: t('Command not allowed.', '허용되지 않은 명령이에요.') };
    }
    await vscode.commands.executeCommand(commandName);
    return { succeeded: true };
  });
  const changed = (doc: vscode.TextDocument) => {
    if (workspace.owns(doc.uri)) host.event('documentsChanged', { path: doc.uri.fsPath, documentVersion: doc.version, isDirty: doc.isDirty, closed: doc.isClosed });
  };
  const updateEditorScope = () => {
    const editor = vscode.window.activeTextEditor;
    void vscode.commands.executeCommand('setContext', 'pomp.editorInRoot', !!editor && workspace.owns(editor.document.uri));
    updateReference(editor);
  };
  // What "Copy/Reference Code" would take: the one selection, or the text of the caret's line. "Add to Knowledge" also takes an empty line.
  let canReference: boolean | undefined, singleSelection: boolean | undefined;
  const updateReference = (editor?: vscode.TextEditor) => {
    const single = editor?.selections.length === 1;
    if (single !== singleSelection) void vscode.commands.executeCommand('setContext', 'pomp.singleSelection', singleSelection = single);
    let value = single;
    if (editor && value) {
      const { document: doc, selection: { isEmpty, start, end } } = editor;
      const length = isEmpty ? doc.lineAt(start.line).text.length : doc.offsetAt(end) - doc.offsetAt(start);
      value = length > 0 && length <= 100_000;
    }
    if (value !== canReference) void vscode.commands.executeCommand('setContext', 'pomp.canReference', canReference = value);
  };
  updateEditorScope();
  context.subscriptions.push(
    workspace.onChange(updateEditorScope),
    vscode.window.onDidChangeActiveTextEditor(updateEditorScope),
    vscode.window.onDidChangeTextEditorSelection(e => { if (e.textEditor === vscode.window.activeTextEditor) updateReference(e.textEditor); }),
    vscode.workspace.onDidChangeTextDocument(e => { if (e.document === vscode.window.activeTextEditor?.document) updateReference(vscode.window.activeTextEditor); }),
    vscode.workspace.onDidSaveTextDocument(doc => { if (workspace.owns(doc.uri)) host.event('fileSaved', { path: doc.uri.fsPath }); }),
    vscode.workspace.onDidOpenTextDocument(changed), vscode.workspace.onDidCloseTextDocument(changed),
    vscode.workspace.onDidChangeTextDocument(event => changed(event.document)),
    vscode.window.onDidChangeActiveTextEditor(editor => host.event('activeEditorChanged', {
      path: editor && workspace.owns(editor.document.uri) ? editor.document.uri.fsPath : null
    })));
}
