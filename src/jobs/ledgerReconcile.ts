/**
 * Reconciliation of charges that did not reach "settled" or "refunded" on their own. It NEVER refunds because time has passed.
 *
 *  1. Pending actions (a settle or refund that could not be written because the database was down) are applied, idempotently, and removed.
 *  2. Charges still open after OPEN_AFTER are looked at. Each is decided by EVIDENCE about the work:
 *        the work is known to have COMPLETED  → settle it (delayed settlement must never cost a customer the work they received);
 *        the work is known NOT to have completed → refund it;
 *        the work is still running           → leave it;
 *        nobody can tell                      → AMBIGUOUS: it stays charged, is marked for review and an administrator is alerted once.
 *     Evidence: a video's own status; a message job's BullMQ state. Photo batches, weekly reports and anything else have none and are ambiguous.
 *  A person resolves an ambiguous one with:   SELECT settle_scope('<scope>');   or   SELECT refund_scope('<scope>');   (docs/OPERATIONS.md).
 */
import { db, flagScopeForReview, openCharges, refundScope, settleScope } from '../db/supabase.js';
import { alertAdmin } from '../lib/alerts.js';
import { bumpPending, clearPending, pendingActions } from '../lib/ledgerActions.js';
import { inboundQueue } from '../lib/queues.js';

export const OPEN_AFTER_MS = 30 * 60_000;
export interface ReconcileSummary { applied: number; stillPending: number; settled: number; refunded: number; waiting: number; ambiguous: string[]; databaseUnavailable?: boolean }
type Verdict = 'settle' | 'refund' | 'wait' | 'ambiguous';

export async function establish(scope: string): Promise<Verdict> {
  if (scope.startsWith('video:')) {
    const { data } = await db.from('video_jobs').select('status').eq('id', scope.slice(6)).maybeSingle();
    const st = (data as { status?: string } | null)?.status;
    if (st === 'completed') return 'settle';
    if (st === 'failed') return 'refund';          // a cancelled video can never complete later (markVideoCompleted is conditional)
    if (st === 'queued' || st === 'processing') return 'wait';
    return 'ambiguous';
  }
  if (scope.startsWith('msg:')) {
    const job = await inboundQueue.getJob(`wa-${scope.slice(4)}`);
    if (!job) return 'ambiguous';
    const state = await job.getState();
    if (state === 'completed') return 'settle';
    if (state === 'failed') return /stalled more than allowable limit/i.test(job.failedReason ?? '') ? 'ambiguous' : 'refund';
    return 'wait';                                  // active, waiting, delayed…: still going to run
  }
  return 'ambiguous';
}

export async function reconcileOpenCharges(opts: { openAfterMs?: number } = {}): Promise<ReconcileSummary> {
  const out: ReconcileSummary = { applied: 0, stillPending: 0, settled: 0, refunded: 0, waiting: 0, ambiguous: [] };
  const pending = new Set<string>();
  for (const { scope, p } of await pendingActions()) {
    pending.add(scope);
    try {
      if (p.action === 'settle') await settleScope(scope, p.keep ?? null); else await refundScope(scope);
      await clearPending(scope); out.applied += 1;
    } catch (e) {
      out.stillPending += 1; await bumpPending(scope, p).catch(() => undefined);
      if (Date.now() - p.at > 3600_000) void alertAdmin('worker', `A ${p.action} has been waiting over an hour for the database (${scope.slice(0, 40)})`, String((e as Error)?.message ?? e).slice(0, 120), { key: `pending:${scope}`, cooldownS: 6 * 3600 });
    }
  }
  let open: Awaited<ReturnType<typeof openCharges>>;
  try { open = await openCharges(opts.openAfterMs ?? OPEN_AFTER_MS); }
  catch { out.databaseUnavailable = true; return out; }                             // the database is down: nothing can be decided now, nothing is touched; the next run tries again
  const scopes = [...new Set(open.map((o) => o.scope))].filter((s) => !pending.has(s));
  for (const scope of scopes) {
    const reviewed = open.filter((o) => o.scope === scope).every((o) => o.review_at);
    let verdict: Verdict;
    try { verdict = await establish(scope); } catch { verdict = 'wait'; }          // evidence unavailable right now: decide later, never guess
    if (verdict === 'settle') { await settleScope(scope, null); out.settled += 1; await db.from('usage_ops').update({ review_note: 'settled by reconciliation: the work completed' }).eq('scope', scope).eq('state', 'settled').is('review_note', null); }
    else if (verdict === 'refund') { await refundScope(scope); out.refunded += 1; }
    else if (verdict === 'wait') out.waiting += 1;
    else if (!reviewed) { await flagScopeForReview(scope, 'no evidence whether the work completed'); out.ambiguous.push(scope); }
  }
  if (out.ambiguous.length) {
    void alertAdmin('system', `${out.ambiguous.length} charge(s) need reconciliation: nobody can tell whether the work was delivered`,
      `They stay CHARGED (not refunded). First: ${out.ambiguous.slice(0, 3).join(', ')}. Resolve with settle_scope('<scope>') or refund_scope('<scope>') once you know.`, { key: 'ledger-review', cooldownS: 6 * 3600 });
  }
  return out;
}
