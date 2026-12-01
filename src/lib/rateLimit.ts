/** The Redis calls we need, so tests can use a tiny fake instead of a server. `sadd`/`srem`/`scard` are only needed when an operation id is given. */
export interface Counter {
  incr(key: string): Promise<number>; expire(key: string, seconds: number): Promise<unknown>;
  sadd?(key: string, member: string): Promise<number>; srem?(key: string, member: string): Promise<number>; scard?(key: string): Promise<number>;
}

/**
 * Count one use against a per-key daily cap. `n` is how many uses so far today (including this one).
 * With an `opId`, uses are kept as a SET of operation ids: counting the same operation again (a retry, a re-run) changes nothing,
 * and `uncountOnce` can give it back exactly once.
 */
export async function dailyCount(c: Counter, key: string, cap: number, opId?: string): Promise<{ ok: boolean; n: number }> {
  if (opId && c.sadd && c.scard) {
    const k = `${key}:ops`;
    if ((await c.sadd(k, opId)) === 1) await c.expire(k, 86_400);
    const n = await c.scard(k);
    return { ok: n <= cap, n };
  }
  const n = await c.incr(key);
  if (n === 1) await c.expire(key, 86_400);
  return { ok: n <= cap, n };
}
/** Gives one counted operation back (a no-op if it was never counted or already given back). */
export async function uncountOnce(c: Counter, key: string, opId: string): Promise<void> {
  if (c.srem) await c.srem(`${key}:ops`, opId);
}
