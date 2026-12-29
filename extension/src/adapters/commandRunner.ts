import { page } from './ideState';

export interface CommandApi {
  getCommands(filterInternal?: boolean): PromiseLike<string[]>;
  executeCommand(command: string, ...args: unknown[]): PromiseLike<unknown>;
}
export interface RunView {
  runId: string; kind: string; label: string; status: 'running' | 'done' | 'failed';
  result?: string; truncated?: true; resultLength?: number; unreadable?: true; error?: string;
}
interface Run { view: RunView; settled: Promise<void>; stop?: () => void }

const maxResult = 20000;

/** Work started for the agent that may outlive the call that started it. Its outcome stays readable afterwards. */
export class Runs {
  private readonly items = new Map<string, Run>();
  private sequence = 0;
  constructor(private readonly limit = 100) {}

  start(kind: string, label: string, work: PromiseLike<unknown>, stop?: () => void) {
    for (const [id, { view }] of this.items) {
      if (this.items.size < this.limit) break;
      if (view.status !== 'running') this.items.delete(id);
    }
    const view: RunView = { runId: `run-${++this.sequence}`, kind, label, status: 'running' };
    const settled = Promise.resolve(work).then(value => {
      let text: string | undefined;
      try { text = JSON.stringify(value); } catch { view.unreadable = true; } // editor objects can be circular
      if (text !== undefined) {
        view.result = text.slice(0, maxResult);
        if (text.length > maxResult) { view.truncated = true; view.resultLength = text.length; }
      }
      view.status = 'done';
    }, error => {
      view.error = error instanceof Error ? error.message : String(error);
      view.status = 'failed';
    });
    this.items.set(view.runId, { view, settled, stop });
    return view.runId;
  }

  /** The outcome, or `running` once the wait is over: a command that opens a picker ends only when the user answers. */
  async view(id: string, waitMs: number): Promise<RunView> {
    const { view, settled } = this.get(id);
    let timer: NodeJS.Timeout | undefined;
    try { await Promise.race([settled, new Promise(done => { timer = setTimeout(done, waitMs); })]); }
    finally { clearTimeout(timer); }
    return { ...view };
  }

  stop(id: string) {
    const { view, stop } = this.get(id);
    if (view.status !== 'running') return;
    if (!stop) throw new Error('This run cannot be stopped from here. Only tasks can.');
    stop();
  }

  private get(id: string) {
    const run = this.items.get(id);
    if (!run) throw new Error(`Unknown runId: ${id}. Results are kept for a limited number of runs in this window.`);
    return run;
  }
}

export async function listCommands(api: CommandApi, filter = '', offset = 0) {
  const needle = filter.toLowerCase();
  return page((await api.getCommands(true)).filter(command => command.toLowerCase().includes(needle)).sort(), offset, 200);
}

/** `{ "$uri": "file:///..." }` anywhere in the arguments becomes a URI: commands such as vscode.open take no strings. */
function revive(value: unknown, parse: (uri: string) => unknown): unknown {
  if (Array.isArray(value)) return value.map(item => revive(item, parse));
  if (!value || typeof value !== 'object') return value;
  if ('$uri' in value && typeof value.$uri === 'string') return parse(value.$uri);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, revive(item, parse)]));
}

export async function runCommand(api: CommandApi, parse: (uri: string) => unknown, runs: Runs, command: string, args: unknown[], waitMs = 10000) {
  if (!(await api.getCommands(true)).includes(command)) throw new Error(`Unknown VS Code command: ${command}`);
  return runs.view(runs.start('command', command, api.executeCommand(command, ...args.map(item => revive(item, parse)))), waitMs);
}
