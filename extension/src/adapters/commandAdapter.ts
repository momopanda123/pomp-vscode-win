import * as vscode from 'vscode';
import { createHash } from 'node:crypto';
import { HostClient } from '../rpc/hostClient';
import { startTask } from './buildAdapter';
import { CommandApi, listCommands, runCommand, Runs, RunView } from './commandRunner';
import { page, redact, requireChangeable, settingText } from './ideState';
import { allTasks, planTask } from './taskSelection';

interface StateQuery { view: string; filter?: string; offset?: number; key?: string; runId?: string; waitSeconds?: number }
interface Change { action: string; key?: string; value?: unknown; target?: 'user' | 'workspace'; name?: string; runId?: string }
interface Plan { target: string; detail: string; signature: string; apply: () => Promise<object> }

/** A command, task or debug launch answers with its outcome when it is quick. Later the model asks for it by run ID. */
const firstWait = 10000;

function tabInput(input: unknown): { kind: string; uri?: vscode.Uri; viewType?: string } {
  if (input instanceof vscode.TabInputText) return { kind: 'text', uri: input.uri };
  if (input instanceof vscode.TabInputTextDiff) return { kind: 'diff', uri: input.modified };
  if (input instanceof vscode.TabInputCustom) return { kind: 'custom', uri: input.uri, viewType: input.viewType };
  if (input instanceof vscode.TabInputWebview) return { kind: 'webview', viewType: input.viewType };
  if (input instanceof vscode.TabInputNotebook) return { kind: 'notebook', uri: input.uri };
  if (input instanceof vscode.TabInputTerminal) return { kind: 'terminal' };
  return { kind: 'other' };
}

