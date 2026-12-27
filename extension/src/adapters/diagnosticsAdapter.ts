import * as vscode from 'vscode';
import { basename, dirname } from 'node:path';
import { projectFiles } from './workspaceAdapter';
import { samePath } from '../workspace/paths';
import { WorkspaceManager } from '../workspace/workspaceManager';
import { HostClient } from '../rpc/hostClient';

interface Filter {
  filePath?: string; project?: string; severities?: string[]; maxResults?: number;
  workspaceOnly?: boolean; orderByLocation?: boolean;
}
const levels = ['error', 'warning', 'message', 'message'];
interface Problem { severity: string; code?: string; description: string; file: string; line: number; column: number; project?: string }

/** Resolve the nearest project, never the diagnostic publisher. Folder-only workspaces have no project file. */
async function projectLookup(root: string, filter: Filter, token?: vscode.CancellationToken) {
  const wanted = filter.project && basename(filter.project.trim()).replace(/\.(?:cs|vb|fs)proj$/i, '').toLowerCase();
  const projects = new Map<string, string[]>();
  for (const { path, name } of await projectFiles(vscode.Uri.file(root), token)) {
    const key = dirname(path).toLowerCase();
    const names = projects.get(key);
    if (names) names.push(name); else projects.set(key, [name]);
  }
  if (token?.isCancellationRequested) throw new vscode.CancellationError();
  const boundary = root.toLowerCase();
  return (file: string) => {
    const parent = dirname(file);
    let folder: string | undefined;
    for (let dir = parent; ; dir = dirname(dir)) {
      const key = dir.toLowerCase();
      const names = projects.get(key);
      if (basename(dir).toLowerCase() === wanted) folder = basename(dir);
      if (names) {
        if (wanted) return names.find(name => name.toLowerCase() === wanted) ?? folder;
        return names.length === 1 ? names[0] : basename(dir);
      }
      if (key === boundary || dir === dirname(dir)) break;
    }
    return wanted ? folder : basename(parent);
  };
}

function* problems(workspace: WorkspaceManager, filter: Filter, projectOf: (file: string) => string | undefined): Generator<Problem> {
  const allowed = filter.severities?.map(s => s.toLowerCase());
  for (const [uri, items] of vscode.languages.getDiagnostics()) {
    if (uri.scheme !== 'file' || (filter.workspaceOnly !== false && !workspace.owns(uri)) ||
        (filter.filePath && !samePath(filter.filePath, uri.fsPath))) continue;
    const project = projectOf(uri.fsPath);
    if (!project) continue;
    const seen = new Set<string>();
    for (const item of items) {
      const severity = levels[item.severity];
      if (allowed?.length && !allowed.includes(severity)) continue;
      const code = (typeof item.code === 'object' ? item.code.value : item.code)?.toString();
      const line = item.range.start.line + 1, column = item.range.start.character + 1;
      const key = `${line}:${column}:${severity}:${code}:${item.message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      yield { severity, code, file: uri.fsPath, line, column, description: item.message, project };
    }
  }
}

export async function diagnostics(workspace: WorkspaceManager, filter: Filter = {}, token?: vscode.CancellationToken) {
  const results: Problem[] = [];
  if (!workspace.available) return results;
  const limit = Math.min(Math.max(filter.maxResults ?? 200, 1), 20_000);
  const projectOf = await projectLookup(workspace.root, filter, token);
  for (const item of problems(workspace, filter, projectOf)) {
    results.push(item);
    if (!filter.orderByLocation && results.length >= limit) break;
  }
  if (filter.orderByLocation) {
    const files = new Intl.Collator(undefined, { sensitivity: 'accent' });
    results.sort((a, b) => files.compare(a.file, b.file) || a.line - b.line || a.column - b.column);
    if (results.length > limit) results.length = limit;
  }
  return results;
}

export async function buildDiagnostics(workspace: WorkspaceManager, token: vscode.CancellationToken) {
  const filter = { severities: ['error', 'warning'] };
  const projectOf = await projectLookup(workspace.root, filter, token);
  const errors: Problem[] = [], warnings: Problem[] = [];
  let errorCount = 0, warningCount = 0;
  for (const item of problems(workspace, filter, projectOf)) {
    if (item.severity === 'error') {
      errorCount++;
      if (errors.length < 100) errors.push(item);
    } else {
      warningCount++;
      if (warnings.length + errors.length < 100) warnings.push(item);
    }
  }
  warnings.length = Math.min(warnings.length, 100 - errors.length);
  errors.push(...warnings);
  return { errors, errorCount, warningCount };
}

export function registerDiagnostics(context: vscode.ExtensionContext, host: HostClient) {
  host.on('vscode/diagnostics.read', ({ filter }: { filter?: Filter }, token) => diagnostics(host.workspace, filter, token));
  context.subscriptions.push(vscode.languages.onDidChangeDiagnostics(({ uris }) => {
    const paths = uris.filter(uri => host.workspace.owns(uri)).map(uri => uri.fsPath);
    if (paths.length) host.event('diagnosticsChanged', { paths });
  }));
}
