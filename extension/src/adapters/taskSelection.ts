import * as vscode from 'vscode';
import { createHash } from 'node:crypto';
import { basename, relative } from 'node:path';
import { t } from '../language';
import { samePath } from '../workspace/paths';
import { WorkspaceManager } from '../workspace/workspaceManager';
import { solutionInfo } from './workspaceAdapter';

type Operation = 'build' | 'test';
export interface Selection { operation: Operation; target?: string }
interface Resolved {
  task?: vscode.Task;
  plan: { runner: 'task' | 'dotnet'; project?: string; task?: string; signature?: string; command?: string };
}

function label(task: vscode.Task) { return `${task.source}: ${task.name}`; }
function matches(task: vscode.Task, name: string) { return task.name === name || label(task) === name; }

function scoped(task: vscode.Task, root: string) {
  const scope = task.scope;
  if (typeof scope === 'object') return scope.uri.scheme === 'file' && !scope.uri.authority && samePath(scope.uri.fsPath, root);
  return scope === vscode.TaskScope.Workspace && vscode.workspace.workspaceFolders?.length === 1;
}

async function catalog(workspace: WorkspaceManager, token: vscode.CancellationToken) {
  const { root, generation } = workspace;
  if (!workspace.available || token.isCancellationRequested) throw new vscode.CancellationError();
  const tasks = await vscode.tasks.fetchTasks();
  if (token.isCancellationRequested || generation !== workspace.generation || !workspace.available) throw new vscode.CancellationError();
  const active = vscode.window.activeTextEditor?.document;
  const document = active && workspace.owns(active.uri) ? active : undefined;
  const config = vscode.workspace.getConfiguration('pomp', document ?? workspace.folder?.uri);
  function setting(key: string) {
    const value = config.get<string>(key, '');
    if (typeof value !== 'string') throw new Error(t('Invalid pomp.{0}.', 'pomp.{0} 설정이 잘못됐어요.', key));
    return value.trim();
  }
  const configured = { build: setting('buildTask'), test: setting('testTask') };
  const local = tasks.filter(task => scoped(task, root));
  function candidates(operation: Operation) {
    const group = operation === 'build' ? vscode.TaskGroup.Build : vscode.TaskGroup.Test;
    return local.filter(task => task.group?.id === group.id || (configured[operation] && matches(task, configured[operation])));
  }
  return { document, configured, candidates, local };
}

/** Every task of the selected root, for the model to choose from. Never its command line or environment. */
export async function allTasks(workspace: WorkspaceManager, token: vscode.CancellationToken) {
  const { local } = await catalog(workspace, token);
  return local.map(task => ({ name: label(task), group: task.group?.id, background: task.isBackground, detail: task.detail }));
}

export async function planTask(workspace: WorkspaceManager, name: string, token: vscode.CancellationToken) {
  const { document, local } = await catalog(workspace, token);
  const found = local.filter(task => matches(task, name));
  if (found.length !== 1) throw new Error(`${found.length ? 'Ambiguous' : 'Unknown'} task: ${name}. Read the tasks view.`);
  return { task: found[0], plan: taskPlan(found[0], document, workspace, true) };
}

export async function listTasks(workspace: WorkspaceManager, token: vscode.CancellationToken) {
  const { document, configured, candidates } = await catalog(workspace, token);
  function describe(operation: Operation) {
    const available = candidates(operation);
    return { configured: configured[operation] || undefined, count: available.length,
      tasks: available.slice(0, 200).map(task => ({ project: `task:${label(task)}`, default: task.group?.isDefault === true,
        background: task.isBackground })) };
  }
  return { language: document?.languageId, build: describe('build'), test: describe('test') };
}

