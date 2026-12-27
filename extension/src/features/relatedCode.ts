import * as vscode from 'vscode';
import { basename, relative } from 'node:path';
import { RequestTimeout, type HostClient } from '../rpc/hostClient';
import { showStatus } from '../status';
import { t } from '../language';
import { memberTarget, ownsSymbolUri, symbolPositionKey, workspaceSymbols } from '../adapters/symbolAdapter';
import { runProvider, unseenRelations, type ProviderResult } from '../adapters/workProvider';
import { checkWorkTargets, workRange, type WorkTarget } from '../adapters/workTargets';
import { partialResults, requestScopeLabel, scopeLines, type WorkDispatch, type WorkGuard } from './workSelection';

interface Anchor { doc: vscode.TextDocument; position: vscode.Position; target(): WorkTarget | Promise<WorkTarget> }
interface Place { uri: vscode.Uri; range: vscode.Range; selection?: vscode.Range; name?: string; evidence?: 'test-file-reference' | 'test-estimate' }
interface Edge extends Place { item: vscode.CallHierarchyItem | vscode.TypeHierarchyItem }
interface ProjectLink { path: string; evidence: 'project-reference' | 'test-reference' | 'test-estimate' }
interface ProjectLinks { links: ProjectLink[]; incomplete: boolean }
interface Choice extends vscode.QuickPickItem { select: vscode.Uri | Place }
type RelationResult = ProviderResult<Place> & { roots?: string[]; partial?: boolean };
const relatedRequests = new WeakMap<HostClient, number>();
const locationCommands = {
  definition: 'vscode.executeDefinitionProvider', declaration: 'vscode.executeDeclarationProvider',
  typeDefinition: 'vscode.executeTypeDefinitionProvider', references: 'vscode.executeReferenceProvider', implementation: 'vscode.executeImplementationProvider',
};
const hierarchyCommands = { callers: 'vscode.provideIncomingCalls', callees: 'vscode.provideOutgoingCalls',
  parents: 'vscode.provideSupertypes', children: 'vscode.provideSubtypes' };
type Locations = keyof typeof locationCommands;
type Hierarchy = keyof typeof hierarchyCommands;
type Direction = Locations | Hierarchy | 'tests' | 'dependencies' | 'impact';
const sourceRelations: readonly [Direction, string, string][] = [
  ['definition', 'Definition', '정의'], ['references', 'Reference', '참조'], ['implementation', 'Implementations', '구현'],
  ['callers', 'Incoming Calls', '호출하는 코드'], ['callees', 'Outgoing Calls', '호출되는 코드'],
  ['parents', 'Supertypes', '상위 형식'], ['children', 'Subtypes', '하위 형식'], ['tests', 'Related Tests', '관련 테스트'],
  ['declaration', 'Declaration', '선언'], ['typeDefinition', 'Type Definitions', '형식 정의'],
  ['impact', 'Analyze Impact (Read-only)', '영향 분석 (읽기 전용)']
];
const projectRelations: typeof sourceRelations = [['dependencies', 'Declared Project References', '선언된 프로젝트 참조'],
  ['tests', 'Related Test Projects', '관련 테스트 프로젝트'], sourceRelations[sourceRelations.length - 1]];
const title = () => t('POMP: Find Related Code', 'POMP: 관련 코드 찾기');
const projectFile = /\.(?:cs|vb|fs)proj$/i;
const stale = () => new vscode.CancellationError();
const testLike = /(?:^|[./_\\-])(?:tests?|specs?|__tests__)(?:[./_\\-]|$)|(?:Tests?|Specs?)\.[^.\\/]+$/i;

function relationKey(place: Place) {
  return symbolPositionKey(place.uri, (place.selection ?? place.range).start);
}

async function locate(context: Anchor, direction: Locations, token: vscode.CancellationToken, current: () => boolean): Promise<ProviderResult<Place>> {
  const result = await runProvider(() => vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
    locationCommands[direction], context.doc.uri, context.position), { token, current, emptyIsAmbiguous: true });
  if (result.status !== 'ok') return result;
  const places: Place[] = [];
  for (const location of result.value) {
    if ('targetUri' in location && location.targetRange) {
      places.push({ uri: location.targetUri, range: location.targetRange,
        selection: location.targetSelectionRange && location.targetRange.contains(location.targetSelectionRange) ? location.targetSelectionRange : undefined });
    } else if ('uri' in location && location.uri && location.range) {
      places.push({ uri: location.uri, range: location.range });
    }
  }
  return { status: 'ok', value: places };
}

