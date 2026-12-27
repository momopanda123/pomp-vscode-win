import * as vscode from 'vscode';
import { isAbsolute } from 'node:path';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { minimatch } from 'minimatch';
import { contentHash } from './contentHash';
import { EditRequest, validateEdit } from './editPlan';
import { HostClient } from '../rpc/hostClient';
import { samePath } from '../workspace/paths';
import { t } from '../language';

interface InlineIdentity {
  uri: string;
  documentVersion: number;
  documentId: string;
  editorEpoch: number;
  languageId: string;
}
interface Snapshot { editorEpoch: number; generation: number; version: number; documentId: string }
export interface InlineSnapshot extends InlineIdentity {
  workspaceRoot: string;
  rootGeneration: number;
  generation: number;
  sessionRevision: number;
}
export function eol(document: vscode.TextDocument) { return document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n'; }

export async function inlineWritable(uri: vscode.Uri) {
  if (!vscode.workspace.fs.isWritableFileSystem(uri.scheme)) return false;
  try { await access(uri.fsPath, constants.W_OK); } catch { return false; }
  const config = vscode.workspace.getConfiguration('files', uri);
  const relative = vscode.workspace.asRelativePath(uri, false).replaceAll('\\', '/');
  const absolute = uri.fsPath.replaceAll('\\', '/');
  const matches = (key: string) => Object.entries(config.get<Record<string, boolean>>(key, {})).some(([pattern, enabled]) =>
    enabled === true && minimatch(isAbsolute(pattern) ? absolute : relative, pattern.replaceAll('\\', '/'),
      { dot: true, nocase: true, nonegate: true, nocomment: true, noext: true }));
  return !matches('readonlyInclude') || matches('readonlyExclude');
}

interface ApprovalContext {
  documentId: string;
  editorEpoch: number;
  rootGeneration: number;
  workspaceRoot: string;
}
const stale = (error: string) => ({ applied: false as const, stale: true, error });

/** The approved edit as one transaction. */
export async function editDocument(doc: vscode.TextDocument, request: EditRequest, context: ApprovalContext) {
  if (doc.isClosed) return stale(t('The approved document was closed.', '승인한 문서가 닫혔어요.'));
  let plan;
  try {
    plan = validateEdit(request, { ...context, path: doc.uri.fsPath, uri: doc.uri.toString(), documentVersion: doc.version,
      text: doc.getText(), lineEnding: eol(doc) });
  } catch (error) { return stale(String(error)); }
  const edit = new vscode.WorkspaceEdit();
  for (const change of plan.replacements) {
    edit.replace(doc.uri, new vscode.Range(doc.positionAt(change.start), doc.positionAt(change.end)), change.text);
  }
  // No suspension between live validation and submission: VS Code binds the transaction to this version.
  if (!await vscode.workspace.applyEdit(edit)) return stale(t('VS Code rejected the edit.', 'VS Code에서 편집을 거부했어요.'));
  return { applied: true as const, stale: false, newContentHash: plan.newContentHash, newDocumentVersion: doc.version };
}

export class BufferAdapter {
  private readonly reads = new WeakMap<vscode.TextDocument, Snapshot>();
  private editorEpoch = 0;
  private inlineSessionRevision = 0;
  private readonly inlineSessionChanged = new vscode.EventEmitter<void>();
  readonly onDidChangeInlineSession = this.inlineSessionChanged.event;
  private lastFile = vscode.window.activeTextEditor?.document;

  constructor(private readonly host: HostClient, context: vscode.ExtensionContext) {
    context.subscriptions.push(this.inlineSessionChanged,
      vscode.workspace.onDidCloseTextDocument(doc => this.reads.delete(doc)),
      vscode.window.onDidChangeActiveTextEditor(editor => {
        if (!editor) return;
        if (this.lastFile !== editor.document) this.editorEpoch++;
        this.lastFile = editor.document;
      }));
    host.on('vscode/buffers.read', ({ path }: { path: string }, token) => this.read(path, token));
    host.on('vscode/buffers.applyEdits', (request: EditRequest, token) => this.apply(request, token));
  }
  private find(file: string) {
    return vscode.workspace.textDocuments.find(doc => !doc.isClosed && doc.uri.scheme === 'file' && samePath(doc.uri.fsPath, file));
  }
  private capture(document: vscode.TextDocument): Snapshot {
    const snapshot = { generation: this.host.generation, editorEpoch: this.editorEpoch, version: document.version,
      documentId: this.reads.get(document)?.documentId ?? randomUUID() };
    this.reads.set(document, snapshot);
    return snapshot;
  }
  invalidateInlineSession() {
    this.inlineSessionRevision++;
    this.inlineSessionChanged.fire();
  }
  captureInline(document: vscode.TextDocument): InlineSnapshot {
    const { generation, version, documentId, editorEpoch } = this.capture(document);
    return { generation, documentVersion: version, documentId, editorEpoch, uri: document.uri.toString(), languageId: document.languageId,
      rootGeneration: this.host.workspace.generation, workspaceRoot: this.host.workspace.root, sessionRevision: this.inlineSessionRevision };
  }
  matchesInline(doc: vscode.TextDocument, snapshot: InlineSnapshot) {
    return this.host.ready && this.host.workspace.owns(doc.uri) && this.host.generation === snapshot.generation &&
      this.host.workspace.generation === snapshot.rootGeneration && !doc.isClosed && doc.uri.toString() === snapshot.uri &&
      doc.version === snapshot.documentVersion && doc.languageId === snapshot.languageId && this.reads.get(doc)?.documentId === snapshot.documentId;
  }
  matchesInlineSession(snapshot: InlineSnapshot) {
    return this.inlineSessionRevision === snapshot.sessionRevision;
  }
  async read(path: string, token?: vscode.CancellationToken) {
    const open = this.find(path);
    let file: string;
    try { file = this.host.workspace.path(path, !!open); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
    let document = open;
    if (!document) {
      const uri = vscode.Uri.file(file);
      const stat = await vscode.workspace.fs.stat(uri);
      if (!(stat.type & vscode.FileType.File) || stat.size > 16 * 1024 * 1024) throw new Error(t('Expected a text file of at most 16 MiB.', '16MiB 이하의 텍스트 파일이 필요해요.'));
      if (token?.isCancellationRequested) throw new vscode.CancellationError();
      // Use VS Code's disk decoder without opening a tab. Even a disk snapshot needs a real version.
      document = await vscode.workspace.openTextDocument(uri);
    }
    if (token?.isCancellationRequested) throw new vscode.CancellationError();
    const text = document.getText();
    const { editorEpoch, documentId } = this.capture(document);
    return { path: file, uri: document.uri.toString(), documentVersion: document.version, languageId: document.languageId, text, contentHash: contentHash(text),
      editorEpoch, documentId, rootGeneration: this.host.workspace.generation,
      isOpenInEditor: !!open, isDirty: document.isDirty, lineEnding: eol(document) };
  }
  async apply(request: EditRequest, token?: vscode.CancellationToken) {
    const workspace = this.host.workspace;
    const doc = this.find(request.path);
    if (!doc) return stale(t('The approved document was closed.', '승인한 문서가 닫혔어요.'));
    try { workspace.path(request.path, true); }
    catch (error) { return stale(String(error)); }
    const read = this.reads.get(doc);
    if (!read || read.generation !== this.host.generation || read.editorEpoch !== this.editorEpoch || read.version !== doc.version) {
      return stale(t('The active editor, workspace or document version changed.', '활성 편집기, 작업 영역 또는 문서 버전이 바뀌었어요.'));
    }
    if (token?.isCancellationRequested || !this.host.ready) return stale(t('Edit cancelled.', '편집을 취소했어요.'));
    return editDocument(doc, request, { documentId: read.documentId, editorEpoch: this.editorEpoch,
      rootGeneration: workspace.generation, workspaceRoot: workspace.root });
  }
}
