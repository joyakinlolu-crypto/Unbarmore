/**
 * Migration 045 (the Lite plan) on a REAL PostgreSQL with every migration applied: the database accepts the plan, downgrades a lapsed Lite shop like any other paid plan,
 * and pays the referrer the same share of Lite's first payment (30% monthly, 20% yearly). The TypeScript rule must agree with the SQL.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';
import { PRICES_NGN, rewardFor } from '../config/plans.js';

const q = (v: string) => `'${v.replace(/'/g, "''")}'`;

describe.skipIf(!pgAvailable())('the Lite plan in the database (migration 045, real PostgreSQL)', () => {
  let pg: ScratchPg; let n = 0;
  beforeAll(async () => { pg = await startScratchPg(); }, 180_000);
  afterAll(async () => { await pg?.stop(); });

  async function shop(extra = '') {
    n++;
    return pg.sql(`INSERT INTO businesses (name, owner_phone${extra ? ', ' + extra.split('=')[0] : ''}) VALUES ('Lite shop ${n}', '23480400000${String(n).padStart(2, '0')}'${extra ? ', ' + extra.split('=')[1] : ''}) RETURNING id`).then((s) => s.split('\n')[0]!);
  }
  async function pair() {
    n++;
    const ref = await pg.sql(`INSERT INTO businesses (name, owner_phone) VALUES ('Referrer ${n}', '23480500000${String(n).padStart(2, '0')}') RETURNING id`).then((s) => s.split('\n')[0]!);
    const kid = await pg.sql(`INSERT INTO businesses (name, owner_phone, referred_by_business_id) VALUES ('Friend ${n}', '23480600000${String(n).padStart(2, '0')}', ${q(ref)}) RETURNING id`).then((s) => s.split('\n')[0]!);
    return { ref, kid };
  }
  async function pay(kid: string, tier: string, cycle: string, amount: number) {
    const ev = await pg.sql(`INSERT INTO billing_events (paystack_reference, business_id, event_type, amount_ngn, status, raw_payload) VALUES (${q(`r${Math.random()}`)}, ${q(kid)}, 'charge.success', ${amount}, 'success', '{}') RETURNING id`).then((s) => s.split('\n')[0]!);
    return pg.sql(`SELECT processed, referral_credited, reward_ngn FROM apply_subscription_payment(${q(ev)}, ${q(kid)}, ${q(tier)}, ${q(cycle)}, ${amount}, 0)`);
  }
  const wallet = (id: string) => pg.sql(`SELECT release_due_referral_rewards(NULL, 'infinity')`).then(() => pg.sql(`SELECT referral_wallet_ngn FROM businesses WHERE id = ${q(id)}`)).then(Number);

  it('accepts the plan name "lite" and still refuses a plan that does not exist', async () => {
    const id = await shop();
    await pg.sql(`UPDATE businesses SET subscription_tier = 'lite' WHERE id = ${q(id)}`);
    expect(await pg.sql(`SELECT subscription_tier FROM businesses WHERE id = ${q(id)}`)).toBe('lite');
    await expect(pg.sql(`UPDATE businesses SET subscription_tier = 'platinum' WHERE id = ${q(id)}`)).rejects.toThrow(/check/i);
    for (const t of ['trial', 'free_limited', 'starter_5k', 'growth_15k']) await pg.sql(`UPDATE businesses SET subscription_tier = ${q(t)} WHERE id = ${q(id)}`);
  });

  it('a payment for Lite puts the shop on Lite, and the referrer earns 30% monthly (₦1,500) or 20% yearly (₦10,000), as the TypeScript rule says', async () => {
    for (const [cycle, amount, expected] of [['monthly', PRICES_NGN.lite.monthly, 1500], ['annual', PRICES_NGN.lite.annual, 10000]] as const) {
      const { ref, kid } = await pair();
      expect(await pay(kid, 'lite', cycle, amount)).toBe(`t|t|${expected}`);
      expect(await pg.sql(`SELECT subscription_tier, billing_cycle FROM businesses WHERE id = ${q(kid)}`)).toBe(`lite|${cycle}`);
      expect(await wallet(ref)).toBe(expected); expect(rewardFor(amount, cycle)).toBe(expected);
    }
  });

  it('a lapsed Lite shop is moved to the free plan after the 3 days of grace, like every paid plan; before that it keeps Lite', async () => {
    const lapsed = await shop(); const grace = await shop(); const fresh = await shop();
    await pg.sql(`UPDATE businesses SET subscription_tier = 'lite', subscription_expires_at = NOW() - INTERVAL '4 days' WHERE id = ${q(lapsed)}`);
    await pg.sql(`UPDATE businesses SET subscription_tier = 'lite', subscription_expires_at = NOW() - INTERVAL '2 days' WHERE id = ${q(grace)}`);
    await pg.sql(`UPDATE businesses SET subscription_tier = 'lite', subscription_expires_at = NOW() + INTERVAL '10 days' WHERE id = ${q(fresh)}`);
    const moved = (await pg.sql(`SELECT downgrade_expired()`)).split('\n');
    expect(moved).toContain(lapsed); expect(moved).not.toContain(grace); expect(moved).not.toContain(fresh);
    expect(await pg.sql(`SELECT subscription_tier FROM businesses WHERE id = ${q(lapsed)}`)).toBe('free_limited');
    expect(await pg.sql(`SELECT subscription_tier FROM businesses WHERE id = ${q(grace)}`)).toBe('lite');
  });

  it('Starter and Growth behave exactly as before (same reward, same downgrade), and the migration can be run twice', async () => {
    const { ref, kid } = await pair();
    expect(await pay(kid, 'starter_5k', 'monthly', 10000)).toBe('t|t|3000'); expect(await wallet(ref)).toBe(3000);
    const sql = fs.readFileSync(new URL('../../supabase/migrations/045_lite_plan.sql', import.meta.url), 'utf8');
    await pg.sql(sql);
    const g = await shop(); await pg.sql(`UPDATE businesses SET subscription_tier = 'growth_15k', subscription_expires_at = NOW() - INTERVAL '5 days' WHERE id = ${q(g)}`);
    expect((await pg.sql(`SELECT downgrade_expired()`)).split('\n')).toContain(g);
  });
});
