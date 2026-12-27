import * as vscode from 'vscode';
import { isAbsolute } from 'node:path';
import type { EditorQuestionCatalog } from '../../../src/Pomp.WebUI/src/workTargets';
import { explorerSelection, projectFiles } from '../adapters/workspaceAdapter';
import { checkWorkTargets, logicalPosition, workRange, type WorkTarget } from '../adapters/workTargets';
import { memberTarget } from '../adapters/symbolAdapter';
import { localPath, samePath } from '../workspace/paths';
import { captureWorkGuard } from './workSelection';
import { QuestionWindow } from './questionWindow';
import { openMenu, type MenuItem, type NativeMenu } from './nativePopup';
import { HostClient } from '../rpc/hostClient';
import { ChatViewProvider } from '../webview/chatViewProvider';
import { registerWorkTree } from './workTree';
import { ConversationChanged, registerCommand, showStatus } from '../status';
import { t } from '../language';
import { readSettings } from '../settingsManager';
import { editorExcerpt } from './editorExcerpt';

export interface SendTarget { kind: 'agent' | 'team'; id: string; title: string; recent: boolean }
type Recipient = { pickTarget: true } | { target: { kind: string; id: string } };
interface Scope {
  requestFiles?: WorkTarget[];
  editorSnapshot?: { filePath?: string; line: number; column: number; excerpt: string };
  /** What POMP chose without a selection: shown in the editor while its question is open. */
  chosen?: vscode.Range;
}
interface CapturedRequest { check(): void; run<T extends object = object>(command: string, args?: object, stillOpen?: () => void): Promise<T> }

/** Up to this many agents and teams are listed whole; a larger roster shows its recent ones and the chat's searchable picker. */
const menuItems = 8;
/** The "To Agent or Team" list. VS Code menus are static, so this one is a window of its own. */
export const targetMenu = { show: (menu: NativeMenu, items: MenuItem[], colors: Record<string, string>) => menu.show(items, colors) };

const selectAgain = () => new Error(t('select the target again.', '작업 대상을 다시 선택하세요.'));

/** The selections, else the member around the caret, else its line. The user's own selection never changes. */
async function editorScope(host: HostClient, editor: vscode.TextEditor): Promise<Scope> {
  const doc = editor.document, { selections } = editor, caret = selections[0].active;
  const ranges: vscode.Range[] = selections.filter(s => !s.isEmpty);
  if (ranges.length > 500) throw new Error(t('Select at most 500 ranges.', '영역을 500개 이하로 선택하세요.'));
  if (!doc.isUntitled) {
    if (ranges.length) return { requestFiles: ranges.map(range => rangeTarget(doc, range, t('Selection', '선택 영역'))) };
    if (selections.length === 1) {
      const member = await memberTarget(doc, caret);
      if (member) return { requestFiles: [member.target], chosen: member.range };
      const declared = await declaredMember(host, doc, caret);
      if (declared) return { requestFiles: [rangeTarget(doc, declared.range, declared.name)], chosen: declared.range };
      const line = doc.lineAt(caret);
      if (!line.isEmptyOrWhitespace) {
        const chosen = new vscode.Range(caret.line, line.firstNonWhitespaceCharacterIndex, caret.line, line.text.trimEnd().length);
        return { requestFiles: [rangeTarget(doc, chosen, t('Current line', '현재 줄'))], chosen };
      }
    }
  }
  const at = logicalPosition(doc, caret);
  const excerpt = editorExcerpt(doc, caret, ranges, readSettings().editorContextLimits);
  if (excerpt.length > 200_000) throw tooLarge();
  return { editorSnapshot: { filePath: doc.isUntitled ? undefined : doc.uri.fsPath, line: at.line + 1, column: at.column + 1, excerpt } };
}

/** The member around the caret as POMP's own declaration scanner sees it, for a language without a symbol provider. */
async function declaredMember(host: HostClient, doc: vscode.TextDocument, caret: vscode.Position) {
  const text = doc.getText(), offset = doc.offsetAt(caret);
  if (!host.ready || text.length > 500_000) return;
  const { declarations } = await host.call<{ declarations?: { name: string; isType: boolean; start: number; length: number }[] }>(
    'host/declarations', { filePath: doc.uri.fsPath, languageId: doc.languageId, text });
  const around = declarations?.filter(({ isType, start, length }) => !isType && start <= offset && offset < start + length);
  if (!around?.length) return;
  const { name, start, length } = around.reduce((inner, next) => next.length < inner.length ? next : inner);
  return { name: name.slice(0, 120), range: new vscode.Range(doc.positionAt(start), doc.positionAt(start + length)) };
}

