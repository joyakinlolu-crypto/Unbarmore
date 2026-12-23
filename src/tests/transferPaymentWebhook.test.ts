/** A plan paid by transfer or bank is a one-off charge with no Paystack plan code: the webhook must still switch the plan on, once, from the details we put on the link. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
    PAYSTACK_SECRET_KEY: 'sk_test_realistic_key_123',
  });
});

const m = vi.hoisted(() => ({ rpc: [] as { fn: string; args: Record<string, unknown> }[], seen: new Set<string>(), alerts: [] as string[], founding: null as number | null }));
vi.mock('../lib/alerts.js', () => ({ alertAdmin: async (_k: string, title: string, detail: string) => { m.alerts.push(`${title} | ${detail}`); return 'sent'; } }));
vi.mock('../db/supabase.js', () => ({
  getBusiness: async () => ({ id: 'b1', name: 'Ada Fabrics', owner_phone: '2348000000001', subscription_tier: 'growth_15k', founding_price_ngn: m.founding }),
  db: {
    rpc: async (fn: string, args: Record<string, unknown>) => { m.rpc.push({ fn, args }); return { data: [{ processed: true, referrer_id: null, referral_credited: false, reward_ngn: 0, available_at: null }], error: null }; },
    from: () => ({
      upsert: (row: { event_type: string; paystack_reference: string }) => ({ select: () => ({ maybeSingle: async () => { const k = `${row.event_type}|${row.paystack_reference}`; if (m.seen.has(k)) return { data: null, error: null }; m.seen.add(k); return { data: { id: `evt-${m.seen.size}` }, error: null }; } }) }),
      update: () => ({ eq: async () => ({}) }),
    }),
  },
}));

const { handlePaystackEvent } = await import('../services/paystack.js');
const paid = (reference: string, amountNgn: number, metadata: Record<string, unknown>) => ({ event: 'charge.success', data: { reference, amount: amountNgn * 100, status: 'success', customer: { customer_code: 'CUS_x', email: '2348000000001@wa.unbarmore.com' }, metadata } });

describe('a plan paid by transfer or bank (no Paystack plan code)', () => {
  beforeEach(() => { m.rpc.length = 0; m.seen.clear(); m.alerts.length = 0; m.founding = null; });
  it('switches the plan on from the tier and period on the link, with the amount paid', async () => {
    const out = await handlePaystackEvent(paid('t1', 25_000, { business_id: 'b1', tier: 'growth_15k', interval: 'monthly', wallet_applied: 0, pay_method: 'transfer' }));
    expect(out).toMatchObject({ tier: 'growth_15k', interval: 'monthly', amountNgn: 25_000 });
    expect(m.rpc).toHaveLength(1); expect(m.rpc[0]).toMatchObject({ fn: 'apply_subscription_payment', args: { p_business_id: 'b1', p_tier: 'growth_15k', p_cycle: 'monthly', p_amount_ngn: 25_000, p_wallet_applied: 0 } });
  });
  it('a yearly Lite payment works the same way', async () => {
    await handlePaystackEvent(paid('t2', 50_000, { business_id: 'b1', tier: 'lite', interval: 'annual', wallet_applied: 0, pay_method: 'transfer' }));
    expect(m.rpc[0]!.args).toMatchObject({ p_tier: 'lite', p_cycle: 'annual', p_amount_ngn: 50_000 });
  });
  it('the same notification delivered twice switches it on once', async () => {
    const e = paid('t3', 25_000, { business_id: 'b1', tier: 'growth_15k', interval: 'monthly', wallet_applied: 0, pay_method: 'transfer' });
    await handlePaystackEvent(e); expect(await handlePaystackEvent(e)).toBeNull(); expect(m.rpc).toHaveLength(1);
  });
});

describe('the amount must cover the plan (a Paystack plan with a wrong amount must not switch a plan on)', () => {
  beforeEach(() => { m.rpc.length = 0; m.seen.clear(); m.alerts.length = 0; m.founding = null; });
  const meta = (tier: string, interval: string, wallet = 0) => ({ business_id: 'b1', tier, interval, wallet_applied: wallet });
  it('the exact price of every plan and period is accepted', async () => {
    const prices: [string, string, number][] = [['lite', 'monthly', 5_000], ['lite', 'annual', 50_000], ['starter_5k', 'monthly', 10_000], ['starter_5k', 'annual', 100_000], ['growth_15k', 'monthly', 25_000], ['growth_15k', 'annual', 250_000]];
    for (const [tier, interval, amount] of prices) expect(await handlePaystackEvent(paid(`ok-${tier}-${interval}`, amount, meta(tier, interval))), `${tier} ${interval}`).toMatchObject({ tier, interval, amountNgn: amount });
    expect(m.rpc).toHaveLength(6); expect(m.alerts).toHaveLength(0);
  });
  it('a payment below the price is NOT applied: nothing is switched on, and the owner is told what was paid, what the plan costs and the reference', async () => {
    expect(await handlePaystackEvent(paid('low1', 500, meta('lite', 'monthly')))).toBeNull();
    expect(await handlePaystackEvent(paid('low2', 24_000, meta('growth_15k', 'monthly')))).toBeNull();
    expect(await handlePaystackEvent(paid('low3', 10_000, meta('starter_5k', 'annual')))).toBeNull();
    expect(m.rpc).toHaveLength(0); expect(m.alerts).toHaveLength(3);
    expect(m.alerts[0]).toContain('Payment too small for the plan: NOT applied (Ada Fabrics)'); expect(m.alerts[0]).toContain('Paid ₦500 for lite monthly, which costs ₦5,000'); expect(m.alerts[0]).toContain('Reference low1');
  });
  it('referral wallet credit counts toward the price: ₦7,000 paid plus ₦3,000 wallet is a full ₦10,000 Starter month; ₦6,000 plus ₦3,000 is not', async () => {
    expect(await handlePaystackEvent(paid('w1', 7_000, meta('starter_5k', 'monthly', 3_000)))).toMatchObject({ tier: 'starter_5k' });
    expect(await handlePaystackEvent(paid('w2', 6_000, meta('starter_5k', 'monthly', 3_000)))).toBeNull();
  });
  it('a founding shop that locked a lower Growth monthly price may pay that price (even after the founding window closed), but not less; the list price still stands for yearly', async () => {
    m.founding = 15_000;
    expect(await handlePaystackEvent(paid('f1', 15_000, meta('growth_15k', 'monthly')))).toMatchObject({ amountNgn: 15_000 });
    expect(await handlePaystackEvent(paid('f2', 14_000, meta('growth_15k', 'monthly')))).toBeNull();
    expect(await handlePaystackEvent(paid('f3', 15_000, meta('growth_15k', 'annual')))).toBeNull();
    m.founding = 99_999; expect(await handlePaystackEvent(paid('f4', 24_000, meta('growth_15k', 'monthly')))).toBeNull();    // a "locked" price above the list never raises the bar above the list
    expect(await handlePaystackEvent(paid('f5', 25_000, meta('growth_15k', 'monthly')))).toMatchObject({ amountNgn: 25_000 });
  });
  it('a founding price never lowers the bar for another plan', async () => {
    m.founding = 1_000; expect(await handlePaystackEvent(paid('g1', 2_000, meta('starter_5k', 'monthly')))).toBeNull(); expect(await handlePaystackEvent(paid('g2', 2_000, meta('lite', 'monthly')))).toBeNull();
  });
  it('a refused payment is still recorded once (so a replay is ignored) and an alert is not sent twice for the same reference', async () => {
    const e = paid('dup1', 500, meta('lite', 'monthly')); await handlePaystackEvent(e); expect(await handlePaystackEvent(e)).toBeNull(); expect(m.alerts).toHaveLength(1); expect(m.rpc).toHaveLength(0);
  });
});
