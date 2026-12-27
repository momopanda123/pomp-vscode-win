import * as vscode from 'vscode';
import { basename } from 'node:path';
import type { HostClient } from '../rpc/hostClient';
import type { ChatViewProvider } from '../webview/chatViewProvider';
import { registerCommand } from '../status';
import { t } from '../language';
import { documentSymbols, ownsWorkUri, symbolLabel, symbolTarget, type SymbolNode, type SymbolOutline } from '../adapters/symbolAdapter';
import { checkWorkTargets } from '../adapters/workTargets';
import { captureWorkGuard, invalidateWorkSelections, partialResults, scopeLines,
  type WorkAction, type WorkDispatch, type WorkGuard } from './workSelection';
import { browseRelatedCode } from './relatedCode';

/** By vscode.SymbolKind. */
const kinds: readonly (readonly [string, string])[] = [
  ['File', '파일'], ['Module', '모듈'], ['Namespace', '네임스페이스'], ['Package', '패키지'], ['Class', '클래스'], ['Method', '메서드'],
  ['Property', '속성'], ['Field', '필드'], ['Constructor', '생성자'], ['Enum', '열거형'], ['Interface', '인터페이스'], ['Function', '함수'],
  ['Variable', '변수'], ['Constant', '상수'], ['String', '문자열'], ['Number', '숫자'], ['Boolean', '논리값'], ['Array', '배열'], ['Object', '객체'],
  ['Key', '키'], ['Null', '널'], ['Enum member', '열거형 멤버'], ['Struct', '구조체'], ['Event', '이벤트'], ['Operator', '연산자'],
  ['Type parameter', '형식 매개변수'],
];
const treeCommands: readonly [string, WorkAction][] = [['treeSet', 'set'], ['treeAdd', 'append'], ['treeReference', 'reference'],
  ['treeAsk', 'ask']];
const revealId = 'pomp.workTree.reveal';

const stale = () => new Error(t('select the target again.', '작업 대상을 다시 선택하세요.'));

function kindName(kind: vscode.SymbolKind) {
  return t(...kinds[kind]);
}

function providerMessage(status: 'ok' | 'unavailable' | 'timeout' | 'failed' | 'cancelled') {
  switch (status) {
    case 'timeout': return t('POMP: Symbol lookup timed out.', 'POMP: 심벌 조회 시간이 초과되었습니다.');
    case 'failed': return t('POMP: Symbol lookup failed.', 'POMP: 심벌 조회에 실패했습니다.');
    case 'cancelled': return t('POMP: Symbol lookup cancelled.', 'POMP: 심벌 조회를 취소했습니다.');
    default: return t('POMP: No document symbols available.', 'POMP: 사용할 수 있는 문서 심벌이 없습니다.');
  }
}

