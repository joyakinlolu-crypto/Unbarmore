/** At most `n` jobs run at once; the rest wait their turn. Keeps a burst of heavy renders (posters, videos) from starving everything else on the same server. */
export function limiter(n: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async function run<T>(fn: () => Promise<T>): Promise<T> {
    if (running >= n) await new Promise<void>((resolve) => waiting.push(resolve));
    running += 1;
    try { return await fn(); }
    finally { running -= 1; waiting.shift()?.(); }
  };
}
