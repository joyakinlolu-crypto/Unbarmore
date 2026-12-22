/**
 * The maths behind the admin "Referrals" page: who brings shops, how many of them pay, what each referrer has earned and is owed, and who is ready to be paid.
 * Pure (facts in, numbers out) so it is unit-tested. It mirrors what each shop sees in its own wallet (migration 033's referral_summary), summed for everyone.
 */
import { isPayingNow, type RevShop } from './revenueMetrics';

const DAY = 86_400_000;
/** Same as REFERRAL.WITHDRAW_MIN_NGN in the bot and the app. */
export const WITHDRAW_MIN = 1_000;

export interface RefShop extends RevShop { referredBy: string | null; rewardPaid: boolean; wallet: number }
export interface LedgerRow { business_id: string; related_business_id: string | null; entry_type: string; amount_ngn: number | string; hold_state: string | null; status: string | null; available_at: string | null; created_at: string }

const hasPaid = (s: RefShop, now: number) => s.rewardPaid || isPayingNow(s, now);

export interface Referrer {
  id: string; name: string; brought: number; paying: number; earned: number; pending: number; available: number; withdrawn: number; payoutPending: number; readyToCashOut: boolean;
}
/**
 * One line per shop that has brought at least one shop or earned something, best first (most shops brought, then most paying, then most earned).
 * earned = every reward that still stands (held or released); reversed and under-review rewards are not earnings.
 * available = the wallet, plus rewards whose waiting time has ended but that the shop has not yet opened its wallet to release.
 */
export function referrers(shops: RefShop[], ledger: LedgerRow[], now: number): Referrer[] {
  const byId = new Map(shops.map((s) => [s.id, s]));
  const rows = new Map<string, Referrer>();
  const get = (id: string): Referrer | null => {
    const s = byId.get(id);
    if (!s) return null;
    let r = rows.get(id);
    if (!r) { r = { id, name: s.name, brought: 0, paying: 0, earned: 0, pending: 0, available: Math.max(0, s.wallet), withdrawn: 0, payoutPending: 0, readyToCashOut: false }; rows.set(id, r); }
    return r;
  };
  for (const s of shops) if (s.referredBy && byId.has(s.referredBy) && s.referredBy !== s.id) { const r = get(s.referredBy)!; r.brought++; if (hasPaid(s, now)) r.paying++; }
  for (const l of ledger) {
    const r = get(l.business_id); if (!r) continue;
    const amt = Number(l.amount_ngn);
    if (l.entry_type === 'referrer_bonus') {
      if (l.hold_state === 'held') {
        r.earned += amt;
        if (l.available_at && new Date(l.available_at).getTime() <= now) r.available += amt; else r.pending += amt;
      } else if (l.hold_state === 'released') r.earned += amt;
    } else if (l.entry_type === 'cash_payout') {
      if (l.status === 'completed') r.withdrawn += -amt; else if (l.status === 'pending') r.payoutPending += -amt;
    }
  }
  const out = [...rows.values()];
  for (const r of out) r.readyToCashOut = r.available >= WITHDRAW_MIN && r.payoutPending === 0;
  return out.sort((a, b) => b.brought - a.brought || b.paying - a.paying || b.earned - a.earned || a.name.localeCompare(b.name));
}

export interface Waiting { id: string; name: string; referrer: string; tier: string; trialDaysLeft: number | null; ageDays: number; status: string; activeDays7: number }
/** Shops that came through a referral and have not paid yet: the ones worth helping over the line. Habit first, then newest. */
export function referredNotPaying(shops: RefShop[], now: number): Waiting[] {
  const byId = new Map(shops.map((s) => [s.id, s]));
  return shops.filter((s) => s.referredBy && byId.has(s.referredBy) && !hasPaid(s, now))
    .map((s) => ({ id: s.id, name: s.name, referrer: byId.get(s.referredBy!)!.name, tier: s.tier, trialDaysLeft: s.tier === 'trial' ? Math.max(0, Math.ceil((new Date(s.trialEndsAt).getTime() - now) / DAY)) : null,
      ageDays: Math.floor((now - new Date(s.createdAt).getTime()) / DAY), status: s.status, activeDays7: s.activeDays7 }))
    .sort((a, b) => Number(b.status === 'habit') - Number(a.status === 'habit') || a.ageDays - b.ageDays);
}

export interface Results { referred: { shops: number; paid: number; pct: number | null }; organic: { shops: number; paid: number; pct: number | null }; sharePct: number | null }
/** Do shops that arrive through a referral pay more often than the ones that find us alone? Every shop on record, a share of its own group. */
export function results(shops: RefShop[], now: number): Results {
  const byId = new Set(shops.map((s) => s.id));
  const ref = shops.filter((s) => s.referredBy && byId.has(s.referredBy)), org = shops.filter((s) => !(s.referredBy && byId.has(s.referredBy)));
  const group = (g: RefShop[]) => { const paid = g.filter((s) => hasPaid(s, now)).length; return { shops: g.length, paid, pct: g.length ? Math.round((paid / g.length) * 100) : null }; };
  return { referred: group(ref), organic: group(org), sharePct: shops.length ? Math.round((ref.length / shops.length) * 100) : null };
}

/** What we owe referrers (waiting plus ready) and what has been paid out. */
export function liability(rs: Referrer[]): { pending: number; available: number; owed: number; paidOut: number; payoutPending: number } {
  const sum = (k: 'pending' | 'available' | 'withdrawn' | 'payoutPending') => rs.reduce((a, r) => a + r[k], 0);
  return { pending: sum('pending'), available: sum('available'), owed: sum('pending') + sum('available'), paidOut: sum('withdrawn'), payoutPending: sum('payoutPending') };
}
