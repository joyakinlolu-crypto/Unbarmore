import { db } from '../db/supabase.js';

/** Entries logged but never confirmed: not in any total until the owner taps Confirm. The 9 PM check-in names them and offers the tap. */
export interface PendingSummary { entries: number; batches: number; newestBatch: string | null }

export async function pendingSummary(businessId: string, now = Date.now()): Promise<PendingSummary> {
  const since = new Date(now - 36 * 3_600_000).toISOString();
  const calm = new Date(now - 10 * 60_000).toISOString();   // not the one they are in the middle of right now
  const { data } = await db.from('transactions').select('batch_id, created_at').eq('business_id', businessId).eq('status', 'pending_confirm').gte('created_at', since).lte('created_at', calm).order('created_at', { ascending: false }).limit(200);
  // Filtered and sorted here as well as in the query, so the rule holds whatever the database returns.
  const rows = ((data ?? []) as { batch_id: string | null; created_at: string }[])
    .filter((r) => r.created_at >= since && r.created_at <= calm)
    .sort((x, y) => (x.created_at < y.created_at ? 1 : -1));
  const batches = new Set(rows.map((r) => r.batch_id).filter(Boolean));
  return { entries: rows.length, batches: batches.size, newestBatch: rows.find((r) => r.batch_id)?.batch_id ?? null };
}

/** Pure. The evening lines. `confirmedToday` = confirmed entries today (0 means the "nothing recorded" line would be untrue). */
export function pendingLines(p: PendingSummary, confirmedToday: number): string[] {
  if (p.entries <= 0) return [];
  const n = `${p.entries} ${p.entries === 1 ? 'entry' : 'entries'}`;
  return [
    ...(confirmedToday === 0 ? ['Nothing is *confirmed* yet today.'] : []),
    `⚠️ *${n}* you logged ${p.entries === 1 ? 'is' : 'are'} waiting for your ✅ *Confirm*. Until you tap it, ${p.entries === 1 ? 'it is' : 'they are'} not in your sales or profit.`,
    ...(p.batches > 1 ? ['Tap Confirm for the latest one now. The rest will be here tomorrow evening.'] : []),
  ];
}
