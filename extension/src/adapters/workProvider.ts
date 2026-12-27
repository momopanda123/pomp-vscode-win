export interface Cancellation {
  readonly isCancellationRequested: boolean;
  onCancellationRequested(listener: () => void): { dispose(): void };
}
interface Options {
  token?: Cancellation;
  current?: () => boolean;
  timeoutMs?: number;
  emptyIsAmbiguous?: boolean;
}
export type ProviderResult<T> = { status: 'ok'; value: T[] } | { status: 'unavailable' | 'failed' | 'timeout' | 'cancelled' };

export async function runProvider<T>(run: () => PromiseLike<T[] | undefined | null>,
  { token, current, timeoutMs = 3500, emptyIsAmbiguous }: Options = {}): Promise<ProviderResult<T>> {
  const obsolete = () => token?.isCancellationRequested || current?.() === false;
  if (obsolete()) return { status: 'cancelled' };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let listener: { dispose(): void } | undefined;
  try {
    // VS Code 1.95 ships Node 20; the provider commands have no cancellation-token argument.
    const stop = new Promise<ProviderResult<T>>(resolve => {
      listener = token?.onCancellationRequested(() => resolve({ status: 'cancelled' }));
      timer = setTimeout(() => resolve({ status: obsolete() ? 'cancelled' : 'timeout' }), timeoutMs);
    });
    const lookup = Promise.resolve().then(async (): Promise<ProviderResult<T>> => {
      if (obsolete()) return { status: 'cancelled' };
      const value = await run();
      if (obsolete()) return { status: 'cancelled' };
      if (!Array.isArray(value) || (emptyIsAmbiguous && !value.length)) return { status: 'unavailable' };
      return { status: 'ok', value };
    }).catch((): ProviderResult<T> => ({ status: obsolete() ? 'cancelled' : 'failed' }));
    return await Promise.race([stop, lookup]);
  } finally {
    clearTimeout(timer);
    listener?.dispose();
  }
}

export function unseenRelations<T>(items: readonly T[], ancestors: ReadonlySet<string>, key: (item: T) => string): T[] {
  const seen = new Set(ancestors);
  const results: T[] = [];
  for (const item of items) {
    const id = key(item);
    if (seen.has(id)) continue;
    seen.add(id);
    results.push(item);
  }
  return results;
}
