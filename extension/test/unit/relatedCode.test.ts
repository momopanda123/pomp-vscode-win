import { strict as assert } from 'node:assert';
import { runProvider, unseenRelations, type Cancellation } from '../../src/adapters/workProvider';

function cancellation() {
  let cancelled = false;
  let listener: (() => void) | undefined;
  const token: Cancellation = {
    get isCancellationRequested() { return cancelled; },
    onCancellationRequested(callback) { listener = callback; return { dispose: () => { listener = undefined; } }; }
  };
  return { token, cancel() { cancelled = true; listener?.(); } };
}

describe('Related code queries', () => {
  it('keeps a documented completed empty result distinct from an absent/ambiguous result and failure', async () => {
    assert.deepEqual(await runProvider(() => Promise.resolve([])), { status: 'ok', value: [] });
    assert.deepEqual(await runProvider(() => Promise.resolve(undefined)), { status: 'unavailable' });
    assert.deepEqual(await runProvider(() => Promise.resolve([]), { emptyIsAmbiguous: true }), { status: 'unavailable' });
    assert.deepEqual(await runProvider(() => Promise.reject(new Error('provider broke'))), { status: 'failed' });
  });

  it('discards late completions after timeout, cancellation or a newer selection', async () => {
    let finish!: (result: string[]) => void;
    const result = new Promise<string[]>(resolve => { finish = resolve; });
    const cancel = cancellation();
    const pending = runProvider(() => result, { token: cancel.token });
    cancel.cancel();
    finish(['old selection']);
    assert.equal((await pending).status, 'cancelled');
    let live = true;
    const superseded = runProvider(() => Promise.resolve(['prior caret']), { current: () => live });
    live = false;
    assert.equal((await superseded).status, 'cancelled');
    const late = new Promise<string[]>(resolve => { finish = resolve; });
    const timed = await runProvider(() => late, { timeoutMs: 5 });
    finish(['late']);
    assert.equal(timed.status, 'timeout');
  });

  it('keeps the first result per location and excludes every ancestor in a traversal', () => {
    const graph = ['first', 'middle', 'new', 'new', 'leaf'];
    assert.deepEqual(unseenRelations(graph, new Set(['first', 'middle']), value => value), ['new', 'leaf']);
  });
});
