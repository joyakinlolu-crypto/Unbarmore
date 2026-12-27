/**
 * Milestone rewards the founder approves in the admin (one tap). The admin decides WHO earned WHAT from the records; this gives it, once ever per milestone
 * per shop (a double tap gives nothing twice), and sends the owner a short thank-you in the founder's name. Outside the free 24-hour window the note is held
 * and handed over when they next write in. Rewards are the product itself (videos, Boost days, a month of their plan), never cash.
 */
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { isPaidTierId } from '../config/plans.js';
import { addBoostDays, addVideoCredits, claimOutbound, db, isInServiceWindow, releaseOutbound } from '../db/supabase.js';
import { ngn } from '../lib/money.js';
import { reply } from '../services/whatsapp.js';
import { holdForOwner } from './staffNotices.js';

export const MILESTONES = ['habit_week', 'money_win', 'loyal_3m'] as const;
export type Milestone = (typeof MILESTONES)[number];
export const RewardSchema = z.object({ business_id: z.string().uuid(), milestone: z.enum(MILESTONES), amount_ngn: z.number().int().min(0).max(1e10).optional() });
export type RewardResult = { status: number; body: { ok: true; given: string; note: 'sent' | 'held' } | { ok: false; reason: 'unauthorized' | 'bad_request' | 'not_found' | 'already_given' | 'not_paying' | 'failed' } };

/** What each milestone gives, for this shop's plan. Pure. */
export function rewardFor(m: Milestone, tier: string): { kind: 'videos' | 'boost' | 'month'; qty: number; label: string } {
  if (m === 'habit_week') return { kind: 'videos', qty: 2, label: '2 free videos' };
  if (m === 'money_win') return tier === 'free_limited' ? { kind: 'boost', qty: 5, label: '5 days of Boost' } : { kind: 'videos', qty: 3, label: '3 free videos' };
  return { kind: 'month', qty: 30, label: 'a free month' };
}

/** The thank-you, in the founder's name. Pure. */
export function rewardNote(m: Milestone, shop: string, given: string, o: { sender?: string; amountNgn?: number; until?: string | null } = {}): string[] {
  const sign = `_${o.sender || 'Joy'}, Unbarmore_`;
  if (m === 'habit_week') return [`🎉 *5 days of records in your first week, ${shop}!*`, 'That is how the habit starts, and the habit is what shows you your real money.', `As a thank-you, *${given}* are on your account. Send 2 or 3 product photos to make one.`, sign];
  if (m === 'money_win') return [`🎉 *You have collected ${ngn(o.amountNgn ?? 50_000)} of old debts with Unbarmore, ${shop}!*`, 'That is money that was sitting with other people, now back in your hands.', given.includes('Boost') ? `As a thank-you, *${given}* are on your account: Starter features, free.` : `As a thank-you, *${given}* are on your account.`, sign];
  return [`🙏 *Three months with us, ${shop}. Thank you.*`, `Your next month is on us${o.until ? `: your plan now runs to *${o.until}*` : ''}.`, sign];
}

const keyOk = (got: unknown, want: string | undefined) => { const k = String(got ?? ''); return !!want && k.length === want.length && timingSafeEqual(Buffer.from(k), Buffer.from(want)); };
const day = (iso: string) => new Date(Date.parse(iso) + 3_600_000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export async function internalReward(key: unknown, want: string | undefined, body: unknown, now = new Date()): Promise<RewardResult> {
  if (!keyOk(key, want)) return { status: 401, body: { ok: false, reason: 'unauthorized' } };
  const p = RewardSchema.safeParse(body);
  if (!p.success) return { status: 400, body: { ok: false, reason: 'bad_request' } };
  const { data } = await db.from('businesses').select('id, name, owner_phone, subscription_tier, subscription_expires_at').eq('id', p.data.business_id).maybeSingle();
  const b = data as { id: string; name: string; owner_phone: string; subscription_tier: string; subscription_expires_at: string | null } | null;
  if (!b) return { status: 404, body: { ok: false, reason: 'not_found' } };
  const r = rewardFor(p.data.milestone, b.subscription_tier);
  if (r.kind === 'month' && !isPaidTierId(b.subscription_tier)) return { status: 409, body: { ok: false, reason: 'not_paying' } };
  if (!(await claimOutbound(b.id, `reward_${p.data.milestone}`, 'once'))) return { status: 409, body: { ok: false, reason: 'already_given' } };
  let until: string | null = null;
  try {
    if (r.kind === 'videos') await addVideoCredits(b.id, r.qty);
    else if (r.kind === 'boost') await addBoostDays(b.id, r.qty);
    else {
      const from = Math.max(now.getTime(), Date.parse(b.subscription_expires_at ?? '') || 0);
      until = new Date(from + r.qty * 86_400_000).toISOString();
      const { error } = await db.from('businesses').update({ subscription_expires_at: until, updated_at: now.toISOString() }).eq('id', b.id);
      if (error) throw new Error(error.message);
    }
  } catch {
    await releaseOutbound(b.id, `reward_${p.data.milestone}`, 'once').catch(() => undefined);   // nothing was given: it can be tried again
    return { status: 502, body: { ok: false, reason: 'failed' } };
  }
  const lines = rewardNote(p.data.milestone, b.name, r.label, { sender: (process.env.OUTREACH_SENDER_NAME ?? '').trim() || 'Joy', amountNgn: p.data.amount_ngn, until: until ? day(until) : null });
  let note: 'sent' | 'held' = 'held';
  try { if (await isInServiceWindow(b.owner_phone)) { await reply(b.owner_phone).text(...lines).send(); note = 'sent'; } } catch { /* held below */ }
  if (note === 'held') await holdForOwner(b.id, lines.join('\n'));
  return { status: 200, body: { ok: true, given: r.label, note } };
}
