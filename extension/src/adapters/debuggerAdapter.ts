import * as vscode from 'vscode';
import { HostClient } from '../rpc/hostClient';
import { samePath } from '../workspace/paths';
import { t } from '../language';

interface Location { file: string; line: number }
type Spec = (Location | { functionName: string }) & { condition?: string; hitCount?: number; logMessage?: string };
interface Frame { id: number; name: string; moduleId?: string; source?: { path?: string }; line: number }
interface Variable { name: string; type?: string; value: string }
interface Pause { threadId?: number; reason?: string }

function describe(bp: vscode.Breakpoint) {
  const location = bp instanceof vscode.SourceBreakpoint ? bp.location : undefined;
  return { file: location?.uri.fsPath, line: location ? location.range.start.line + 1 : undefined,
    functionName: bp instanceof vscode.FunctionBreakpoint ? bp.functionName : undefined, condition: bp.condition,
    hitCountTarget: bp.hitCondition && /^\d+$/.test(bp.hitCondition) ? Number(bp.hitCondition) : undefined,
    enabled: bp.enabled, logMessage: bp.logMessage };
}

export function registerDebugger(context: vscode.ExtensionContext, host: HostClient) {
  const debug = vscode.debug;
  const paused = new Map<string, Pause>();
  context.subscriptions.push(debug.registerDebugAdapterTrackerFactory('*', {
    createDebugAdapterTracker: session => ({ onDidSendMessage(message) {
      if (message.type !== 'event') return;
      if (message.event === 'stopped') paused.set(session.id, message.body);
      if (['continued', 'terminated', 'exited'].includes(message.event)) paused.delete(session.id);
    } })
  }), debug.onDidTerminateDebugSession(session => paused.delete(session.id)));

  const matching = ({ file, line }: Location) => {
    const path = host.workspace.path(file);
    return debug.breakpoints.filter((bp): bp is vscode.SourceBreakpoint => bp instanceof vscode.SourceBreakpoint &&
      samePath(bp.location.uri.fsPath, path) && bp.location.range.start.line === line - 1);
  };
  host.on('vscode/debugger.listBreakpoints', ({ filePath }: { filePath?: string }) => debug.breakpoints
    .filter(bp => bp instanceof vscode.SourceBreakpoint ? host.workspace.owns(bp.location.uri) &&
      (!filePath || samePath(filePath, bp.location.uri.fsPath)) : !filePath && bp instanceof vscode.FunctionBreakpoint).map(describe));
  host.on('vscode/debugger.addBreakpoint', (spec: Spec) => {
    const args = [true, spec.condition ?? undefined, spec.hitCount?.toString(), spec.logMessage ?? undefined] as const;
    const bp = 'functionName' in spec ? new vscode.FunctionBreakpoint(spec.functionName, ...args) :
      new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file(host.workspace.path(spec.file)), new vscode.Position(spec.line - 1, 0)), ...args);
    debug.addBreakpoints([bp]);
    return describe(bp);
  });
  host.on('vscode/debugger.removeBreakpoint', (params: Location) => {
    const items = matching(params);
    debug.removeBreakpoints(items);
    return { removed: !!items.length };
  });
  host.on('vscode/debugger.setBreakpointEnabled', (params: Location & { enabled: boolean }) => {
    const items = matching(params);
    const changes = items.filter(bp => bp.enabled !== params.enabled);
    debug.removeBreakpoints(changes);
    debug.addBreakpoints(changes.map(bp => new vscode.SourceBreakpoint(bp.location, params.enabled, bp.condition, bp.hitCondition, bp.logMessage)));
    return { updated: !!items.length };
  });

  function active() {
    const session = debug.activeDebugSession;
    if (session && (session.workspaceFolder ? !samePath(session.workspaceFolder.uri.fsPath, host.workspace.root) : host.workspace.params.workspaceRoots.length !== 1)) {
      throw new Error(t('Debugger belongs to another workspace.', '다른 작업 영역의 디버거예요.'));
    }
    return session;
  }
  async function thread(session: vscode.DebugSession) {
    const focused = debug.activeStackItem;
    const { threads } = await session.customRequest('threads') as { threads: { id: number }[] };
    const id = (focused?.session === session ? focused.threadId : undefined) ?? paused.get(session.id)?.threadId ?? threads[0]?.id;
    if (!threads.some(item => item.id === id)) throw new Error(t('No active debug thread.', '활성 디버그 스레드가 없어요.'));
    return id;
  }
  async function state(maxFrames: number, includeLocals: boolean) {
    const session = active();
    const callStack: { functionName: string; file?: string; line?: number; module?: string }[] = [];
    const locals: Variable[] = [];
    if (!session) return { mode: 'design', callStack, locals };
    const pause = paused.get(session.id);
    const focused = debug.activeStackItem;
    const stopped = !!pause || (focused?.session === session && 'frameId' in focused);
    if (stopped && (maxFrames > 0 || includeLocals)) {
      const threadId = await thread(session);
      const { stackFrames } = await session.customRequest('stackTrace', { threadId, startFrame: 0, levels: Math.min(100, Math.max(1, maxFrames)) }) as { stackFrames: Frame[] };
      for (const frame of stackFrames.slice(0, maxFrames)) {
        callStack.push({ functionName: frame.name, file: frame.source?.path, line: frame.line, module: frame.moduleId?.toString() });
      }
      if (includeLocals && stackFrames.length) {
        const frameId = focused?.session === session && 'frameId' in focused ? focused.frameId : stackFrames[0].id;
        const { scopes } = await session.customRequest('scopes', { frameId }) as { scopes: { expensive?: boolean; variablesReference: number }[] };
        for (const scope of scopes) {
          if (scope.expensive || !scope.variablesReference || locals.length >= 100) continue;
          const { variables } = await session.customRequest('variables', { variablesReference: scope.variablesReference, start: 0, count: 100 - locals.length }) as { variables: Variable[] };
          for (const v of variables.slice(0, 100 - locals.length)) locals.push({ name: v.name, type: v.type, value: v.value.slice(0, 4096) });
        }
      }
    }
    return { mode: stopped ? 'break' : 'run', processName: session.name, lastBreakReason: pause?.reason, callStack, locals };
  }
  host.on('vscode/debugger.getDebugState', ({ maxFrames = 20, includeLocals = false }: { maxFrames?: number; includeLocals?: boolean }) => state(maxFrames, includeLocals));
  host.on('vscode/debugger.control', async ({ action }: { action: string }, token) => {
    const session = active();
    if (action === 'start' || action === 'startDebugging') {
      const folder = host.workspace.folder;
      const configs = vscode.workspace.getConfiguration('launch', folder?.uri).get<vscode.DebugConfiguration[]>('configurations') ?? [];
      const name = configs.length === 1 ? configs[0].name : await vscode.window.showQuickPick(configs.map(c => c.name),
        { title: t('POMP: Select Debug Configuration', 'POMP: 디버그 구성 선택') }, token);
      if (!name || token.isCancellationRequested || !await debug.startDebugging(folder, name)) throw new Error(t('Debugging was not started.', '디버깅을 시작하지 않았어요.'));
    } else {
      if (!session) throw new Error(t('No active debug session.', '활성 디버그 세션이 없어요.'));
      if (action === 'stop') await debug.stopDebugging(session);
      else {
        const commands: Record<string,string> = { continue: 'continue', pause: 'pause', break: 'pause', stepOver: 'next', stepInto: 'stepIn', stepOut: 'stepOut' };
        if (!Object.hasOwn(commands, action)) throw new Error(t('Unsupported debugger action.', '지원하지 않는 디버거 작업이에요.'));
        const threadId = await thread(session);
        if (token.isCancellationRequested || active() !== session) throw new vscode.CancellationError();
        await session.customRequest(commands[action], { threadId });
      }
    }
    return state(0, false);
  });
}
