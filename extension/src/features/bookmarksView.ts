import * as vscode from 'vscode';
import { basename, relative } from 'node:path';
import { HostClient } from '../rpc/hostClient';
import type { ChatViewProvider } from '../webview/chatViewProvider';
import { openDocument } from '../adapters/editorAdapter';
import { samePath } from '../workspace/paths';
import { registerCommand, showStatus } from '../status';
import { t } from '../language';
import { recorded, showLine, titled } from './liveShared';

/** `name` keeps the line of its creation; `run` is the VS Code run that made it. */
interface Bookmark { file: string; line: number; name?: string; taskId?: string; run?: string }
/** A conversation's folder. */
interface Folder { title: string; created: number }
interface Conversation { session: string; folder: Folder; items: Bookmark[] }
interface Entry { session: string; bookmark: Bookmark }
interface AddRequest { file: string; line: number; sessionId: string; title?: string; taskId?: string }

const prefix = '[POMP] ';

/** POMP's bookmarks of the workspace in one folder per conversation, and their icons in the open editors. Only the user removes them. */
export class BookmarksView implements vscode.TreeDataProvider<Conversation | Entry> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly icon: vscode.TextEditorDecorationType;

  constructor(private readonly context: vscode.ExtensionContext, private readonly host: HostClient, chat: ChatViewProvider) {
    const icon = (theme: string) => ({ gutterIconPath: context.asAbsolutePath(`media/bookmark-${theme}.svg`) });
    this.icon = vscode.window.createTextEditorDecorationType({ light: icon('light'), dark: icon('dark'), gutterIconSize: 'contain',
      rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed });
    const view = vscode.window.createTreeView('pomp.bookmarksView', { treeDataProvider: this });
    const updateTitle = (e?: vscode.ConfigurationChangeEvent) => {
      if (!e || e.affectsConfiguration('pomp.language')) view.title = t('POMP Bookmarks', 'POMP 책갈피');
    };
    updateTitle();
    this.render();
    context.subscriptions.push(this.changed, this.icon, view, chat.opensWith(view), vscode.workspace.onDidChangeConfiguration(updateTitle),
      this.changed.event(() => this.render()),
      host.workspace.onChange(() => this.changed.fire()),
      vscode.window.onDidChangeVisibleTextEditors(() => this.render()),
      vscode.workspace.onDidChangeTextDocument(e => this.track(e)),
      recorded.event(({ path: file, ...edit }) => void this.add({ file, ...edit }).catch(error => this.failed('marking ' + file, error))),
      titled.event(({ sessionId, title }) => {
        const folder = this.folders()[sessionId];
        if (folder && folder.title !== title) void this.save(sessionId, this.items(sessionId), { ...folder, title })
          .catch(error => this.failed("renaming the conversation's bookmark folder", error));
      }),
      registerCommand('pomp.refreshBookmarks', () => this.changed.fire()),
      registerCommand('pomp.cleanupPompBookmarks', () => this.cleanup()),
      registerCommand('pomp.deleteBookmark', ({ session, bookmark }: Entry) =>
        this.save(session, this.items(session).filter(item => item.line !== bookmark.line || !samePath(item.file, bookmark.file)))),
      registerCommand('pomp.navigateBookmark', ({ file, line }: Bookmark) => openDocument(host.workspace, file, line)));
    host.on('vscode/bookmarks.list', ({ sessionId }: { sessionId: string }) => this.items(sessionId));
    host.on('vscode/bookmarks.navigate', async ({ file, line }: Bookmark) => {
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(host.workspace.path(file)));
      if (line < 1 || line > document.lineCount) return { navigated: false };
      await openDocument(host.workspace, file, line);
      return { navigated: true };
    });
    // An explicit request shows the line it marks and, unlike Live, may mark several lines of a file.
    host.on('vscode/bookmarks.add', async ({ file, line, sessionId, title }: AddRequest) => {
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(host.workspace.path(file)));
      if (!Number.isSafeInteger(line) || line < 1 || line > document.lineCount) {
        return { added: false, error: t('Line number outside the document.', '줄 번호가 문서 범위를 벗어났습니다.') };
      }
      await showLine(document, line - 1, false);
      return { added: await this.add({ file: document.uri.fsPath, line, sessionId, title: sessionId ? title : t('Bookmarks', '책갈피') }) };
    });
  }

  private get prefix() { return `bookmarks:${this.host.workspace.root}:`; }
  private items(session: string) { return this.context.workspaceState.get<Bookmark[]>(this.prefix + session, []); }
  private folders() { return this.context.workspaceState.get<Record<string, Folder>>(`bookmarkFolders:${this.host.workspace.root}`, {}); }
  /** Both values are current at once; only writing them down takes time. */
  private async save(session: string, items: Bookmark[], folder: Folder | undefined = this.folders()[session]) {
    const state = this.context.workspaceState, { [session]: _, ...folders } = this.folders();
    if (items.length && folder) folders[session] = folder;
    await Promise.all([state.update(this.prefix + session, items.length ? items : undefined),
      state.update(`bookmarkFolders:${this.host.workspace.root}`, folders)]);
    this.changed.fire();
  }
  private conversations() {
    if (!this.host.workspace.available) return [];
    const { prefix } = this, folders = this.folders();
    return this.context.workspaceState.keys().filter(key => key.startsWith(prefix)).map((key): Conversation => {
      const session = key.slice(prefix.length);
      return { session, folder: folders[session] ?? { title: '', created: 0 }, items: this.items(session) };
    }).sort((a, b) => a.folder.created - b.folder.created);
  }

  /** False when the line has a bookmark, or this request (`taskId`) already marked the file. */
  private async add({ file, line, sessionId, title, taskId }: AddRequest) {
    if (this.conversations().some(({ items }) => items.some(item => item.line === line && samePath(item.file, file)))) return false;
    const items = this.items(sessionId);
    if (taskId && items.some(item => item.taskId === taskId && samePath(item.file, file))) return false;
    const folder = this.folders()[sessionId];
    await this.save(sessionId, [...items, { file, line, taskId, name: `${prefix}${basename(file)}:${line}`, run: vscode.env.sessionId }],
      { title: title || folder?.title || '', created: folder?.created ?? Date.now() });
    return true;
  }

  private track({ document, contentChanges }: vscode.TextDocumentChangeEvent) {
    if (!this.host.workspace.owns(document.uri) || !contentChanges.some(e => !e.range.isSingleLine || /[\r\n]/.test(e.text))) return;
    // Every change refers to the text left by the ones before it.
    const edits = contentChanges.map(({ range, text }) => ({
      first: range.start.line + 1, last: range.end.line + 1, count: text.match(/\r\n?|\n/g)?.length ?? 0,
      atStart: range.end.character === 0 && (range.start.line !== range.end.line || /[\r\n]$/.test(text))
    }));
    for (const { session, items } of this.conversations()) {
      let next: Bookmark[] | undefined;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (!samePath(item.file, document.uri.fsPath)) continue;
        let line = item.line;
        for (const edit of edits) {
          if (line < edit.first) continue;
          if (line > edit.last || (line === edit.last && edit.atStart)) line += edit.count - (edit.last - edit.first);
          else line = Math.min(line, edit.first + edit.count);
        }
        line = Math.min(line, document.lineCount);
        if (line === item.line) continue;
        next ??= items.slice();
        next[i] = { ...item, line };
      }
      if (next) void this.save(session, next).catch(error => this.host.output.appendLine(`POMP: ${error}`));
    }
  }

  private render() {
    const bookmarks = this.conversations().flatMap(({ items }) => items);
    for (const editor of vscode.window.visibleTextEditors) {
      const { document } = editor;
      if (document.uri.scheme !== 'file') continue;
      editor.setDecorations(this.icon, bookmarks.filter(item => item.line <= document.lineCount && samePath(item.file, document.uri.fsPath))
        .map(({ line }) => new vscode.Range(line - 1, 0, line - 1, 0)));
    }
  }

  private failed(action: string, error: unknown) {
    this.host.output.appendLine(`POMP Live ${action}: ${error}`);
    showStatus(t('POMP bookmarks failed: ', 'POMP 책갈피를 처리하지 못했어요: ') + (error instanceof Error ? error.message : String(error)));
  }

  /** Removes the bookmarks POMP made in this run of VS Code; older ones are the user's to delete. */
  private async cleanup() {
    try {
      let removed = 0;
      for (const { session, items } of this.conversations()) {
        const kept = items.filter(({ run }) => run !== vscode.env.sessionId);
        if (kept.length === items.length) continue;
        await this.save(session, kept);
        removed += items.length - kept.length;
      }
      showStatus(t('POMP: removed {0} POMP bookmark(s).', 'POMP: 책갈피 {0}개를 정리했어요.', removed));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.host.output.appendLine(`Cleaning up POMP bookmarks failed: ${reason}`);
      showStatus(t('POMP: bookmark cleanup failed - {0}', 'POMP: 책갈피 정리 실패 - {0}', reason));
    }
  }

  getChildren(node?: Conversation | Entry): (Conversation | Entry)[] {
    if (!node) return this.conversations();
    return 'items' in node ? node.items.map(bookmark => ({ session: node.session, bookmark })) : [];
  }
  getTreeItem(node: Conversation | Entry) {
    if ('items' in node) {
      const folder = new vscode.TreeItem(folderName(node.folder), vscode.TreeItemCollapsibleState.Expanded);
      folder.id = node.session;
      folder.iconPath = vscode.ThemeIcon.Folder;
      return folder;
    }
    const { bookmark } = node;
    const item = new vscode.TreeItem(bookmark.name ?? `${prefix}${basename(bookmark.file)}:${bookmark.line}`);
    item.description = relative(this.host.workspace.root, bookmark.file);
    item.tooltip = `${bookmark.file}:${bookmark.line}`;
    item.iconPath = new vscode.ThemeIcon('bookmark');
    item.contextValue = 'pompBookmark';
    item.command = { command: 'pomp.navigateBookmark', title: String(item.label), arguments: [bookmark] };
    return item;
  }
}

/** The conversation title, or the folder's creation time while the conversation has none. */
export function folderName({ title, created }: Folder) {
  let text = title.replace(/[\r\n]/g, ' ').trim();
  if (text.length > 60) text = text.slice(0, 59) + '…';
  if (!text) {
    const at = new Date(created), two = (value: number) => String(value).padStart(2, '0');
    text = t('Conversation ', '대화 ') + `${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
  }
  return prefix + text;
}