export function registerWorkTree(context: vscode.ExtensionContext, host: HostClient, chat: ChatViewProvider, dispatch: WorkDispatch, getSession: () => string): void {
  const { workspace } = host;
  const changed = new vscode.EventEmitter<SymbolNode | undefined>();
  let pin: vscode.TextDocument | undefined;
  let outline: SymbolOutline | undefined;
  let guard: WorkGuard | undefined;
  let filter = '', sort: 'source' | 'name' | 'kind' = 'source';
  let active: SymbolNode | undefined;
  let request = 0;
  let timer: NodeJS.Timeout | undefined;
  let lookup: vscode.CancellationTokenSource | undefined;
  const filtered = new Set<SymbolNode>();
  const matches = new Set<SymbolNode>();
  const checked = new Set<SymbolNode>();
  const duplicates = new Set<SymbolNode>();
  const selectable = (node: SymbolNode) => !filter || matches.has(node);
  const title = () => t('Work targets', '작업 대상');
  const data: vscode.TreeDataProvider<SymbolNode> = {
    onDidChangeTreeData: changed.event,
    getParent: node => node.parent,
    getChildren(node) {
      const children = node?.children ?? outline?.roots ?? [];
      const visible = filter ? children.filter(child => filtered.has(child)) : [...children];
      if (visible.length > 1) {
        const labels = new Map<string, SymbolNode>();
        for (const child of visible) {
          const key = symbolLabel(child).toLowerCase(), prior = labels.get(key);
          if (prior) { duplicates.add(prior); duplicates.add(child); }
          else labels.set(key, child);
        }
      }
      const offsets = (a: SymbolNode, b: SymbolNode) => a.range.start.compareTo(b.range.start) || a.range.end.compareTo(b.range.end);
      return visible.sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name) || offsets(a, b) :
        sort === 'kind' ? kindName(a.kind).localeCompare(kindName(b.kind)) || a.name.localeCompare(b.name) || offsets(a, b) : offsets(a, b));
    },
    getTreeItem(node) {
      const name = symbolLabel(node);
      const item = new vscode.TreeItem(active === node ? { label: name, highlights: [[0, name.length]] } : name,
        node.children.some(child => !filter || filtered.has(child)) ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None);
      const path = outline?.doc.uri.fsPath, start = node.range.start;
      const distinct = duplicates.has(node);
      item.description = distinct ? `· ${path}:${start.line + 1}:${start.character + 1}` : scopeLines(node.range);
      item.tooltip = [`${name}${distinct ? ' ' : '   '}${item.description}`, active === node && t('Current location', '현재 위치'),
        kindName(node.kind), path].filter(Boolean).join('\n');
      item.accessibilityInformation = { label: item.tooltip };
      item.id = `${outline?.doc.uri.toString()}#${outline?.version}:${node.ordinal}`;
      if (selectable(node)) {
        item.contextValue = 'workTree.symbol';
        item.checkboxState = { state: checked.has(node) ? vscode.TreeItemCheckboxState.Checked : vscode.TreeItemCheckboxState.Unchecked,
          accessibilityInformation: item.accessibilityInformation, tooltip: item.tooltip };
        item.command = { command: revealId, title: t('Go to Declaration', '선언으로 이동'), arguments: [node] };
      }
      return item;
    }
  };
  const view = vscode.window.createTreeView('pomp.workTree', {
    treeDataProvider: data, canSelectMany: true, showCollapseAll: true, manageCheckboxStateManually: true
  });
  view.title = title();

  function updateBadge() {
    view.badge = checked.size ? { value: checked.size, tooltip: `${title()}: ${checked.size}` } : undefined;
  }

  function updateFilter() {
    duplicates.clear();
    matches.clear();
    filtered.clear();
    if (filter) for (const node of outline?.items ?? []) {
      if (!`${symbolLabel(node)} ${kindName(node.kind)} ${vscode.SymbolKind[node.kind]}`.toLowerCase().includes(filter)) continue;
      matches.add(node);
      for (let item: SymbolNode | undefined = node; item && !filtered.has(item); item = item.parent) filtered.add(item);
    }
    if (outline?.items.length) view.message = filter && !matches.size ? t('No matching work targets.', '일치하는 작업 대상이 없습니다.') :
      outline.complete ? undefined : partialResults();
  }

  function highlight(editor = vscode.window.activeTextEditor, notify = true) {
    let nearest: SymbolNode | undefined;
    if (outline && guard?.current() && editor?.document === outline.doc) {
      const caret = editor.selection.active;
      for (const node of outline.items) {
        if (node.range.contains(caret) && !node.range.end.isEqual(caret) && (!nearest || nearest.range.contains(node.range))) nearest = node;
      }
    }
    if (nearest !== active) {
      const old = active;
      active = nearest;
      if (notify && old) changed.fire(old);
      if (notify && active) changed.fire(active);
    }
    if (nearest && view.visible && !view.selection.length && (!filter || filtered.has(nearest))) {
      void Promise.resolve(view.reveal(nearest, { select: false, focus: false })).catch(() => {});
    }
  }

  function invalidate(delay = 0) {
    const id = ++request;
    clearTimeout(timer);
    lookup?.cancel();
    lookup?.dispose();
    lookup = undefined;
    outline = guard = active = undefined;
    checked.clear();
    updateBadge();
    updateFilter();
    view.description = view.message = undefined;
    if (!view.visible) return;
    changed.fire(undefined);
    timer = setTimeout(async () => {
      if (id !== request) return;
      const doc = pin ?? vscode.window.activeTextEditor?.document;
      if (!doc || doc.isClosed || !ownsWorkUri(workspace, doc.uri)) {
        view.message = workspace.available ? t('Open a file in the POMP workspace.', 'POMP 작업 영역의 파일을 여세요.') : workspace.notice;
        return;
      }
      const scope = captureWorkGuard(host, getSession);
      scope.watch(doc);
      const token = lookup = new vscode.CancellationTokenSource();
      try {
        const result = await documentSymbols(doc, { token: token.token, current: () => id === request && scope.current() });
        if (id !== request || !scope.current() || result.status === 'cancelled') return;
        outline = result.outline;
        guard = scope;
        view.description = `${pin ? '$(pin) ' : ''}${basename(doc.uri.fsPath)}`;
        if (!outline.items.length) view.message = providerMessage(result.status);
        updateFilter();
        changed.fire(undefined);
        highlight(undefined, false);
      } finally {
        if (lookup === token) { lookup = undefined; token.dispose(); }
      }
    }, delay);
  }

  const command = <T extends unknown[]>(id: string, run: (...args: T) => unknown) =>
    registerCommand(`pomp.${id}`, async (...args: T) => {
      try { return await run(...args); }
      catch (error) { throw error instanceof vscode.CancellationError ? stale() : error; }
    });

  function treeSelection(clicked?: SymbolNode, selection?: SymbolNode[], single = false) {
    if (!outline || !guard) throw stale();
    guard.check();
    if (clicked && !selectable(clicked)) throw stale();
    // Checks are ordered independently of keyboard focus and survive filtering. A checked
    // row acts on the whole checked set; navigation always uses just the clicked row.
    const selected = selection?.length ? selection : view.selection;
    const chosen = single && clicked ? [clicked] : (clicked ? checked.has(clicked) : checked.size > 0) ? [...checked] :
      clicked && !selected.includes(clicked) ? [clicked] : filter ? selected.filter(selectable) : selected;
    if (!chosen.length || chosen.some(node => outline?.items[node.ordinal] !== node)) throw stale();
    return { state: outline, chosen, scope: guard };
  }

  context.subscriptions.push(view, chat.opensWith(view), changed, new vscode.Disposable(() => { clearTimeout(timer); lookup?.cancel(); lookup?.dispose(); }),
    workspace.onChange(() => { pin = undefined; invalidate(); }),
    host.onStateChanged(() => invalidate()),
    vscode.extensions.onDidChange(() => invalidate()),
    vscode.workspace.onDidChangeConfiguration(e => {
      const language = e.affectsConfiguration('pomp.language');
      if (language) view.title = title();
      if (e.affectsConfiguration('files.associations') || language && !outline?.items.length) invalidate();
      else if (language) { updateBadge(); updateFilter(); changed.fire(undefined); }
    }),
    view.onDidChangeCheckboxState(({ items }) => {
      if (!guard?.current()) return;
      for (const [node, state] of items) {
        if (outline?.items[node.ordinal] !== node || !selectable(node)) continue;
        if (state === vscode.TreeItemCheckboxState.Checked) checked.add(node);
        else checked.delete(node);
        changed.fire(node);
      }
      updateBadge();
    }),
    view.onDidChangeVisibility(() => invalidate()),
    vscode.window.onDidChangeActiveTextEditor(editor => {
      if (pin || editor && editor.document === outline?.doc && guard?.current()) highlight(editor);
      else invalidate();
    }),
    vscode.window.onDidChangeTextEditorSelection(e => { if (e.textEditor === vscode.window.activeTextEditor) highlight(e.textEditor); }),
    vscode.workspace.onDidChangeTextDocument(e => { if (e.document === (pin ?? vscode.window.activeTextEditor?.document)) invalidate(180); }),
    vscode.workspace.onDidCloseTextDocument(doc => { if (pin === doc) pin = undefined; if (outline?.doc === doc) invalidate(); }),
    command('treeRefresh', () => { invalidateWorkSelections(host); invalidate(); }),
    command('treePin', () => {
      const doc = vscode.window.activeTextEditor?.document;
      if (!pin && (!doc || !ownsWorkUri(workspace, doc.uri))) throw stale();
      pin = pin ? undefined : doc;
      invalidate();
    }),
    command('treeFilter', async () => {
      const scope = captureWorkGuard(host, getSession);
      const value = await vscode.window.showInputBox({ title: t('POMP: Filter by Name or Kind', 'POMP: 이름 또는 종류로 필터링'), value: filter });
      scope.check();
      if (value === undefined) return;
      filter = value.trim().toLowerCase(); updateFilter(); changed.fire(undefined);
    }),
    command('treeSort', async () => {
      const scope = captureWorkGuard(host, getSession);
      const options = [{ label: t('Declaration Order', '선언 순서'), sort: 'source' }, { label: t('Name', '이름'), sort: 'name' },
        { label: t('Kind', '종류'), sort: 'kind' }] as const;
      const chosen = await vscode.window.showQuickPick([...options], { title: t('POMP: Sort Work Targets', 'POMP: 작업 대상 정렬') });
      scope.check();
      if (chosen) { sort = chosen.sort; changed.fire(undefined); }
    }),
    command('workTree.reveal', async (node: SymbolNode) => {
      const { state, scope } = treeSelection(node, undefined, true);
      scope.path(state.doc.uri);
      await vscode.window.showTextDocument(state.doc, { selection: node.nameRange, preview: true });
      scope.check();
    }),
    command('relatedCode', async (input?: SymbolNode | vscode.Uri) => {
      if (input && !(input instanceof vscode.Uri)) {
        const { state, scope, chosen } = treeSelection(input, undefined, true);
        const node = chosen[0];
        return browseRelatedCode(host, dispatch, scope, { doc: state.doc, position: node.nameRange.start,
          target: () => symbolTarget(state, node) });
      }
      return browseRelatedCode(host, dispatch, captureWorkGuard(host, getSession), input);
    }),
    ...treeCommands.map(([id, action]) => command(id, async (node?: SymbolNode, selection?: SymbolNode[]) => {
      const { state, chosen, scope } = treeSelection(node, selection);
      scope.path(state.doc.uri);
      const targets = chosen.map(item => symbolTarget(state, item));
      checkWorkTargets(workspace.root, targets);
      await dispatch(action, targets, scope.check);
    })));
  if (view.visible) invalidate();
}