export function registerCommands(host: HostClient) {
  const runs = new Runs();
  // getCommands leaves out what an extension declares until something activates it, simpleBrowser.show for one. Running the command does.
  const commands: CommandApi = {
    async getCommands(filterInternal) {
      const declared = vscode.extensions.all.flatMap(({ packageJSON }) => [packageJSON.contributes?.commands ?? []].flat().map(item => item.command as string));
      return [...new Set([...await vscode.commands.getCommands(filterInternal), ...declared.filter(Boolean)])];
    },
    executeCommand: (command, ...args) => vscode.commands.executeCommand(command, ...args)
  };
  const sign = (value: unknown) => createHash('sha256').update(JSON.stringify([host.workspace.generation, value]) ?? '').digest('hex');
  const settings = () => vscode.workspace.getConfiguration(undefined, host.workspace.folder?.uri);
  const launches = () => {
    const launch = vscode.workspace.getConfiguration('launch', host.workspace.folder?.uri);
    return [...(launch.get<vscode.DebugConfiguration[]>('configurations') ?? []).map(({ name, type, request }) => ({ name, type, request })),
      ...(launch.get<{ name: string; configurations?: string[] }[]>('compounds') ?? []).map(({ name, configurations }) => ({ name, compound: configurations ?? [] }))];
  };

  function tabs() {
    return vscode.window.tabGroups.all.flatMap(group => group.tabs.map(tab => {
      const { kind, uri, viewType } = tabInput(tab.input);
      // Like the open documents: a file outside the workspace is named, not located.
      return { label: tab.label, kind, group: group.viewColumn, active: tab.isActive && group.isActive, dirty: tab.isDirty || undefined,
        viewType, path: uri && host.workspace.owns(uri) ? uri.fsPath : undefined, outside: uri && !host.workspace.owns(uri) || undefined };
    }));
  }

  function shownSetting(key: string) {
    const found = settings().inspect(key);
    const value = settings().get(key);
    const shown = (item: unknown) => settingText(redact(item, key));
    return { key, ...shown(value), user: shown(found?.globalValue).value, workspace: shown(found?.workspaceValue).value,
      folder: shown(found?.workspaceFolderValue).value, default: shown(found?.defaultValue).value };
  }

  host.on('vscode/ide.state', async ({ view, filter = '', offset = 0, key = '', runId = '', waitSeconds = 0 }: StateQuery, token): Promise<object> => {
    const wanted = filter.toLowerCase();
    const matching = <T extends object>(rows: T[]) => page(rows.filter(row => JSON.stringify(row).toLowerCase().includes(wanted)), offset, 100);
    switch (view) {
      case 'commands': return listCommands(commands, filter, offset);
      case 'run': return runs.view(runId, Math.min(25, Math.max(0, waitSeconds)) * 1000);
      case 'tabs': return matching(tabs());
      case 'extensions': return matching(vscode.extensions.all.map(({ id, isActive, packageJSON }) => ({ id,
        name: packageJSON.displayName?.startsWith('%') ? undefined : packageJSON.displayName, version: packageJSON.version, active: isActive, builtin: packageJSON.isBuiltin === true })));
      case 'setting':
        // VS Code describes a key that does not exist like one without a value.
        if (settings().get(key) === undefined) throw new Error(`Unknown setting, or it has no value: ${key}`);
        return shownSetting(key);
      case 'tasks': return matching(await allTasks(host.workspace, token));
      case 'debug_configurations': return matching(launches());
      default: throw new Error(`Unknown view: ${view}`);
    }
  });

  // The host shows the plan for approval and sends back its signature: what changed in between is refused.
  async function plan({ action, key = '', value, target = 'workspace', name = '', runId = '' }: Change, token: vscode.CancellationToken): Promise<Plan> {
    switch (action) {
      case 'set_setting': {
        requireChangeable(key);
        if (target !== 'user' && target !== 'workspace') throw new Error('target must be user or workspace.');
        const found = settings().inspect(key);
        const before = target === 'user' ? found?.globalValue : found?.workspaceValue;
        const text = (item: unknown) => settingText(redact(item, key)).value ?? '(not set)';
        return { target: key, detail: `${target}\n${text(before)}\n→ ${value === undefined ? '(not set)' : JSON.stringify(value)}`,
          signature: sign([key, target, before]), apply: async () => {
            await settings().update(key, value, target === 'user' ? vscode.ConfigurationTarget.Global : vscode.ConfigurationTarget.Workspace);
            return shownSetting(key);
          } };
      }
      case 'run_task': {
        const { task, plan } = await planTask(host.workspace, name, token);
        return { target: plan.task, detail: plan.command ?? '', signature: plan.signature, apply: async () => {
          const source = new vscode.CancellationTokenSource();
          const work = startTask(host, task, source.token).then(exitCode => ({ exitCode })).finally(() => source.dispose());
          return runs.view(runs.start('task', plan.task, work, () => source.cancel()), firstWait);
        } };
      }
      case 'stop_task': {
        const run = await runs.view(runId, 0);
        return { target: run.label, detail: runId, signature: sign(runId), apply: () => { runs.stop(runId); return runs.view(runId, 5000); } };
      }
      case 'start_debugging': {
        const found = launches().filter(launch => launch.name === name);
        if (found.length !== 1) throw new Error(found.length ? `Ambiguous debug configuration: ${name}` : `Unknown debug configuration: ${name}. Read the debug_configurations view.`);
        const launch = vscode.workspace.getConfiguration('launch', host.workspace.folder?.uri);
        const whole = [...launch.get<object[]>('configurations') ?? [], ...launch.get<object[]>('compounds') ?? []].find(item => 'name' in item && item.name === name);
        return { target: name, detail: settingText(redact(whole)).value ?? '', signature: sign(whole), apply: () => {
          const work = Promise.resolve(vscode.debug.startDebugging(host.workspace.folder, name)).then(started => {
            if (!started) throw new Error('Debugging was not started.');
            return { started };
          });
          return runs.view(runs.start('debug', name, work), firstWait);
        } };
      }
      default: throw new Error(`Unknown action: ${action}`);
    }
  }
  host.on('vscode/ide.plan', async (change: Change, token) => {
    const { target, detail, signature } = await plan(change, token);
    return { target, detail, signature };
  });
  host.on('vscode/ide.apply', async ({ signature, ...change }: Change & { signature: string }, token) => {
    const current = await plan(change, token);
    if (current.signature !== signature) throw new Error('This changed after the approval. Read the current state and request approval again.');
    if (token.isCancellationRequested) throw new vscode.CancellationError();
    return current.apply();
  });
  host.on('vscode/commands.run', ({ command, args }: { command: string; args: unknown[] }): Promise<RunView> =>
    runCommand(commands, value => vscode.Uri.parse(value, true), runs, command, args, firstWait));
}