function taskPlan(task: vscode.Task, document: vscode.TextDocument | undefined, workspace: WorkspaceManager, background = false) {
  if (task.isBackground && !background) throw new Error(t('Choose a finite task, not a background watcher.', '백그라운드 감시 작업이 아닌 종료되는 작업을 선택하세요.'));
  if (vscode.window.activeTextEditor && !document) throw new Error(t('Select a file in the active POMP workspace before running a task.', '작업을 실행하기 전에 현재 POMP 작업 영역의 파일을 선택하세요.'));
  if (document) workspace.path(document.uri.fsPath, true);
  const execution = task.execution;
  const command = execution instanceof vscode.ProcessExecution ? [execution.process, ...execution.args] :
    execution instanceof vscode.ShellExecution ? execution.commandLine ?? [execution.command, ...execution.args] : undefined;
  // Only the approval UI receives the command. Never export task environments or command lines in discovery.
  const signature = createHash('sha256').update(JSON.stringify([workspace.generation, document?.uri.toString(), document?.languageId,
    task.source, task.name, task.definition, task.group?.id, command,
    execution instanceof vscode.ProcessExecution || execution instanceof vscode.ShellExecution ? execution.options : undefined])).digest('hex');
  return { runner: 'task' as const, task: label(task), signature, command: command && JSON.stringify(command) };
}

function taskError(message: string) {
  return new Error(message + ' ' + t('Use query_solution({tasks:true}) and select an exact task: label, or specify dotnet:<project>.',
    'query_solution({tasks:true})으로 정확한 task: 레이블을 선택하거나 dotnet:<project>를 지정하세요.'));
}

export async function resolveTask(workspace: WorkspaceManager, { operation, target }: Selection, token: vscode.CancellationToken): Promise<Resolved> {
  const explicitDotnet = target?.startsWith('dotnet:');
  const explicitTask = target?.startsWith('task:');
  const project = explicitDotnet ? target?.slice(7).trim() || undefined : target;
  if (!workspace.available || token.isCancellationRequested) throw new vscode.CancellationError();
  if (!explicitDotnet) {
    const { document, configured, candidates } = await catalog(workspace, token);
    const tasks = candidates(operation);
    const name = explicitTask ? target!.slice(5).trim() : target || configured[operation];
    const selected = name ? tasks.filter(task => matches(task, name)) : tasks.filter(task => task.group?.isDefault === true);
    if (!name && !explicitTask && !selected.length && tasks.length === 1) selected.push(tasks[0]);
    if (selected.length > 1 || (!target && tasks.length && !selected.length && !name)) {
      throw taskError(operation === 'build' ? t('Ambiguous build task.', '빌드 작업을 하나로 정할 수 없어요.') : t('Ambiguous test task.', '테스트 작업을 하나로 정할 수 없어요.'));
    }
    if (selected.length === 1 && (!explicitTask || name)) {
      const task = selected[0];
      return { task, plan: taskPlan(task, document, workspace) };
    }
    if (explicitTask || (!target && name)) throw taskError(operation === 'build' ? t('No matching build task: {0}.', '일치하는 빌드 작업이 없어요: {0}.', name)
      : t('No matching test task: {0}.', '일치하는 테스트 작업이 없어요: {0}.', name));
    // In a mixed workspace, never infer a .NET runner from an unrelated active source file.
    if (!target && document && !/^(csharp|fsharp|vb|razor)$/.test(document.languageId) && !/\.(?:slnx?|[cf]sproj|vbproj)$/i.test(document.fileName)) {
      throw taskError(operation === 'build' ? t('No build task for {0}.', '{0}용 빌드 작업이 없어요.', document.languageId)
        : t('No test task for {0}.', '{0}용 테스트 작업이 없어요.', document.languageId));
    }
  }
  // Test discovery and TRX execution use the host's validated .NET project/solution resolver.
  if (operation === 'test') return { plan: { runner: 'dotnet', project } };
  const info = await solutionInfo(workspace, false, token, true);
  if (!info || token.isCancellationRequested) throw new vscode.CancellationError();
  let file: string | undefined;
  if (project) {
    const requested = project.replaceAll('\\', '/').toLowerCase();
    const found = info.projects.filter(({ name, path }) => samePath(project, path) ||
      [name, basename(path), relative(info.rootDirectory, path)].some(value => value.replaceAll('\\', '/').toLowerCase() === requested));
    if (found.length === 1) file = found[0].path;
    else if (!found.length && info.solutionPath && (samePath(project, info.solutionPath) || basename(info.solutionPath).toLowerCase() === requested))
      file = info.solutionPath;
  } else file = info.solutionPath ?? (info.projects.length === 1 ? info.projects[0].path : undefined);
  if (!file) throw taskError(t('No unambiguous build task or .NET project.', '빌드 작업이나 .NET 프로젝트를 하나로 정할 수 없어요.'));
  return { plan: { runner: 'dotnet', project: workspace.path(file) } };
}
