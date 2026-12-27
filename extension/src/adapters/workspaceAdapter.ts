import * as vscode from 'vscode';
import * as path from 'node:path';
import { Minimatch } from 'minimatch';
import { HostClient } from '../rpc/hostClient';
import { WorkspaceManager } from '../workspace/workspaceManager';
import { localPath } from '../workspace/paths';
import { t } from '../language';

interface Query { rootPath?: string; pattern?: string; maxDepth?: number; depth?: number; maxResults?: number; includeFiles?: boolean }
interface Node { name: string; path: string; kind: string; children?: Node[] }
const solution = /\.slnx?$/i, project = /\.(?:cs|vb|fs)proj$/i;
const excluded = /(?:^|[\\/])(?:\.git|node_modules|bin|obj|\.pomp[\\/]local)(?:$|[\\/])/i;

/** Match only the two solution query wildcards, without evaluating user regular expressions. */
function matches(text: string, pattern: string) {
  if (!pattern) return true;
  text = text.toLowerCase();
  if (!/[?*]/.test(pattern)) return text.includes(pattern);
  let i = 0, j = 0, star = -1, restart = 0;
  while (i < text.length) {
    if (pattern[j] === '?' || text[i] === pattern[j]) { i++; j++; }
    else if (pattern[j] === '*') { star = j++; restart = i; }
    else if (star >= 0) { j = star + 1; i = ++restart; }
    else return false;
  }
  while (pattern[j] === '*') j++;
  return j === pattern.length;
}

function projectPatterns(root: vscode.Uri) {
  const configured = vscode.workspace.getConfiguration('pomp', root).get<Record<string, string>>('projectFiles', {});
  return Object.entries(configured).filter(([pattern, kind]) => pattern && !path.isAbsolute(pattern) &&
    !pattern.split(/[\\/]/).includes('..') && typeof kind === 'string' && kind.trim())
    .map(([pattern, kind]) => ({ kind, pattern, match: new Minimatch(pattern, { dot: true, nocase: true, nonegate: true, noext: true }) }));
}

export async function projectFiles(root: vscode.Uri, token?: vscode.CancellationToken, limit = 500, dotnetOnly = false) {
  const patterns = dotnetOnly ? [] : projectPatterns(root);
  const projects = new Map<string, { path: string; name: string; kind: string }>();
  for (const pattern of ['**/*.{csproj,vbproj,fsproj}', ...patterns.map(p => p.pattern)]) {
    if (projects.size >= limit || token?.isCancellationRequested) break;
    const files = await vscode.workspace.findFiles(new vscode.RelativePattern(root, pattern),
      '**/{.git,.pomp,node_modules,bin,obj}/**', limit - projects.size, token);
    for (const file of files) {
      const key = file.fsPath.toLowerCase();
      if (projects.has(key)) continue;
      const parsed = path.parse(file.fsPath);
      const relative = path.relative(root.fsPath, file.fsPath).replaceAll('\\', '/');
      const kind = patterns.find(p => p.match.match(relative))?.kind ?? parsed.ext.slice(1);
      projects.set(key, { path: file.fsPath, name: project.test(file.fsPath) ? parsed.name : path.basename(parsed.dir), kind });
    }
  }
  return [...projects.values()];
}

export async function solutionInfo(workspace: WorkspaceManager, locationOnly = false, token?: vscode.CancellationToken, dotnetOnly = false) {
  const rootDirectory = workspace.root;
  if (!rootDirectory) return null;
  const root = vscode.Uri.file(rootDirectory);
  const entries = await vscode.workspace.fs.readDirectory(root);
  const solutions = entries.filter(([name, type]) => type === vscode.FileType.File && solution.test(name));
  const solutionPath = solutions.length === 1 ? path.join(rootDirectory, solutions[0][0]) : null;
  const name = solutionPath ? path.parse(solutionPath).name : path.basename(rootDirectory);
  return { name, solutionPath, rootDirectory, projects: locationOnly ? [] : await projectFiles(root, token, 500, dotnetOnly) };
}

export function registerWorkspace(host: HostClient) {
  const { workspace } = host;
  host.on('vscode/solution.getInfo', ({ locationOnly }: { locationOnly?: boolean }, token) => solutionInfo(workspace, locationOnly, token));
  host.on('vscode/solution.query', async ({ query = {} }: { query?: Query }, token) => {
    const root = workspace.root;
    const base = workspace.path(query.rootPath || root);
    const descriptors = projectPatterns(vscode.Uri.file(root));
    if (excluded.test(path.relative(root, base))) return [];
    const pattern = query.pattern?.replaceAll('\\', '/').toLowerCase() ?? '';
    const maxDepth = Math.max(1, Math.min(32, query.maxDepth ?? query.depth ?? 3));
    let remaining = Math.max(1, Math.min(5000, query.maxResults ?? 500));
    async function visit(directory: string, depth: number): Promise<Node[]> {
      const results: Node[] = [];
      const entries = await vscode.workspace.fs.readDirectory(vscode.Uri.file(directory));
      for (const [name, type] of entries) {
        if (token.isCancellationRequested) throw new vscode.CancellationError();
        if (!remaining) break;
        if (type !== vscode.FileType.Directory && type !== vscode.FileType.File) continue;
        const file = path.join(directory, name);
        const relative = path.relative(root, file).replaceAll('\\', '/');
        if (excluded.test(relative)) continue;
        const folder = type === vscode.FileType.Directory;
        const kind = folder ? 'folder' : project.test(name) || descriptors.some(p => p.match.match(relative)) ? 'project' : 'file';
        if (kind === 'file' && query.includeFiles === false) continue;
        const match = matches(name, pattern) || matches(relative, pattern);
        if (match) remaining--;
        const children = folder && depth < maxDepth && remaining ? await visit(file, depth + 1) : undefined;
        if (match) results.push({ path: file, name: kind !== 'project' ? name : project.test(name) ? path.parse(name).name : path.basename(directory), kind, children });
        else if (children) results.push(...children);
      }
      return results;
    }
    return visit(base, 1);
  });
}

export async function explorerSelection(workspace: WorkspaceManager, uri?: vscode.Uri, selection?: readonly vscode.Uri[]) {
  const items = selection ?? (uri ? [uri] : []);
  const paths: string[] = [];
  const folders = new Set<string>();
  const seen = new Set<string>();
  const generation = workspace.generation;
  for (const resource of items) {
    if (generation !== workspace.generation) throw new vscode.CancellationError();
    if (resource.scheme !== 'file' || !localPath(resource.fsPath)) throw new Error(t('Select a file or folder.', '파일이나 폴더를 선택하세요.'));
    const file = workspace.owns(resource) ? workspace.path(resource.fsPath) : resource.fsPath;
    const key = file.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const stat = await vscode.workspace.fs.stat(resource);
    if (generation !== workspace.generation) throw new vscode.CancellationError();
    if (stat.type & vscode.FileType.Directory) folders.add(file);
    else if (!(stat.type & vscode.FileType.File)) throw new Error(t('Select a file or folder.', '파일이나 폴더를 선택하세요.'));
    paths.push(file);
    if (paths.length > 500) break;
  }
  return { paths, folders };
}
