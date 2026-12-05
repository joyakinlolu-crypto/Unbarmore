import { db } from '../db/supabase.js';
import { toSummary, type ReferralSummary, type ReversalEvent } from '../lib/referralHold.js';

/** Moves rewards whose hold has ended into the available wallet. Safe to call any time, any number of times. Never throws: before migration 033 it is a no-op. */
export async function releaseDueRewards(businessId?: string): Promise<number> {
  const { data, error } = await db.rpc('release_due_referral_rewards', { p_business_id: businessId ?? null });
  if (error) { console.error('[referral-hold] release failed', error.message); return 0; }
  return Number(data ?? 0);
}

/** Pending / available / withdrawn / reversed for one referrer, after releasing anything that is due. Null if 033 is not applied yet. */
export async function referralSummary(businessId: string): Promise<ReferralSummary | null> {
  await releaseDueRewards(businessId);
  const { data, error } = await db.rpc('referral_summary', { p_business_id: businessId });
  if (error) { console.error('[referral-hold] summary failed', error.message); return null; }
  return toSummary(data as Record<string, unknown>);
}

export interface ReversalResult { outcome: string; referrerId: string | null; amountNgn: number; detail: string | null }

export async function applyReversal(billingEventId: string | null, ev: ReversalEvent): Promise<ReversalResult> {
  const { data, error } = await db.rpc('apply_payment_reversal', {
    p_billing_event_id: billingEventId, p_reference: ev.reference, p_kind: ev.kind, p_event: ev.event, p_amount_ngn: ev.amountNgn,
  });
  if (error) throw new Error(`apply_payment_reversal: ${error.message}`);
  const r = (data as { outcome: string; referrer_id: string | null; amount_ngn: string | null; detail: string | null }[])[0]!;
  return { outcome: r.outcome, referrerId: r.referrer_id, amountNgn: Number(r.amount_ngn ?? 0), detail: r.detail };
}

/** A person's decision on a resolved dispute or a partial refund (admin command). */
export async function settleReversal(reference: string, outcome: 'reverse' | 'dismiss'): Promise<ReversalResult> {
  const { data, error } = await db.rpc('settle_payment_reversal', { p_reference: reference, p_outcome: outcome });
  if (error) throw new Error(`settle_payment_reversal: ${error.message}`);
  const r = (data as { outcome: string; referrer_id: string | null; amount_ngn: string | null; detail: string | null }[])[0]!;
  return { outcome: r.outcome, referrerId: r.referrer_id, amountNgn: Number(r.amount_ngn ?? 0), detail: r.detail };
}

/** The AVAILABLE wallet (never pending money), read fresh after releasing anything due. Falls back to `fallback` if the read fails. */
export async function availableWallet(businessId: string, fallback: number): Promise<number> {
  await releaseDueRewards(businessId);
  const { data, error } = await db.from('businesses').select('referral_wallet_ngn').eq('id', businessId).single();
  return error || !data ? fallback : Number(data.referral_wallet_ngn);
}
