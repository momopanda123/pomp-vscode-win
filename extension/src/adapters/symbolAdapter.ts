import * as vscode from 'vscode';
import { createHash } from 'node:crypto';
import { isAbsolute, relative } from 'node:path';
import type { HostClient } from '../rpc/hostClient';
import type { WorkspaceManager } from '../workspace/workspaceManager';
import { samePath } from '../workspace/paths';
import { projectFiles } from './workspaceAdapter';
import { logicalPosition, workRange, type WorkRange, type WorkTarget } from './workTargets';
import { declarationIdentity, findDeclarationNameSpan, innermostMember, type Declaration } from './symbolIdentity';
import { runProvider } from './workProvider';

export interface SymbolNode extends Declaration {
  readonly kind: vscode.SymbolKind;
  readonly detail?: string;
  readonly container?: string;
  readonly range: vscode.Range;
  readonly nameRange: vscode.Range;
  readonly parent?: SymbolNode;
  readonly children: readonly SymbolNode[];
  readonly ordinal: number;
}
export interface SymbolOutline {
  readonly doc: vscode.TextDocument;
  readonly version: number;
  readonly languageId: string;
  readonly roots: readonly SymbolNode[];
  readonly items: readonly SymbolNode[];
  readonly complete: boolean;
}
interface QueryOptions { token?: vscode.CancellationToken; current?: () => boolean; timeoutMs?: number }