async function hierarchy(context: Anchor, direction: Hierarchy, parent: Edge | undefined,
  token: vscode.CancellationToken, current: () => boolean): Promise<RelationResult> {
  const calls = direction === 'callees' || direction === 'callers';
  let roots: (vscode.CallHierarchyItem | vscode.TypeHierarchyItem)[];
  if (parent) roots = [parent.item];
  else {
    const initial = await runProvider(() => vscode.commands.executeCommand<(vscode.CallHierarchyItem | vscode.TypeHierarchyItem)[]>(
      calls ? 'vscode.prepareCallHierarchy' : 'vscode.prepareTypeHierarchy', context.doc.uri, context.position),
    { token, current, emptyIsAmbiguous: true });
    if (initial.status !== 'ok') return initial;
    roots = initial.value;
  }
  // A hierarchy item is opaque to POMP; preserve the exact object returned by prepare/provide.
  const results = await Promise.all(roots.slice(0, 10).map(item => runProvider(() => vscode.commands.executeCommand<
    (vscode.CallHierarchyIncomingCall | vscode.CallHierarchyOutgoingCall | vscode.TypeHierarchyItem)[]>(
    hierarchyCommands[direction], item), { token, current })));
  const edges: Edge[] = [];
  let successful = false;
  for (const result of results) {
    if (result.status !== 'ok') continue;
    successful = true;
    for (const entry of result.value) {
      const item = 'from' in entry ? entry.from : 'to' in entry ? entry.to : entry;
      if (item.uri && item.range && item.selectionRange) edges.push({ uri: item.uri, range: item.range,
        selection: item.range.contains(item.selectionRange) ? item.selectionRange : undefined, name: item.name, item });
    }
  }
  if (!successful) return results.find(result => result.status !== 'ok') ?? { status: 'unavailable' };
  return { status: 'ok', value: edges, roots: parent ? undefined : roots.map(root => symbolPositionKey(root.uri, root.selectionRange.start)),
    partial: roots.length > 10 || results.some(result => result.status !== 'ok') };
}

async function relatedTests(host: HostClient, context: Anchor, token: vscode.CancellationToken, current: () => boolean): Promise<ProviderResult<Place>> {
  const references = await locate(context, 'references', token, current);
  if (!current() || token.isCancellationRequested || references.status === 'cancelled') return { status: 'cancelled' };
  const testReferences: Place[] = [];
  if (references.status === 'ok') for (const place of references.value) {
    if (testLike.test(place.uri.path) && !(place.uri.toString() === context.doc.uri.toString() && place.range.contains(context.position))) {
      testReferences.push({ ...place, evidence: 'test-file-reference' });
    }
  }
  const word = context.doc.getWordRangeAtPosition(context.position);
  const name = word && context.doc.getText(word);
  if (!name) return references.status === 'ok' ? { status: 'ok', value: testReferences } : references;
  // VS Code does not expose other extensions' TestControllers. A test-like filename or name is only a candidate.
  const candidates = await workspaceSymbols(host.workspace, `${name}Test`, { token, current });
  if (candidates.status === 'ok') for (const candidate of candidates.value) {
    if (!candidate.name.toLowerCase().includes(name.toLowerCase()) || !testLike.test(candidate.location.uri.path)) continue;
    testReferences.push({ uri: candidate.location.uri, range: candidate.location.range, name: candidate.name, evidence: 'test-estimate' });
  }
  if (testReferences.length) return { status: 'ok', value: testReferences };
  // A completed reference lookup alone does not prove that there are no related tests.
  return references.status === 'timeout' || references.status === 'failed' ? references : { status: 'unavailable' };
}

function evidenceLabel(evidence: Place['evidence'] | ProjectLink['evidence']) {
  switch (evidence) {
    case 'project-reference': return t('Declared ProjectReference (not evaluated)', '선언된 ProjectReference (빌드 평가 안 함)');
    case 'test-reference': return t('Declared test-project reference', '선언된 테스트 프로젝트 참조');
    case 'test-file-reference': return t('Confirmed code reference; test-like filename', '확인된 코드 참조 · 테스트 파일명으로 추정');
    case 'test-estimate': return t('Test candidate', '테스트 후보');
    default: return undefined;
  }
}

function notify(status: ProviderResult<Place>['status'], hasResults: boolean, isProject = false) {
  let text: string | undefined;
  if (status === 'timeout') text = t('Lookup timed out', '조회 시간 초과');
  else if (status === 'failed') text = t('Related code lookup failed.', '관련 코드 조회에 실패했습니다.');
  else if (status === 'unavailable') text = t('No provider result; this API cannot confirm there are no matches.', '제공자 결과가 없어 관련 항목이 없는지 확인할 수 없습니다.');
  else if (status === 'ok' && !hasResults) text = isProject ? t('No matching declared links.', '일치하는 선언 연결이 없습니다.') :
    t('No related locations in the POMP workspace.', 'POMP 작업 영역의 관련 위치가 없습니다.');
  if (text) showStatus(`POMP: ${text}`);
}

