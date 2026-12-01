/**
 * Settling and refunding a unit of work's charges, so that a database outage can never turn into a wrong refund or a lost settlement.
 *
 *  settleScopeSafely : the work was delivered. Try the database a few times; if it is unavailable, record "settle this scope" in Redis (a durable queue,
 *                      see docs/OPERATIONS.md) and carry on: the job does NOT fail and does NOT re-run delivered work. The reconciler (jobs/ledgerReconcile.ts)
 *                      applies it as soon as the database is back. Only if the database AND Redis are both unavailable does it throw, and then the job
 *                      retries (every step of the work is idempotent).
 *  refundScopeSafely : non-completion is established. Same mechanism, for the refund.
 *  Delivered work always wins: if a scope is queued for both, it is settled, never refunded.
 */
import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { refundScope, settleScope } from '../db/supabase.js';
import { alertAdmin } from './alerts.js';
import { SettlementUnavailableError } from './failureKind.js';

export const PENDING_KEY = 'ledger:pending';
export interface PendingAction { action: 'settle' | 'refund'; keep?: string[] | null; at: number; tries: number }

let client: Redis | null = null;
const redis = () => (client ??= new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, commandTimeout: 3000 }));
export const __ledgerActionsRedis = (): Redis => redis();

export async function queueLedgerAction(scope: string, action: 'settle' | 'refund', keep?: string[] | null): Promise<void> {
  const r = redis();
  const existing = await r.hget(PENDING_KEY, scope);
  if (existing) { const e = JSON.parse(existing) as PendingAction; if (e.action === 'settle' && action === 'refund') return; }   // delivered work wins
  await r.hset(PENDING_KEY, scope, JSON.stringify({ action, keep: keep ?? null, at: existing ? (JSON.parse(existing) as PendingAction).at : Date.now(), tries: 0 } satisfies PendingAction));
}
export async function pendingActions(): Promise<{ scope: string; p: PendingAction }[]> {
  const all = await redis().hgetall(PENDING_KEY);
  return Object.entries(all).map(([scope, v]) => ({ scope, p: JSON.parse(v) as PendingAction }));
}
export async function clearPending(scope: string): Promise<void> { await redis().hdel(PENDING_KEY, scope); }
export async function bumpPending(scope: string, p: PendingAction): Promise<void> { await redis().hset(PENDING_KEY, scope, JSON.stringify({ ...p, tries: p.tries + 1 })); }

async function tryTimes<T>(fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  let last: unknown;
  for (let i = 0; i < 3; i++) {
    try { return { ok: true, value: await fn() }; } catch (e) { last = e; await new Promise((r) => setTimeout(r, 200 * (i + 1))); }
  }
  return { ok: false, error: last };
}

export async function settleScopeSafely(scope: string, keep?: string[] | null): Promise<'done' | 'queued'> {
  const r = await tryTimes(() => settleScope(scope, keep));
  if (r.ok) return 'done';
  try { await queueLedgerAction(scope, 'settle', keep); }
  catch (queueError) {
    void alertAdmin('worker', `Could not settle OR queue the settlement of finished work (${scope.slice(0, 40)})`, String((r.error as Error)?.message ?? r.error), { key: `settle:${scope}`, cooldownS: 3600 });
    throw new SettlementUnavailableError(scope, queueError);
  }
  void alertAdmin('worker', `Settlement delayed for finished work (${scope.slice(0, 40)})`, `database unavailable: ${String((r.error as Error)?.message ?? r.error).slice(0, 120)}. It stays charged and will be settled automatically; it is NOT refunded.`, { key: `settle:${scope}`, cooldownS: 6 * 3600 });
  return 'queued';
}

export async function refundScopeSafely(scope: string): Promise<'done' | 'queued'> {
  const r = await tryTimes(() => refundScope(scope));
  if (r.ok) return 'done';
  await queueLedgerAction(scope, 'refund');   // throws if Redis is down too: the caller logs it, and the charge stays open for reconciliation (never lost)
  void alertAdmin('worker', `Refund delayed for failed work (${scope.slice(0, 40)})`, `database unavailable: ${String((r.error as Error)?.message ?? r.error).slice(0, 120)}. It stays charged until the refund is applied automatically.`, { key: `refund:${scope}`, cooldownS: 6 * 3600 });
  return 'queued';
}