const excluded = /(?:^|[\\/])(?:\.git|\.hg|\.svn|\.pomp|\.agents|\.vs|\.vscode|node_modules|bin|obj|\.ssh|\.aws|\.gnupg|\.env(?:\.[^\\/]*)?)(?:[\\/]|$)|(?:^|[\\/])(?:\.envrc|\.npmrc|\.pypirc|\.?netrc|\.git-credentials|id_(?:rsa|dsa|ecdsa|ed25519)|\.?credentials(?:\..+)?|secrets?(?:\..+)?|[^\\/]*\.(?:pem|key|pfx|p12|jks|keystore|env))$/i;
const unsafeLabel = /[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu;
const memberKinds = new Set([vscode.SymbolKind.Method, vscode.SymbolKind.Function, vscode.SymbolKind.Constructor,
  vscode.SymbolKind.Property, vscode.SymbolKind.Event, vscode.SymbolKind.Operator]);

export function ownsWorkUri(workspace: WorkspaceManager, uri: vscode.Uri, discovery = false) {
  if (!workspace.owns(uri) || discovery && excluded.test(relative(workspace.root, uri.fsPath))) return false;
  try {
    workspace.path(uri.fsPath, vscode.workspace.textDocuments.some(doc => !doc.isClosed && doc.uri.toString() === uri.toString()));
    return true;
  } catch {
    return false; // Foreign paths, symlinks escaping the root and disappearing documents are not work targets.
  }
}

export function ownsSymbolUri(workspace: WorkspaceManager, uri: vscode.Uri) {
  return ownsWorkUri(workspace, uri, true);
}

export function symbolLabel(node: SymbolNode) {
  return `${node.name}${node.detail && node.detail !== node.name ? ` ${node.detail}` : ''}`.replace(unsafeLabel, ' ').trim().slice(0, 512);
}

export function symbolPositionKey(uri: vscode.Uri, position: vscode.Position) {
  return `${uri.scheme === 'file' ? uri.fsPath.toLowerCase() : uri.toString()}:${position.line}:${position.character}`;
}

export async function documentSymbols(doc: vscode.TextDocument, options: QueryOptions = {}) {
  const { version, languageId } = doc;
  const current = () => !doc.isClosed && doc.version === version && doc.languageId === languageId && options.current?.() !== false;
  const result = await runProvider(() => vscode.commands.executeCommand<(vscode.DocumentSymbol | vscode.SymbolInformation)[]>(
    'vscode.executeDocumentSymbolProvider', doc.uri), { ...options, current, emptyIsAmbiguous: true });
  const outline: SymbolOutline = { doc, version, languageId, roots: [], items: [], complete: false };
  if (result.status !== 'ok' || !current()) return { status: current() ? result.status : 'cancelled', outline } as const;

  const items: SymbolNode[] = [];
  const candidates: (SymbolNode & { nameRange: vscode.Range; exact: boolean })[] = [];
  let complete = true;
  const visit = (symbols: readonly (vscode.DocumentSymbol | vscode.SymbolInformation)[], parent?: SymbolNode, depth = 0) => {
    const level: SymbolNode[] = [];
    for (const symbol of symbols) {
      if (items.length >= 4000 || depth >= 64) { complete = false; break; }
      const ranged = 'range' in symbol;
      if (!ranged && symbol.location.uri.toString() !== doc.uri.toString()) continue;
      const range = ranged ? symbol.range : symbol.location.range;
      const name = ranged ? symbol.selectionRange : range;
      if (!symbol.name?.replace(unsafeLabel, ' ').trim() || typeof vscode.SymbolKind[symbol.kind] !== 'string' ||
          !range || !name || range.isEmpty || !range.contains(name) ||
          !doc.validateRange(range).isEqual(range) || (parent && !parent.range.contains(range))) continue;
      // The API also returns legacy flat SymbolInformation converted to a DocumentSymbol with
      // selectionRange === range, sometimes nested by containment. Do not trust that as an owner or full member.
      const wholeRange = ranged && name.isEqual(range);
      const exact = ranged && !name.isEmpty && !wholeRange;
      const children: SymbolNode[] = [];
      const node = { name: symbol.name, kind: symbol.kind, range, nameRange: name,
        exact, parent, children, ordinal: items.length, detail: ranged ? symbol.detail : undefined,
        container: 'containerName' in symbol ? symbol.containerName : undefined };
      if (wholeRange) candidates.push(node);
      level.push(node);
      items.push(node);
      if (ranged && symbol.children?.length) children.push(...visit(symbol.children, node, depth + 1));
    }
    return level;
  };
  const roots = visit(result.value);
  if (candidates.length) {
    // TypeScript reuses the first overload's name span. VS Code substitutes the whole range
    // for later overloads. Only an independently exact sibling can corroborate the name.
    const key = (node: SymbolNode) => `${node.parent?.ordinal}:${node.kind}:${node.name}`;
    const exact = new Set<string>();
    for (const node of items) if (node.exact) exact.add(key(node));
    for (const node of candidates) {
      if (!exact.has(key(node))) continue;
      const span = findDeclarationNameSpan(doc.getText(node.range), node.name);
      if (!span) continue;
      const offset = doc.offsetAt(node.range.start);
      const nameRange = new vscode.Range(doc.positionAt(offset + span.start), doc.positionAt(offset + span.end));
      if (nameRange.isEmpty || !node.range.contains(nameRange) || nameRange.isEqual(node.range)) continue;
      node.nameRange = nameRange;
      node.exact = true;
    }
  }
  return { status: 'ok', outline: { doc, version, languageId, roots, items, complete } } as const;
}

export function symbolTarget(outline: SymbolOutline, item: SymbolNode): WorkTarget {
  const { doc } = outline;
  const range = workRange(doc, item.range, symbolLabel(item) || item.name.trim().slice(0, 512));
  if (!item.exact) return { path: doc.uri.fsPath, kind: 'range', range };
  range.symbolKind = vscode.SymbolKind[item.kind];
  const fingerprint = (peer: SymbolNode) => peer === item ? range.fingerprint : createHash('sha256').update(doc.getText(peer.range)).digest('hex');
  // A truncated outline could hide another owner or overload. Don't issue an ID.
  const identity = outline.complete && declarationIdentity(outline.items, item, fingerprint);
  if (identity) range.symbolId = createHash('sha256').update(doc.languageId).update('\0').update(identity).digest('hex');
  const start = logicalPosition(doc, item.nameRange.start), end = logicalPosition(doc, item.nameRange.end);
  if (start.line === end.line && end.column > start.column) {
    range.nameLine = start.line;
    range.nameColumn = start.column;
    range.nameLength = end.column - start.column;
  }
  return { path: doc.uri.fsPath, kind: 'symbol', range };
}

export async function memberTarget(doc: vscode.TextDocument, position: vscode.Position): Promise<{ target: WorkTarget; range: vscode.Range } | undefined> {
  if (doc.uri.scheme !== 'file' || doc.uri.authority || !vscode.workspace.isTrusted) return;
  const { status, outline } = await documentSymbols(doc, { timeoutMs: 1500 });
  if (status !== 'ok' || !outline.complete) return;
  const item = innermostMember(outline.items, node => node.exact && memberKinds.has(node.kind),
    node => node.range.contains(position) && !node.range.end.isEqual(position), (outer, inner) => outer.range.contains(inner.range));
  if (!item) return;
  const start = item.range.start, end = item.range.end;
  const first = doc.lineAt(start.line).text.charCodeAt(start.character);
  const last = doc.lineAt(end.line).text.charCodeAt(end.character - 1);
  // A malformed optional provider cannot turn the line fallback into a failed question.
  if (first >= 0xdc00 && first <= 0xdfff || last >= 0xd800 && last <= 0xdbff) return;
  return { target: symbolTarget(outline, item), range: item.range };
}

export async function workspaceSymbols(workspace: WorkspaceManager, query: string, options: QueryOptions & { limit?: number } = {}) {
  const result = await runProvider(() => vscode.commands.executeCommand<vscode.SymbolInformation[]>(
    'vscode.executeWorkspaceSymbolProvider', query), { ...options, emptyIsAmbiguous: true });
  if (result.status !== 'ok') return result;
  const matches: vscode.SymbolInformation[] = [];
  for (const hit of result.value) {
    if (!hit.location?.range || !ownsSymbolUri(workspace, hit.location.uri)) continue;
    matches.push(hit);
    if (matches.length === (options.limit ?? 100)) break;
  }
  return { status: 'ok', value: matches } as const;
}

interface SymbolLookup { query: string; limit: number }
interface SymbolRebind { path: string; fingerprint: string; ranges: WorkRange[] }

export function registerSymbols(host: HostClient): void {
  const { workspace } = host;
  function snapshot(token: vscode.CancellationToken) {
    const generation = workspace.generation, connection = host.generation;
    const current = () => !token.isCancellationRequested && workspace.available && generation === workspace.generation && connection === host.generation;
    return { token, current };
  }

  host.on('vscode/symbols.projects', async ({ limit }: { limit: number }, token) => {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return [];
    const guard = snapshot(token);
    const projects = await projectFiles(vscode.Uri.file(workspace.root), token, limit, true);
    if (!guard.current()) throw new vscode.CancellationError();
    return projects.map(project => project.path);
  });

  host.on('vscode/symbols.find', async ({ query, limit }: SymbolLookup, token) => {
    if (typeof query !== 'string' || !query.trim() || query.length > 2000 || !Number.isInteger(limit) || limit < 1 || limit > 501) return null;
    const guard = snapshot(token);
    const opening = new Map(vscode.workspace.textDocuments.map(doc => [doc.uri.toString(), { doc, version: doc.version, language: doc.languageId }]));
    const entries: { fullPath: string; path: string; kind: 'symbol'; symbol: string; line: number; column: number }[] = [];
    const seen = new Set<string>();
    function add(doc: vscode.TextDocument, range: vscode.Range, name: string) {
      if (!doc.validateRange(range).isEqual(range) || !name.trim()) return;
      const key = symbolPositionKey(doc.uri, range.start);
      if (seen.has(key)) return;
      seen.add(key);
      const { line, column } = logicalPosition(doc, range.start);
      entries.push({ fullPath: doc.uri.fsPath, path: relative(workspace.root, doc.uri.fsPath).replaceAll('\\', '/'),
        kind: 'symbol', symbol: name.replace(unsafeLabel, ' ').trim().slice(0, 512), line: line + 1, column: column + 1 });
    }
    const native = await workspaceSymbols(workspace, query, { ...guard, limit: Math.min(limit * 3, 90) });
    if (!guard.current()) return null;
    const stillOpen = ({ doc, version, language }: { doc: vscode.TextDocument; version: number; language: string }) =>
      !doc.isClosed && doc.version === version && doc.languageId === language;
    if (native.status === 'ok') {
      // Bound unopened candidates. Opening honors VS Code's configured language mode and never changes the active editor.
      for (const hit of native.value) {
        if (!guard.current() || entries.length >= limit) break;
        const existing = opening.get(hit.location.uri.toString());
        if (existing && !stillOpen(existing)) continue;
        let doc: vscode.TextDocument;
        try { doc = existing?.doc ?? await vscode.workspace.openTextDocument(hit.location.uri); }
        catch { continue; }
        if (!guard.current() || doc.isClosed || (existing && !stillOpen(existing)) || !ownsSymbolUri(workspace, doc.uri)) continue;
        add(doc, hit.location.range, hit.name);
      }
    }
    if (!guard.current()) return null;
    if (entries.length >= limit) return entries;
    const active = vscode.window.activeTextEditor?.document;
    const activeSnapshot = active && opening.get(active.uri.toString());
    const local = [];
    if (activeSnapshot && stillOpen(activeSnapshot) && ownsSymbolUri(workspace, activeSnapshot.doc.uri)) local.push(activeSnapshot);
    for (const entry of opening.values()) {
      if (local.length === 6) break;
      if (entry !== activeSnapshot && stillOpen(entry) && ownsSymbolUri(workspace, entry.doc.uri)) local.push(entry);
    }
    const matches = query.toLowerCase().trim().split(/\s+/);
    const documentResults = await Promise.all(local.map(entry => documentSymbols(entry.doc, {
      ...guard, current: () => guard.current() && stillOpen(entry), timeoutMs: 1000
    })));
    if (!guard.current()) return null;
    for (const { status, outline } of documentResults) {
      if (status !== 'ok' || outline.doc.isClosed || outline.doc.version !== outline.version || outline.doc.languageId !== outline.languageId) continue;
      for (const item of outline.items) {
        if (entries.length >= limit) return entries;
        const name = symbolLabel(item), candidate = `${item.parent?.name ?? item.container ?? ''} ${name}`.toLowerCase();
        if (matches.every(part => candidate.includes(part))) add(outline.doc, item.nameRange, name);
      }
    }
    // A search of a few open documents alone cannot establish a workspace-wide zero.
    // Null asks the common host for its indexed-declaration fallback.
    return native.status === 'ok' || entries.length ? entries : null;
  });

  host.on('vscode/symbols.resolve', async ({ path, fingerprint, ranges }: SymbolRebind, token) => {
    if (typeof path !== 'string' || !isAbsolute(path) || !Array.isArray(ranges) || !ranges.length || ranges.length > 500 ||
        typeof fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(fingerprint) || ranges.some(range => !range?.symbolId || !range.fingerprint)) return null;
    const guard = snapshot(token), uri = vscode.Uri.file(path);
    if (!guard.current() || !ownsWorkUri(workspace, uri)) return null;
    const live = vscode.workspace.textDocuments.find(doc => !doc.isClosed && doc.uri.scheme === 'file' && samePath(doc.uri.fsPath, path));
    const doc = live ?? await vscode.workspace.openTextDocument(uri);
    if (!guard.current() || doc.isClosed || !ownsWorkUri(workspace, doc.uri) ||
        createHash('sha256').update(doc.getText()).digest('hex') !== fingerprint) return null;
    const { status, outline } = await documentSymbols(doc, guard);
    if (!guard.current() || status !== 'ok' || !outline.complete) return null;
    const wanted = new Map(ranges.map(range => [range.symbolId, range]));
    const fingerprints = new Set(ranges.map(range => `${range.symbolKind}:${range.fingerprint}`));
    const currentRanges = new Map<string, WorkRange>();
    for (const item of outline.items) {
      if (!item.exact) continue;
      const fingerprint = createHash('sha256').update(doc.getText(item.range)).digest('hex');
      if (!fingerprints.has(`${vscode.SymbolKind[item.kind]}:${fingerprint}`)) continue;
      const range = symbolTarget(outline, item).range!;
      if (!range.symbolId) continue;
      const previous = wanted.get(range.symbolId);
      if (!previous || previous.symbolKind !== range.symbolKind || previous.fingerprint !== range.fingerprint) continue;
      if (currentRanges.has(range.symbolId)) return null;
      currentRanges.set(range.symbolId, range);
    }
    const replacements = ranges.map(range => currentRanges.get(range.symbolId!));
    return replacements.every(range => range !== undefined) ? replacements : null;
  });
}