function rangeTarget(doc: vscode.TextDocument, range: vscode.Range, label: string): WorkTarget {
  return { path: doc.uri.fsPath, kind: 'range', range: workRange(doc, range, label) };
}

function tooLarge() {
  return new Error(t('The selection is too large. Select at most 100,000 UTF-16 code units.', '선택 영역이 너무 커요. 100,000자 이내의 코드를 선택하세요.'));
}

export function registerContextCommands(context: vscode.ExtensionContext, host: HostClient, chat: ChatViewProvider,
  getSession: () => string) {
  const { workspace } = host;
  const popup = context.asAbsolutePath('bundled/prompt/Pomp.VSCode.Prompt.exe');
  const chosenRange = vscode.window.createTextEditorDecorationType({ backgroundColor: new vscode.ThemeColor('editor.selectionBackground') });
  let question: QuestionWindow | undefined;
  context.subscriptions.push(chosenRange, { dispose: () => question?.close() });
  function capture(editor?: vscode.TextEditor, extraCheck?: () => void): CapturedRequest {
    const doc = editor?.document, version = doc?.version, epoch = host.generation, root = workspace.generation;
    let sessionId = getSession();
    let guard = sessionId ? captureWorkGuard(host, getSession) : undefined;
    const check = () => {
      extraCheck?.();
      if (!workspace.available || epoch !== host.generation || root !== workspace.generation || sessionId && sessionId !== getSession()) {
        throw new ConversationChanged();
      }
      guard?.check();
      if (doc && (doc.isClosed || doc.version !== version || vscode.window.activeTextEditor && vscode.window.activeTextEditor !== editor)) {
        throw selectAgain();
      }
    };
    return { check, async run<T extends object = object>(command: string, args: object = {}, stillOpen?: () => void) {
      check();
      const copy = command === 'copyCodeReference' || command === 'copyExplorerPaths';
      // Copying, and listing the conversations for a question over the editor, leave the chat alone.
      if (copy || command === 'promptCatalog') await host.ensureReady(); else await chat.focus();
      check();
      const work = ['editorRequest', 'requestFiles', 'addContextFiles', 'addReferences'].includes(command);
      if (work) {
        const ready = await chat.waitForSession(getSession);
        check();
        if (!sessionId) {
          sessionId = ready;
          guard = captureWorkGuard(host, getSession);
        }
      }
      stillOpen?.();
      check();
      if (work) chat.requireWorkTargets();
      if ('requestFiles' in args && args.requestFiles !== undefined) {
        checkWorkTargets(workspace.root, args.requestFiles, path => isAbsolute(path) && localPath(path));
      }
      const payload = { ...args, sessionId: sessionId || getSession() || undefined };
      if (Buffer.byteLength(JSON.stringify(payload)) > 1024 * 1024) throw new Error(t('Request too large.', '요청이 너무 큽니다.'));
      const result = await host.command<T>(command, payload);
      if (copy) showStatus(command === 'copyCodeReference'
        ? t('POMP: code reference copied.', 'POMP: 코드 참조를 복사했어요.')
        : t('POMP: path references copied.', 'POMP: 경로 참조를 복사했어요.'));
      return result;
    } };
  }
  function active(missing: string, allowUntitled = false, anywhere = false) {
    const editor = vscode.window.activeTextEditor;
    if (workspace.notice) throw new Error(workspace.notice);
    if (!editor || editor.document.isUntitled && !allowUntitled) throw new Error(missing);
    if (anywhere && (editor.document.uri.scheme !== 'file' || !localPath(editor.document.uri.fsPath))) throw new Error(missing);
    if (!editor.document.isUntitled && !anywhere) {
      if (!workspace.owns(editor.document.uri)) throw new Error(t('Choose a file in the POMP folder.', 'POMP 폴더의 파일을 선택하세요.'));
      workspace.path(editor.document.uri.fsPath, true);
    }
    return editor;
  }
  function register(id: string, run: (uri?: vscode.Uri, selection?: readonly vscode.Uri[]) => Promise<unknown>) {
    context.subscriptions.push(registerCommand(`pomp.${id}`, run));
  }
  /** The window and the scope take the current caret and selection, before anything else can move the focus. */
  async function ask(anchor: 'caret' | 'pointer', request: CapturedRequest, captureScope: () => Scope | Promise<Scope>, editor?: vscode.TextEditor) {
    if (question) return question.activate();
    const opened = question = QuestionWindow.open(popup, anchor, () => {
      if (question === opened) question = undefined;
      editor?.setDecorations(chosenRange, []);
    });
    try {
      const { chosen, ...scope } = await captureScope();
      opened.check();
      if (chosen) editor?.setDecorations(chosenRange, [chosen]);
      const { catalog } = await request.run<{ catalog: EditorQuestionCatalog }>('promptCatalog', {}, opened.check);
      const colors = await chat.themeColors();
      request.check();
      opened.show(catalog, colors, async ({ partnerKind: kind, partnerId: id, sessionId, startNew, text, action }, check) => {
        if (catalog.agents.length ? !catalog.sessionsByAgentKey[`${kind}\n${id}`]?.some(row => startNew ? row.isNew : !row.isNew && row.sessionId === sessionId) : !!kind) {
          throw new Error(t('Select a conversation again.', '대화를 다시 선택하세요.'));
        }
        const partner = kind ? { kind, id, sessionId: startNew ? undefined : sessionId, startNew } : undefined;
        await request.run('editorRequest', { ...scope, text, send: action === 'send', readOnly: false, partner }, check);
      });
    } catch (error) {
      opened.close();
      throw error;
    }
  }
  async function chooseRecipient(): Promise<Recipient | undefined> {
    // The window reads the pointer as it starts; by the time the list is here the mouse has moved on.
    const menu = openMenu(popup);
    try {
      await host.ensureReady();
      const { targets } = await host.command<{ targets: SendTarget[] }>('listSendTargets');
      const large = targets.length > menuItems;
      const shown = large ? targets.filter(target => target.recent) : targets;
      const items: MenuItem[] = shown.map((target, index) => ({ id: String(index), label: target.title }));
      if (large) items.push({ id: 'find', label: t('Find Agent or Team', '에이전트·팀 찾기') });
      else if (!items.length) items.push({ id: 'none', label: t('(none)', '(없음)'), enabled: false });
      const id = await targetMenu.show(menu, items, await chat.themeColors());
      if (id === undefined) return;
      if (id === 'find') return { pickTarget: true };
      const { kind, id: target } = shown[Number(id)];
      return { target: { kind, id: target } };
    } finally { menu.close(); }
  }
  for (const id of ['copyCodeReference', 'insertCodeReference', 'addToKnowledge']) {
    register(id, async () => {
      const knowledge = id === 'addToKnowledge';
      const editor = active(knowledge ? t('no editor with a saved file is active.', '저장된 파일이 열린 편집기가 없어요.')
        : t("activate a file's text editor.", '파일의 텍스트 편집기를 활성화하세요.')), request = capture(editor);
      const { document: doc, selection } = editor;
      if (editor.selections.length !== 1) throw new Error(t('Select one continuous range.', '연속된 영역 하나를 선택하세요.'));
      const start = selection.start.line;
      const last = selection.end.line - (!selection.isEmpty && selection.end.character === 0 ? 1 : 0);
      const range = knowledge || selection.isEmpty ? new vscode.Range(doc.lineAt(start).range.start, doc.lineAt(last).range.end) : selection;
      const size = doc.offsetAt(range.end) - doc.offsetAt(range.start);
      if (!size && !knowledge) throw new Error(t('There is no text to reference. Select code or move to a nonempty line.',
        '참조할 텍스트가 없어요. 코드를 선택하거나 텍스트가 있는 줄로 이동하세요.'));
      if (size > 100000) throw tooLarge();
      const from = logicalPosition(doc, range.start), to = logicalPosition(doc, range.end);
      await request.run(id, { filePath: doc.uri.fsPath, startLine: from.line + 1, endLine: to.line + (to.column || !size ? 1 : 0), selectedText: doc.getText(range) });
    });
  }
  async function editorRequest(id: 'askEditor' | 'sendToTarget' | 'addToContextBasket') {
    // Without an editor the question is typed in the chat, which then sends the editor context along.
    if (id === 'askEditor' && !vscode.window.activeTextEditor) return capture().run('includeEditorContext');
    const editor = active(id === 'addToContextBasket' ? t('no saved file.', '저장된 파일이 없어요.') : selectAgain().message, id !== 'addToContextBasket');
    const request = capture(editor);
    if (id === 'askEditor') return ask('caret', request, () => editorScope(host, editor), editor);
    const { chosen: _, ...scope } = await editorScope(host, editor);
    if (id === 'addToContextBasket') {
      return request.run('addContextFiles', { requestFiles: scope.requestFiles ?? [{ path: editor.document.uri.fsPath }] });
    }
    const recipient = await chooseRecipient();
    if (recipient) await request.run('editorRequest', { ...scope, ...recipient });
  }
  /** Shortcuts carry no items, and no API exposes the Explorer selection. VS Code's own "Copy Path" does; the clipboard is put back. */
  async function explorerUris() {
    await host.ensureReady();
    await host.call('host/clipboard', { action: 'save' });
    try {
      await vscode.env.clipboard.writeText('');
      await vscode.commands.executeCommand('copyFilePath');
      return (await vscode.env.clipboard.readText()).split(/\r?\n/).filter(localPath).map(path => vscode.Uri.file(path));
    } finally { await host.call('host/clipboard', { action: 'restore' }); }
  }
  /** Solution and project files stand for all their members, the workspace folder for the whole workspace. */
  async function explorerTargets(paths: string[], folders: Set<string>): Promise<WorkTarget[]> {
    const mayBeProject = paths.some(path => !folders.has(path) && !/\.slnx?$/i.test(path));
    const projects = new Set(mayBeProject ? (await projectFiles(vscode.Uri.file(workspace.root))).map(p => p.path.toLowerCase()) : []);
    return paths.map(path => {
      // The host knows a folder that stands for the whole workspace by its trailing separator.
      if (folders.has(path)) return samePath(path, workspace.root) ? { path: path.replace(/\\?$/, '\\'), kind: 'solution' } : { path, kind: 'folder' };
      if (/\.slnx?$/i.test(path)) return { path, kind: 'solution' };
      return projects.has(path.toLowerCase()) ? { path, kind: 'project' } : { path };
    });
  }
  function fileRequest(id: string) {
    register(id, async (uri, uris) => {
      if (id === 'addToContextBasket' && uri === undefined && uris === undefined) return editorRequest(id);
      if (workspace.notice) throw new Error(workspace.notice);
      const request = capture();
      const { paths, folders } = await explorerSelection(workspace, uri, uri || uris ? uris : await explorerUris());
      if (!paths.length) throw new Error(t('select a saved solution, project, file or physical folder.', '저장된 솔루션·프로젝트·파일 또는 실제 폴더를 선택하세요.'));
      if (paths.length > 500) throw new Error(t('Choose 1–500 files or folders.', '파일 또는 폴더를 1~500개 선택하세요.'));
      if (id === 'copyExplorerPaths' || id === 'insertExplorerPaths') return request.run(id, { paths });
      if (id === 'askExplorer') return ask('pointer', request, async () => ({ requestFiles: await explorerTargets(paths, folders) }));
      const requestFiles = await explorerTargets(paths, folders);
      if (id === 'addToContextBasket') return request.run('addContextFiles', { requestFiles });
      const recipient = id === 'explorerTarget' ? await chooseRecipient() : {};
      if (recipient) await request.run('requestFiles', { requestFiles, ...recipient });
    });
  }
  for (const id of ['askEditor', 'sendToTarget'] as const) register(id, () => editorRequest(id));
  register('addEditorToContextBasket', () => editorRequest('addToContextBasket'));
  context.subscriptions.push(registerCommand('pomp.requestEditorFile', async (focus?: unknown) => {
    const missing = t('select a saved solution, project, file or physical folder.', '저장된 솔루션·프로젝트·파일 또는 실제 폴더를 선택하세요.');
    // Pressed outside the editor and the Explorer: the last editor is not what the user points at.
    if (focus === 'elsewhere') throw new Error(missing);
    const editor = active(missing, false, true);
    return capture(editor).run('requestFiles', { requestFiles: [{ path: editor.document.uri.fsPath }] });
  }));
  for (const id of ['askExplorer', 'explorerTarget', 'requestFiles', 'copyExplorerPaths', 'insertExplorerPaths', 'addToContextBasket']) fileRequest(id);
  registerWorkTree(context, host, chat, async (action, requestFiles, check) => {
    const request = capture(undefined, check);
    if (action === 'ask') return ask('pointer', request, () => ({ requestFiles }));
    const command = action === 'append' ? 'addContextFiles' : action === 'reference' ? 'addReferences' : 'requestFiles';
    const impact = { text: t('Analyze the impact of this selection. Cite the affected code. Do not edit.', '선택한 코드의 영향을 근거와 함께 분석해 줘. 코드는 변경하지 마.'), readOnly: true, send: true };
    await request.run(command, { requestFiles, ...action === 'impact' && impact });
  }, getSession);
}