export async function browseRelatedCode(host: HostClient, dispatch: WorkDispatch, scope: WorkGuard, input?: Anchor | vscode.Uri) {
  scope.check();
  const request = (relatedRequests.get(host) ?? 0) + 1;
  relatedRequests.set(host, request);
  let project: vscode.Uri | undefined;
  let anchor: Anchor | undefined;
  let editorGuard: (() => boolean) | undefined;
  if (!input) {
    const editor = vscode.window.activeTextEditor;
    if (editor && projectFile.test(editor.document.uri.fsPath)) {
      input = editor.document.uri;
      editorGuard = () => vscode.window.activeTextEditor === editor;
    }
  }
  if (input instanceof vscode.Uri) {
    if (!projectFile.test(scope.path(input))) return;
    project = input;
    const key = input.toString();
    const open = vscode.workspace.textDocuments.find(doc => !doc.isClosed && doc.uri.toString() === key);
    if (open) scope.watch(open);
  } else if (input) {
    anchor = input;
    scope.path(anchor.doc.uri);
    scope.watch(anchor.doc);
  } else {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.selections.length !== 1) throw stale();
    const { document: doc, selection } = editor;
    scope.path(doc.uri);
    scope.watch(doc);
    editorGuard = () => vscode.window.activeTextEditor === editor && editor.selections.length === 1 && editor.selection.isEqual(selection);
    anchor = { doc, position: selection.active, async target() {
      if (!selection.isEmpty) return { path: doc.uri.fsPath, kind: 'range', range: workRange(doc, selection, t('Selection', '선택 영역')) };
      const member = await memberTarget(doc, selection.active);
      if (member) return member.target;
      const range = doc.getWordRangeAtPosition(selection.active);
      if (range?.isEmpty !== false) throw new Error(t('Select code before analyzing impact.', '영향을 분석할 코드를 선택하세요.'));
      return { path: doc.uri.fsPath, kind: 'range', range: workRange(doc, range, doc.getText(range).slice(0, 512)) };
    } };
  }
  const current = () => scope.current() && editorGuard?.() !== false && relatedRequests.get(host) === request;
  const check = () => { if (!current()) throw stale(); };
  const options = (project ? projectRelations : sourceRelations).map(([direction, en, ko]) => ({ label: t(en, ko), direction }));
  const category = await vscode.window.showQuickPick(options, { title: title() });
  check();
  if (!category) return;
  const { direction } = category;
  if (direction === 'impact') {
    const target: WorkTarget = project ? { path: scope.path(project), kind: 'project' } : await anchor!.target();
    check();
    checkWorkTargets(host.workspace.root, [target]);
    // Never run impact as a fallback for a provider or when a result is merely selected.
    editorGuard = undefined;
    await dispatch('impact', [target], check);
    return;
  }

  const ancestors = new Set<string>();
  const workspace = host.workspace;
  if (anchor && direction in hierarchyCommands) ancestors.add(symbolPositionKey(anchor.doc.uri, anchor.position));
  let from: Edge | undefined;
  for (let depth = 0; depth < 16; depth++) {
    const open = new Map(vscode.workspace.textDocuments.map(doc => [doc.uri.toString(), { doc, version: doc.version, language: doc.languageId }]));
    const projectNode = project;
    const reply = await vscode.window.withProgress<ProjectLinks | RelationResult | undefined>({ location: vscode.ProgressLocation.Notification, title: `POMP: ${category.label}`,
      cancellable: true }, async (_, token) => {
      if (projectNode) {
        try {
          const value = await host.call<ProjectLinks>('host/projectRelations', { path: scope.path(projectNode), direction }, token, 5000);
          return token.isCancellationRequested ? undefined : value;
        } catch (error) {
          if (!current() || token.isCancellationRequested || error instanceof vscode.CancellationError) return;
          notify(error instanceof RequestTimeout ? 'timeout' : 'failed', false);
          return;
        }
      }
      if (direction in hierarchyCommands) return hierarchy(anchor!, direction as Hierarchy, from, token, current);
      if (direction === 'tests') return relatedTests(host, anchor!, token, current);
      return locate(anchor!, direction as Locations, token, current);
    });
    check();
    if (!reply) return;
    let choices: Choice[], incomplete = false;
    if ('links' in reply) {
      incomplete = reply.incomplete;
      if (projectNode) ancestors.add(projectNode.fsPath.toLowerCase());
      const projects = reply.links.map(link => ({ ...link, uri: vscode.Uri.file(link.path) }));
      choices = unseenRelations(projects.filter(link => ownsSymbolUri(workspace, link.uri)), ancestors, link => link.path.toLowerCase())
        .map(link => ({ label: (link.evidence === 'test-estimate' ? t('Estimated · ', '추정 · ') : '') + basename(link.path),
          detail: relative(workspace.root, link.path), description: evidenceLabel(link.evidence), select: link.uri }));
    } else {
      if (reply.status !== 'ok') { notify(reply.status, false); return; }
      if (reply.roots) for (const root of reply.roots) ancestors.add(root);
      const allowed = reply.value.filter(place => ownsSymbolUri(workspace, place.uri));
      const places = unseenRelations(allowed, ancestors, relationKey);
      incomplete = places.length > 100 || allowed.length !== reply.value.length || !!reply.partial;
      choices = places.slice(0, 100).map(place => {
        const path = place.uri.fsPath, start = (place.selection ?? place.range).start;
        const location = scopeLines(place.range, path);
        return { label: (place.evidence === 'test-estimate' ? t('Estimated · ', '추정 · ') : '') + (place.name || location),
          description: [place.name && location, evidenceLabel(place.evidence)].filter(Boolean).join(' · '),
          detail: `${relative(workspace.root, path)}:${start.line + 1}:${start.character + 1}`, select: place };
      });
    }
    if (!choices.length) {
      if (incomplete) showStatus(t('POMP: No usable results; coverage is partial.', 'POMP: 사용할 결과가 없으며 일부만 확인했습니다.'));
      else notify('ok', false, !!projectNode);
      return;
    }
    const selected = await vscode.window.showQuickPick(choices, { title: incomplete ? `${category.label} — ${partialResults()}` : category.label,
      canPickMany: true, matchOnDescription: true, matchOnDetail: true });
    check();
    if (!selected?.length) return;
    const choicesAfter = [
      { label: projectNode ? t('Reference Path in POMP', 'POMP에 경로 참조 삽입') :
        t('Reference Code in POMP', 'POMP에 코드 참조 삽입'), action: 'reference' },
      { label: requestScopeLabel(), action: 'set' },
      { label: t('Go to Location', '위치로 이동'), action: 'navigate' }
    ];
    const first = selected[0].select;
    if (selected.length === 1 && direction in hierarchyCommands && 'item' in first && depth < 15) {
      choicesAfter.push({ label: t('Expand in This Direction', '같은 방향으로 펼치기'), action: 'expand' });
    }
    if (selected.length === 1 && first instanceof vscode.Uri && direction === 'dependencies' && depth < 15) {
      choicesAfter.push({ label: t('Show This Project’s References', '이 프로젝트의 참조 보기'), action: 'expand' });
    }
    const action = await vscode.window.showQuickPick(choicesAfter, { title: title() });
    check();
    if (!action) return;
    if (action.action === 'expand' && first instanceof vscode.Uri) {
      scope.path(first);
      const state = open.get(first.toString());
      if (state) scope.watch(state.doc, state.version, state.language);
      project = first;
      continue;
    }
    if (action.action === 'expand' && 'item' in first) {
      const edge = first as Edge;
      scope.path(edge.uri);
      const state = open.get(edge.uri.toString());
      if (state) scope.watch(state.doc, state.version, state.language);
      ancestors.add(relationKey(edge));
      from = edge;
      continue;
    }
    const targets: WorkTarget[] = [];
    for (const row of action.action === 'navigate' ? selected.slice(0, 1) : selected) {
      const place = row.select instanceof vscode.Uri ? undefined : row.select;
      const uri = row.select instanceof vscode.Uri ? row.select : row.select.uri;
      const path = scope.path(uri), state = open.get(uri.toString());
      if (state) scope.watch(state.doc, state.version, state.language);
      if (!place && action.action !== 'navigate') {
        targets.push(action.action === 'set' ? { path, kind: 'project' } : { path });
        continue;
      }
      const doc = state?.doc ?? await vscode.workspace.openTextDocument(uri);
      check();
      scope.path(uri);
      scope.watch(doc);
      let range = place?.range;
      if (range && !doc.validateRange(range).isEqual(range)) throw stale();
      if (action.action === 'navigate') {
        editorGuard = undefined; // This explicitly requested navigation intentionally changes the active editor/caret.
        await vscode.window.showTextDocument(doc, { selection: place?.selection ?? range, preview: true });
        check();
        return;
      }
      if (range?.isEmpty) range = doc.getWordRangeAtPosition(range.start);
      if (!range || !place) throw stale();
      const label = (place.name || basename(path)).replace(/[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu, ' ').trim().slice(0, 512);
      targets.push({ path, kind: 'range', range: workRange(doc, range, label || basename(path)) });
    }
    check();
    checkWorkTargets(workspace.root, targets);
    editorGuard = undefined;
    if (action.action === 'set' || action.action === 'reference') await dispatch(action.action, targets, check);
    return;
  }
}
