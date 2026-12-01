import { refundQuota, refundScope, refundVideoCredit, scopeHasOps } from '../db/supabase.js';
import { uncountVideoToday } from '../lib/videoDaily.js';

/**
 * Gives back what ONE video cost, exactly once, whoever asks (the render worker after its last attempt, the 3-hour cleanup, a failed queueing).
 * Videos charged through the ledger are refunded by their scope (a second call does nothing). A video charged BEFORE the ledger existed has no
 * ledger rows, so the older counter is used for it, once per call site (those paths already ran at most once per video).
 */
export async function refundVideoCharge(v: { id: string; business_id: string; credit_funded?: boolean | null }): Promise<void> {
  const scope = `video:${v.id}`;
  const given = await refundScope(scope);
  if (given === 0 && !(await scopeHasOps(scope))) {
    if (v.credit_funded) await refundVideoCredit(v.business_id);
    else { await refundQuota(v.business_id, 'videos_used_this_month'); await uncountVideoToday(v.business_id); }
  }
  await uncountVideoToday(v.business_id, v.id);                  // the daily count is a set of video ids: removing one twice is harmless
}
