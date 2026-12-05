/**
 * Migration 033 on a REAL PostgreSQL (all migrations applied): referral rewards are HELD (14 days monthly, 30 days yearly), cannot be withdrawn while held,
 * release by themselves, and are cancelled / taken back when the friend's payment is refunded, reversed or disputed, without ever making a wallet negative.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';
import { REFERRAL } from '../config/plans.js';

const q = (v: string) => `'${v.replace(/'/g, "''")}'`;

describe.skipIf(!pgAvailable())('referral withdrawal hold + reversal protection (migration 033, real PostgreSQL)', () => {
  let pg: ScratchPg; let n = 0;
  beforeAll(async () => { pg = await startScratchPg(); }, 180_000);
  afterAll(async () => { await pg?.stop(); });

  async function pair() {
    n++;
    const ref = await pg.sql(`INSERT INTO businesses (name, owner_phone) VALUES ('Referrer ${n}', '23480200${n.toString().padStart(5, '0')}') RETURNING id`).then((s) => s.split('\n')[0]!);
    const kid = await pg.sql(`INSERT INTO businesses (name, owner_phone, referred_by_business_id) VALUES ('Friend ${n}', '23480300${n.toString().padStart(5, '0')}', ${q(ref)}) RETURNING id`).then((s) => s.split('\n')[0]!);
    return { ref, kid };
  }
  /** Records the charge.success event and applies the payment. Returns "processed|credited|reward". */
  async function pay(kid: string, tier: string, cycle: string, amount: number, walletUsed = 0, reference = `pay-${Math.random()}`) {
    const ev = await pg.sql(`INSERT INTO billing_events (paystack_reference, business_id, event_type, amount_ngn, status, raw_payload) VALUES (${q(reference)}, ${q(kid)}, 'charge.success', ${amount}, 'success', '{}') RETURNING id`).then((s) => s.split('\n')[0]!);
    const out = await pg.sql(`SELECT processed, referral_credited, reward_ngn FROM apply_subscription_payment(${q(ev)}, ${q(kid)}, ${q(tier)}, ${q(cycle)}, ${amount}, ${walletUsed})`);
    return { out, reference };
  }
  const reversal = (reference: string, event: string, kind = 'refund', amount: number | null = null) =>
    pg.sql(`SELECT outcome FROM apply_payment_reversal(NULL, ${q(reference)}, ${q(kind)}, ${q(event)}, ${amount ?? 'NULL'})`);
  const wallet = (id: string) => pg.sql(`SELECT referral_wallet_ngn FROM businesses WHERE id = ${q(id)}`).then(Number);
  const release = (id: string | null, at = 'NOW()') => pg.sql(`SELECT release_due_referral_rewards(${id ? q(id) : 'NULL'}, ${at})`).then(Number);
  const state = (ref: string) => pg.sql(`SELECT hold_state FROM referral_ledger WHERE payment_reference = ${q(ref)} AND entry_type = 'referrer_bonus'`);
  const summary = (id: string) => pg.sql(`SELECT referral_summary(${q(id)})`).then((s) => JSON.parse(s) as Record<string, number | string | null>);
  const withdraw = (id: string) => pg.sql(`SELECT ok, reason FROM request_payout(${q(id)}, 'GTBank', '0123456789')`);
  const days = (id: string) => pg.sql(`SELECT round(extract(epoch FROM (available_at - created_at)) / 86400) FROM referral_ledger WHERE business_id = ${q(id)} AND entry_type = 'referrer_bonus'`).then(Number);

  it.each([
    ['starter_5k', 'monthly', 10000, 3000, 14],
    ['growth_15k', 'monthly', 25000, 7500, 14],
    ['starter_5k', 'annual', 100000, 20000, 30],
    ['growth_15k', 'annual', 250000, 50000, 30],
  ])('%s %s ₦%i: reward ₦%i is PENDING for %i days, not in the wallet', async (tier, cycle, amount, reward, hold) => {
    const { ref, kid } = await pair();
    expect((await pay(kid, tier, cycle, amount)).out).toBe(`t|t|${reward}`);
    expect(await wallet(ref)).toBe(0);                          // nothing withdrawable yet
    const s = await summary(ref);
    expect(Number(s.pending)).toBe(reward);
    expect(Number(s.available)).toBe(0);
    expect(await days(ref)).toBe(hold);
    expect(hold).toBe(REFERRAL.HOLD_DAYS[cycle as 'monthly' | 'annual']);   // SQL and TypeScript agree
  });

  it('release boundaries: nothing at 14 days minus a second, released at exactly 14 days; yearly at 30', async () => {
    const m = await pair(); await pay(m.kid, 'starter_5k', 'monthly', 10000);
    const a = await pair(); await pay(a.kid, 'starter_5k', 'annual', 100000);
    const at = (id: string) => pg.sql(`SELECT available_at FROM referral_ledger WHERE business_id = ${q(id)} AND entry_type = 'referrer_bonus'`).then((s) => `'${s}'::timestamptz`);
    expect(await release(m.ref, `${await at(m.ref)} - interval '1 second'`)).toBe(0);
    expect(await wallet(m.ref)).toBe(0);
    expect(await release(m.ref, await at(m.ref))).toBe(1);
    expect(await wallet(m.ref)).toBe(3000);
    // yearly: still held on day 14 and day 29, released on day 30
    expect(await release(a.ref, `NOW() + interval '14 days'`)).toBe(0);
    expect(await release(a.ref, `NOW() + interval '29 days 23 hours'`)).toBe(0);
    expect(await release(a.ref, `NOW() + interval '30 days 1 minute'`)).toBe(1);
    expect(await wallet(a.ref)).toBe(20000);
  });

  it('release happens once only, however many times it runs', async () => {
    const { ref, kid } = await pair(); await pay(kid, 'starter_5k', 'monthly', 10000);
    const later = `NOW() + interval '15 days'`;
    expect(await release(null, later)).toBeGreaterThanOrEqual(1);
    expect(await release(null, later)).toBe(0);
    expect(await release(ref, later)).toBe(0);
    expect(await wallet(ref)).toBe(3000);
  });

  it('a withdrawal against a pending reward is refused; after release the normal rules apply', async () => {
    const { ref, kid } = await pair(); await pay(kid, 'starter_5k', 'monthly', 10000);
    expect(await withdraw(ref)).toBe('f|below_minimum');
    await release(ref, `NOW() + interval '15 days'`);
    expect(await withdraw(ref)).toBe('t|ok');
    expect(await wallet(ref)).toBe(0);
  });

  it('wallet money that was already there stays withdrawable, with a pending reward beside it', async () => {
    const { ref, kid } = await pair();
    await pg.sql(`UPDATE businesses SET referral_wallet_ngn = 2500 WHERE id = ${q(ref)}`);   // an older balance
    await pay(kid, 'starter_5k', 'monthly', 10000);
    expect(await wallet(ref)).toBe(2500);
    expect(await withdraw(ref)).toBe('t|ok');
    expect(Number((await summary(ref)).pending)).toBe(3000);                                     // the new reward is still held
  });

  it('duplicate payment webhook and a second payment create one reward only', async () => {
    const { ref, kid } = await pair();
    const first = await pay(kid, 'starter_5k', 'monthly', 10000, 0, 'dup-1');
    expect(first.out).toBe('t|t|3000');
    const again = await pg.sql(`SELECT processed FROM apply_subscription_payment((SELECT id FROM billing_events WHERE paystack_reference = 'dup-1'), ${q(kid)}, 'starter_5k', 'monthly', 10000, 0)`);
    expect(again).toBe('f');
    expect((await pay(kid, 'growth_15k', 'annual', 250000)).out).toBe('t|f|0');            // upgrade / yearly switch earns nothing more
    expect(await pg.sql(`SELECT count(*) FROM referral_ledger WHERE business_id = ${q(ref)} AND entry_type = 'referrer_bonus'`)).toBe('1');
  });

  it('wallet-funded first payment: the reward uses cash + wallet, and is held the same', async () => {
    const { ref, kid } = await pair();
    await pg.sql(`UPDATE businesses SET referral_wallet_ngn = 1000 WHERE id = ${q(kid)}`);
    expect((await pay(kid, 'starter_5k', 'monthly', 9000, 1000)).out).toBe('t|t|3000');
    expect(Number((await summary(ref)).pending)).toBe(3000);
    expect(await wallet(ref)).toBe(0);
  });

  it('refund processed while the reward is HELD: reward cancelled, wallet untouched, never released', async () => {
    const { ref, kid } = await pair(); const { reference } = await pay(kid, 'starter_5k', 'monthly', 10000);
    expect(await reversal(reference, 'refund.pending')).toBe('frozen');
    expect(await release(ref, `NOW() + interval '20 days'`)).toBe(0);                          // frozen while the refund is open
    expect(await reversal(reference, 'refund.processed')).toBe('reversed_held');
    expect(await state(reference)).toBe('reversed');
    expect(await release(ref, `NOW() + interval '40 days'`)).toBe(0);
    expect(await wallet(ref)).toBe(0);
    const s = await summary(ref);
    expect(Number(s.reversed)).toBe(3000); expect(Number(s.pending)).toBe(0);
  });

  it('refund failed: the reward carries on and releases on time', async () => {
    const { ref, kid } = await pair(); const { reference } = await pay(kid, 'starter_5k', 'monthly', 10000);
    await reversal(reference, 'refund.pending');
    expect(await reversal(reference, 'refund.failed')).toBe('unfrozen');
    expect(await release(ref, `NOW() + interval '15 days'`)).toBe(1);
    expect(await wallet(ref)).toBe(3000);
  });

  it('refund processed AFTER release: taken back from the wallet, ledger shows it, wallet not negative', async () => {
    const { ref, kid } = await pair(); const { reference } = await pay(kid, 'starter_5k', 'monthly', 10000);
    await release(ref, `NOW() + interval '15 days'`);
    expect(await wallet(ref)).toBe(3000);
    expect(await reversal(reference, 'refund.processed')).toBe('reversed_available');
    expect(await wallet(ref)).toBe(0);
    expect(await pg.sql(`SELECT count(*) FROM referral_ledger WHERE business_id = ${q(ref)} AND entry_type = 'reward_reversal' AND amount_ngn = -3000`)).toBe('1');
    expect(await state(reference)).toBe('reversed');
  });

  it('refund AFTER the money was withdrawn: flagged for review, wallet never negative, nothing taken twice', async () => {
    const { ref, kid } = await pair(); const { reference } = await pay(kid, 'starter_5k', 'monthly', 10000);
    await release(ref, `NOW() + interval '15 days'`);
    expect(await withdraw(ref)).toBe('t|ok');
    expect(await reversal(reference, 'refund.processed')).toBe('needs_review');
    expect(await wallet(ref)).toBe(0);
    expect(await state(reference)).toBe('review');
    expect(Number((await summary(ref)).review)).toBe(3000);
    expect(await reversal(reference, 'refund.processed')).toBe('stale');                        // the same event again changes nothing
    expect(await pg.sql(`SELECT count(*) FROM referral_ledger WHERE business_id = ${q(ref)} AND entry_type = 'reward_reversal'`)).toBe('0');
  });

  it('refund when only PART of the reward is still in the wallet: whole reward flagged, wallet keeps what it has', async () => {
    const { ref, kid } = await pair(); const { reference } = await pay(kid, 'starter_5k', 'monthly', 10000);
    await release(ref, `NOW() + interval '15 days'`);
    await pg.sql(`UPDATE businesses SET referral_wallet_ngn = 1000 WHERE id = ${q(ref)}`);   // some was used
    expect(await reversal(reference, 'refund.processed')).toBe('needs_review');
    expect(await wallet(ref)).toBe(1000);
  });

  it('out-of-order webhooks: refund processed BEFORE the payment is applied → the reward is born reversed', async () => {
    const { ref, kid } = await pair();
    expect(await reversal('early-ref', 'refund.processed')).toBe('no_reward');
    expect((await pay(kid, 'starter_5k', 'monthly', 10000, 0, 'early-ref')).out).toBe('t|f|0');
    expect(await state('early-ref')).toBe('reversed');
    expect(await release(ref, `NOW() + interval '40 days'`)).toBe(0);
    expect(await wallet(ref)).toBe(0);
  });

  it('out-of-order refund events: a late "pending" or "processing" after "processed" changes nothing; duplicates are harmless', async () => {
    const { ref, kid } = await pair(); const { reference } = await pay(kid, 'starter_5k', 'monthly', 10000);
    expect(await reversal(reference, 'refund.processed')).toBe('reversed_held');
    expect(await reversal(reference, 'refund.pending')).toBe('stale');
    expect(await reversal(reference, 'refund.processing')).toBe('stale');
    expect(await reversal(reference, 'refund.processed')).toBe('stale');
    expect(await state(reference)).toBe('reversed');
    expect(await wallet(ref)).toBe(0);
  });

  it('a failed event cannot un-reverse a processed refund (processed then failed in the wrong order)', async () => {
    const { reference, } = await (async () => { const { kid } = await pair(); return pay(kid, 'starter_5k', 'monthly', 10000); })();
    await reversal(reference, 'refund.processing');
    expect(await reversal(reference, 'refund.processed')).toBe('reversed_held');
    expect(await reversal(reference, 'refund.failed')).toBe('stale');
    expect(await state(reference)).toBe('reversed');
  });

  it('dispute: freezes the reward; resolving it needs a person; dismiss releases it, reverse takes it back', async () => {
    const a = await pair(); const pa = await pay(a.kid, 'starter_5k', 'monthly', 10000);
    expect(await reversal(pa.reference, 'charge.dispute.create', 'dispute')).toBe('frozen');
    expect(await release(a.ref, `NOW() + interval '20 days'`)).toBe(0);
    expect(Number((await summary(a.ref)).disputed)).toBe(3000);
    expect(await reversal(pa.reference, 'charge.dispute.resolve', 'dispute')).toBe('needs_decision');
    expect(await release(a.ref, `NOW() + interval '20 days'`)).toBe(0);                          // still waits for a person
    expect(await pg.sql(`SELECT outcome FROM settle_payment_reversal(${q(pa.reference)}, 'dismiss')`)).toBe('dismissed');
    expect(await release(a.ref, `NOW() + interval '20 days'`)).toBe(1);
    expect(await wallet(a.ref)).toBe(3000);

    const b = await pair(); const pb = await pay(b.kid, 'starter_5k', 'monthly', 10000);
    await reversal(pb.reference, 'charge.dispute.create', 'dispute');
    expect(await pg.sql(`SELECT outcome FROM settle_payment_reversal(${q(pb.reference)}, 'reverse')`)).toBe('reversed_held');
    expect(await wallet(b.ref)).toBe(0);
  });

  it('a partial refund is not decided by the machine: it waits for a person', async () => {
    const { ref, kid } = await pair(); const { reference } = await pay(kid, 'starter_5k', 'monthly', 10000);
    expect(await reversal(reference, 'refund.processed', 'refund', 4000)).toBe('partial_refund_review');
    expect(await release(ref, `NOW() + interval '20 days'`)).toBe(0);
    expect(await state(reference)).toBe('held');
  });

  it('closing a flagged review records the note and clears it from the review total', async () => {
    const { ref, kid } = await pair(); const { reference } = await pay(kid, 'starter_5k', 'monthly', 10000);
    await release(ref, `NOW() + interval '15 days'`); await withdraw(ref);
    await reversal(reference, 'refund.processed');
    const id = await pg.sql(`SELECT id FROM referral_ledger WHERE payment_reference = ${q(reference)} AND entry_type = 'referrer_bonus'`);
    expect(await pg.sql(`SELECT close_referral_review(${q(id)}, 'recovered from next payout')`)).toBe('t');
    expect(Number((await summary(ref)).review)).toBe(0);
  });

  it('existing wallet balances and old rewards are untouched: an old-style reward row (no hold) is not held, not summed as pending, not reversed by mistake', async () => {
    const { ref } = await pair();
    await pg.sql(`UPDATE businesses SET referral_wallet_ngn = 5000 WHERE id = ${q(ref)}`);
    await pg.sql(`INSERT INTO referral_ledger (business_id, entry_type, amount_ngn, notes) VALUES (${q(ref)}, 'referrer_bonus', 5000, 'old reward')`);
    expect(await release(ref, `NOW() + interval '90 days'`)).toBe(0);
    expect(await wallet(ref)).toBe(5000);
    const s = await summary(ref);
    expect(Number(s.pending)).toBe(0); expect(Number(s.available)).toBe(5000);
    expect(await pg.sql(`SELECT outcome FROM reverse_referral_reward('unknown-ref')`)).toBe('no_reward');
  });

  it('CONCURRENT: a withdrawal and a release at the same moment never double-count or lose money', async () => {
    for (let i = 0; i < 6; i++) {
      const { ref, kid } = await pair(); await pay(kid, 'starter_5k', 'monthly', 10000);
      await pg.sql(`UPDATE businesses SET referral_wallet_ngn = 1500 WHERE id = ${q(ref)}`);
      const r = await pg.parallel([
        `SELECT ok FROM request_payout(${q(ref)}, 'GTBank', '0123456789')`,
        `SELECT release_due_referral_rewards(${q(ref)}, NOW() + interval '15 days')`,
        `SELECT release_due_referral_rewards(${q(ref)}, NOW() + interval '15 days')`,
      ]);
      expect(r.every((x) => x.ok)).toBe(true);
      const w = await wallet(ref);
      const paidOut = Number(await pg.sql(`SELECT coalesce(sum(-amount_ngn), 0) FROM referral_ledger WHERE business_id = ${q(ref)} AND entry_type = 'cash_payout' AND status = 'pending'`));
      expect(w + paidOut).toBe(4500);                                    // 1,500 old + 3,000 reward, once, whichever got there first
      expect(w).toBeGreaterThanOrEqual(0);
    }
  });

  it('CONCURRENT: a refund and a release at the same moment — the reward is either released-then-taken-back or never released, never both', async () => {
    for (let i = 0; i < 6; i++) {
      const { ref, kid } = await pair(); const { reference } = await pay(kid, 'starter_5k', 'monthly', 10000);
      await pg.parallel([
        `SELECT release_due_referral_rewards(${q(ref)}, NOW() + interval '15 days')`,
        `SELECT outcome FROM apply_payment_reversal(NULL, ${q(reference)}, 'refund', 'refund.processed', NULL)`,
      ]);
      expect(await wallet(ref)).toBe(0);
      expect(await state(reference)).toBe('reversed');
    }
  });

  it('no automatic reversal can make any wallet negative (the database constraint is the last line)', async () => {
    expect(await pg.sql(`SELECT count(*) FROM businesses WHERE referral_wallet_ngn < 0`)).toBe('0');
  });
});
