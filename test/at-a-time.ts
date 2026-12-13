/**
 * Runs f over items with at most n in flight, results in item order. DB tests that fan out wider than the pool
 * (src/db/index.ts: 10 connections, 2 s connect timeout) queue past that timeout and fail as a flake.
 */
export async function atATime<T, R>(n: number, items: readonly T[], f: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await f(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return results;
}
