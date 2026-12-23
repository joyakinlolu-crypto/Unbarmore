import { describe, expect, it } from 'vitest';
import { liability, referredNotPaying, referrers, results, WITHDRAW_MIN, type LedgerRow, type RefShop } from '@/lib/referralMetrics';

const NOW = Date.parse('2026-12-22T10:00:00Z'), D = 86_400_000;
const ago = (ms: number) => new Date(NOW - ms).toISOString(), ahead = (ms: number) => new Date(NOW + ms).toISOString();
const shop = (o: Partial<RefShop> & { id: string }): RefShop => ({ name: `Shop ${o.id}`, phone: '2348030000000', tier: 'free_limited', cycle: 'monthly', status: 'trying', createdAt: ago(10 * D), trialEndsAt: ago(3 * D), expiresAt: ago(3 * D), hasEntries: true, activeDays7: 2, entries7: 5, revenue30: 1000, referredBy: null, rewardPaid: false, wallet: 0, ...o });
const bonus = (o: Partial<LedgerRow> & { business_id: string }): LedgerRow => ({ related_business_id: null, entry_type: 'referrer_bonus', amount_ngn: 3000, hold_state: 'released', status: null, available_at: null, created_at: ago(5 * D), ...o });
const payout = (o: Partial<LedgerRow> & { business_id: string }): LedgerRow => ({ related_business_id: null, entry_type: 'cash_payout', amount_ngn: -2000, hold_state: null, status: 'completed', available_at: null, created_at: ago(2 * D), ...o });

describe('who brings the most shops', () => {
  const shops = [
    shop({ id: 'joy', name: 'Joy Fabrics', wallet: 4000 }), shop({ id: 'bola', name: 'Bola Shop', wallet: 0 }), shop({ id: 'tunde', name: 'Tunde Stores' }),
    shop({ id: 'a', referredBy: 'joy', rewardPaid: true, tier: 'starter_5k', expiresAt: ahead(10 * D) }), shop({ id: 'b', referredBy: 'joy', rewardPaid: true }), shop({ id: 'c', referredBy: 'joy' }),
    shop({ id: 'd', referredBy: 'bola', tier: 'lite', expiresAt: ahead(5 * D) }), shop({ id: 'self', referredBy: 'self' }),
  ];
  const ledger: LedgerRow[] = [
    bonus({ business_id: 'joy', related_business_id: 'a', amount_ngn: 3000, hold_state: 'released' }), bonus({ business_id: 'joy', related_business_id: 'b', amount_ngn: 1500, hold_state: 'held', available_at: ahead(5 * D) }),
    bonus({ business_id: 'joy', amount_ngn: 700, hold_state: 'held', available_at: ago(D) }),                            // waiting time over, wallet not opened yet: it is available
    bonus({ business_id: 'joy', amount_ngn: 999, hold_state: 'reversed' }), bonus({ business_id: 'joy', amount_ngn: 888, hold_state: 'review' }),   // not earnings
    payout({ business_id: 'joy', amount_ngn: -2000, status: 'completed' }), payout({ business_id: 'joy', amount_ngn: -1000, status: 'pending' }),
    bonus({ business_id: 'bola', amount_ngn: 1500, hold_state: 'held', available_at: ahead(2 * D) }),
    bonus({ business_id: 'ghost-test-shop', amount_ngn: 5000 }),
  ];
  const out = referrers(shops, ledger, NOW);
  const joy = out.find((r) => r.id === 'joy')!, bola = out.find((r) => r.id === 'bola')!;
  it('ranks by shops brought, then shops that paid; shops that brought none and earned nothing are not listed; self-referral counts for nobody', () => {
    expect(out.map((r) => r.id)).toEqual(['joy', 'bola']);
    expect(joy.brought).toBe(3); expect(joy.paying).toBe(2); expect(bola).toMatchObject({ brought: 1, paying: 1 });
  });
  it('earned = rewards that stand (held or released); reversed and under-review ones are left out', () => { expect(joy.earned).toBe(5200); expect(bola.earned).toBe(1500); });
  it('pending = still inside the waiting time; available = the wallet plus rewards whose waiting time has ended', () => {
    expect(joy.pending).toBe(1500); expect(joy.available).toBe(4700); expect(bola.pending).toBe(1500); expect(bola.available).toBe(0);
  });
  it('withdrawn only counts payouts that were completed; pending payouts are shown apart', () => { expect(joy.withdrawn).toBe(2000); expect(joy.payoutPending).toBe(1000); });
  it('ready to cash out: ₦1,000 or more available and no payout already asked for', () => {
    expect(joy.readyToCashOut).toBe(false);                                                                           // has a payout pending
    const noPending = referrers(shops, ledger.filter((l) => l.status !== 'pending'), NOW).find((r) => r.id === 'joy')!;
    expect(noPending.readyToCashOut).toBe(true); expect(WITHDRAW_MIN).toBe(1000); expect(bola.readyToCashOut).toBe(false);
  });
  it('totals: what is owed (waiting + ready), paid out, and being paid now', () => {
    expect(liability(out)).toEqual({ pending: 3000, available: 4700, owed: 7700, paidOut: 2000, payoutPending: 1000 });
  });
});

describe('referred but not paying yet', () => {
  it('lists referred shops that have not paid, habit first then newest, with who referred them', () => {
    const shops = [shop({ id: 'r', name: 'Referrer' }), shop({ id: 'x', referredBy: 'r', createdAt: ago(9 * D), status: 'trying' }), shop({ id: 'y', referredBy: 'r', createdAt: ago(3 * D), status: 'habit' }),
      shop({ id: 'z', referredBy: 'r', createdAt: ago(1 * D), status: 'trying', tier: 'trial', trialEndsAt: ahead(6 * D) }), shop({ id: 'paid', referredBy: 'r', rewardPaid: true }), shop({ id: 'alone' })];
    const w = referredNotPaying(shops, NOW);
    expect(w.map((x) => x.id)).toEqual(['y', 'z', 'x']); expect(w[0]).toMatchObject({ referrer: 'Referrer', ageDays: 3 }); expect(w[1]).toMatchObject({ trialDaysLeft: 6 });
  });
});

describe('do referred shops pay more often?', () => {
  it('each group as a share of itself; empty groups give no percentage instead of zero', () => {
    const shops = [shop({ id: 'r' }), shop({ id: 'a', referredBy: 'r', rewardPaid: true }), shop({ id: 'b', referredBy: 'r' }), shop({ id: 'c', tier: 'lite', expiresAt: ahead(D) }), shop({ id: 'd' }), shop({ id: 'e' })];
    expect(results(shops, NOW)).toEqual({ referred: { shops: 2, paid: 1, pct: 50 }, organic: { shops: 4, paid: 1, pct: 25 }, sharePct: 33 });
    expect(results([shop({ id: 'only' })], NOW).referred).toEqual({ shops: 0, paid: 0, pct: null }); expect(results([], NOW).sharePct).toBeNull();
  });
});
