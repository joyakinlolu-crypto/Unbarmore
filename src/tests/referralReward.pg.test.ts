/**
 * Migration 032 on a REAL PostgreSQL (all migrations applied): the referrer earns 30% of the friend's first payment when they pay monthly and 20% when they
 * pay yearly, once, and only for the two paid plans. Expected amounts are worked out by hand in the comments.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';
import { rewardFor } from '../config/plans.js';

const q = (v: string) => `'${v.replace(/'/g, "''")}'`;

describe.skipIf(!pgAvailable())('referral reward 30% monthly / 20% yearly (migration 032, real PostgreSQL)', () => {
  let pg: ScratchPg; let n = 0;
  beforeAll(async () => { pg = await startScratchPg(); }, 180_000);
  afterAll(async () => { await pg?.stop(); });

  async function pair() {
    n++;
    const ref = await pg.sql(`INSERT INTO businesses (name, owner_phone) VALUES ('Referrer ${n}', '23480200000${n.toString().padStart(2, '0')}') RETURNING id`).then((s) => s.split('\n')[0]!);
    const kid = await pg.sql(`INSERT INTO businesses (name, owner_phone, referred_by_business_id) VALUES ('Friend ${n}', '23480300000${n.toString().padStart(2, '0')}', ${q(ref)}) RETURNING id`).then((s) => s.split('\n')[0]!);
    return { ref, kid };
  }
  async function pay(kid: string, tier: string, cycle: string, amount: number, wallet = 0, ref = `r${Math.random()}`) {
    const ev = await pg.sql(`INSERT INTO billing_events (paystack_reference, business_id, event_type, amount_ngn, status, raw_payload) VALUES (${q(ref)}, ${q(kid)}, 'charge.success', ${amount}, 'success', '{}') RETURNING id`).then((s) => s.split('\n')[0]!);
    return pg.sql(`SELECT processed, referral_credited, reward_ngn FROM apply_subscription_payment(${q(ev)}, ${q(kid)}, ${q(tier)}, ${q(cycle)}, ${amount}, ${wallet})`);
  }
  // Since migration 033 a reward is held before it reaches the wallet; this file is about the AMOUNT, so release everything due first (the hold itself is tested in referralHold.pg.test.ts).
  const wallet = (id: string) => pg.sql(`SELECT release_due_referral_rewards(NULL, 'infinity')`).then(() => pg.sql(`SELECT referral_wallet_ngn FROM businesses WHERE id = ${q(id)}`)).then(Number);

  it.each([
    ['starter_5k', 'monthly', 10000, 3000],     // 10,000 × 30%
    ['growth_15k', 'monthly', 25000, 7500],     // 25,000 × 30%
    ['starter_5k', 'annual', 100000, 20000],    // 100,000 × 20%
    ['growth_15k', 'annual', 250000, 50000],    // 250,000 × 20%
  ])('%s %s at ₦%i pays the referrer ₦%i, and the TypeScript rule agrees', async (tier, cycle, amount, expected) => {
    const { ref, kid } = await pair();
    expect(await pay(kid, tier, cycle, amount)).toBe(`t|t|${expected}`);
    expect(await wallet(ref)).toBe(expected);
    expect(rewardFor(amount, cycle as 'monthly' | 'annual')).toBe(expected);
    expect(await pg.sql(`SELECT count(*) FROM referral_ledger WHERE business_id = ${q(ref)} AND entry_type = 'referrer_bonus' AND amount_ngn = ${expected}`)).toBe('1');
  });

  it('only the FIRST payment earns: a second payment, or a later switch to yearly, adds nothing', async () => {
    const { ref, kid } = await pair();
    await pay(kid, 'starter_5k', 'monthly', 10000);
    expect(await pay(kid, 'starter_5k', 'annual', 100000)).toBe('t|f|0');
    expect(await wallet(ref)).toBe(3000);
  });

  it('a founding Growth price of ₦15,000 earns 30% of what was paid (₦4,500), not a fixed ₦7,500', async () => {
    const { ref, kid } = await pair();
    expect(await pay(kid, 'growth_15k', 'monthly', 15000)).toBe('t|t|4500');
    expect(await wallet(ref)).toBe(4500);
  });

  it('wallet money used on the first payment still counts as part of its value (₦9,000 cash + ₦1,000 wallet = ₦10,000 → ₦3,000)', async () => {
    const { ref, kid } = await pair();
    await pg.sql(`UPDATE businesses SET referral_wallet_ngn = 1000 WHERE id = ${q(kid)}`);
    expect(await pay(kid, 'starter_5k', 'monthly', 9000, 1000)).toBe('t|t|3000');
    expect(await wallet(ref)).toBe(3000);
    expect(await wallet(kid)).toBe(0);
  });

  it('no reward below ₦5,000, for a business with no referrer, or twice for the same payment', async () => {
    const a = await pair();
    expect(await pay(a.kid, 'starter_5k', 'monthly', 4000)).toBe('t|f|0');
    expect(await wallet(a.ref)).toBe(0);
    const lone = await pg.sql(`INSERT INTO businesses (name, owner_phone) VALUES ('Lone', '2348040000001') RETURNING id`).then((s) => s.split('\n')[0]!);
    expect(await pay(lone, 'starter_5k', 'monthly', 10000)).toBe('t|f|0');
    const b = await pair();
    await pay(b.kid, 'starter_5k', 'monthly', 10000, 0, 'same-ref');
    const dup = await pg.sql(`SELECT processed FROM apply_subscription_payment((SELECT id FROM billing_events WHERE paystack_reference = 'same-ref'), ${q(b.kid)}, 'starter_5k', 'monthly', 10000, 0)`);
    expect(dup).toBe('f'); expect(await wallet(b.ref)).toBe(3000);
  });

  it('the friend is not paid (only the referrer)', async () => {
    const { kid } = await pair();
    await pay(kid, 'starter_5k', 'monthly', 10000);
    expect(await wallet(kid)).toBe(0);
  });
});
