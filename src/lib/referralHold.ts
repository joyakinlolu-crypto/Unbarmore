/**
 * Pure helpers for the referral withdrawal hold: reading Paystack refund / dispute events, and wording the wallet for the owner.
 * The money rules live in the database (migration 033); this file only reads payloads and formats text.
 */
import { ngn } from './money.js';

export interface ReversalEvent { reference: string; kind: 'refund' | 'dispute'; event: string; amountNgn: number | null }

/** Events we treat as a refund / dispute of a payment. Anything else is ignored. */
export const REVERSAL_EVENTS = ['refund.pending', 'refund.processing', 'refund.processed', 'refund.failed', 'refund.needs-attention', 'charge.dispute.create', 'charge.dispute.remind', 'charge.dispute.resolve'] as const;
export const isReversalEvent = (e: string): boolean => (REVERSAL_EVENTS as readonly string[]).includes(e);

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {});

/**
 * Finds the ORIGINAL payment's reference in a refund / dispute payload. Paystack's refund events carry it as `transaction_reference`; dispute events
 * nest the transaction. Several spellings are tried because only the refund.pending shape is documented in full: unverified shapes must be confirmed
 * on a real or test webhook (see docs/CATCH_UP.md). Returns null when none is found, and the caller alerts a person instead of guessing.
 */
export function parseReversalEvent(e: { event: string; data?: unknown }): ReversalEvent | null {
  if (!isReversalEvent(e.event)) return null;
  const d = obj(e.data);
  const tx = obj(d.transaction);
  const reference = str(d.transaction_reference) ?? str(tx.reference) ?? str(obj(d.transaction_reference).reference) ?? str(d.payment_reference);
  if (!reference) return null;
  const raw = e.event.startsWith('refund.') ? (typeof d.amount === 'string' || typeof d.amount === 'number' ? Number(d.amount) : NaN) : NaN;
  return { reference, kind: e.event.startsWith('refund.') ? 'refund' : 'dispute', event: e.event, amountNgn: Number.isFinite(raw) && raw > 0 ? raw / 100 : null };
}

export interface ReferralSummary {
  available: number; pending: number; disputed: number; withdrawn: number; payoutPending: number; reversed: number; review: number;
  nextReleaseAt: string | null; held: { amount: number; availableAt: string }[];
}

export function toSummary(j: Record<string, unknown> | null): ReferralSummary | null {
  if (!j) return null;
  const n = (k: string) => Number(j[k] ?? 0);
  const held = Array.isArray(j.held) ? (j.held as { amount: number | string; available_at: string }[]).map((h) => ({ amount: Number(h.amount), availableAt: h.available_at })) : [];
  return { available: n('available'), pending: n('pending'), disputed: n('disputed'), withdrawn: n('withdrawn'), payoutPending: n('payout_pending'),
    reversed: n('reversed'), review: n('review'), nextReleaseAt: (j.next_release_at as string | null) ?? null, held };
}

const dateOf = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Lagos' });

/** The wallet block for REFER. Pending money is never shown as withdrawable. */
export function walletLines(s: ReferralSummary): string[] {
  const out = [`✅ Available to withdraw: *${ngn(s.available)}*`];
  if (s.pending > 0) {
    out.push(`⏳ Pending: *${ngn(s.pending)}* (not withdrawable yet)`);
    for (const h of s.held) out.push(`   • ${ngn(h.amount)} becomes available on ${dateOf(h.availableAt)}`);
    if (s.disputed > 0) out.push(`   ⚠️ ${ngn(s.disputed)} of it is on hold while a refund or dispute on that payment is settled.`);
  }
  if (s.payoutPending > 0) out.push(`💸 Withdrawal being paid: ${ngn(s.payoutPending)}`);
  if (s.withdrawn > 0) out.push(`🏦 Withdrawn so far: ${ngn(s.withdrawn)}`);
  if (s.reversed > 0) out.push(`↩️ Cancelled (the friend's payment was refunded or reversed): ${ngn(s.reversed)}`);
  if (s.review > 0) out.push(`🔎 Under review by our team: ${ngn(s.review)}`);
  return out;
}

/** Sent to the referrer when a friend's payment earns a reward. */
export const rewardHeldMessage = (friend: string, amount: number, availableAt: string, available: number): string =>
  `🎁 *${friend}* just subscribed because of you. *${ngn(amount)}* is now *pending* in your wallet and becomes available to withdraw on *${dateOf(availableAt)}* (a short safety period in case the payment is refunded). Available now: ${ngn(available)}.`;

export const rewardReversedMessage = (friend: string, amount: number): string =>
  `↩️ *${friend}*'s payment was refunded or reversed, so the ${ngn(amount)} reward for it has been cancelled. Your other balances are not affected.`;
