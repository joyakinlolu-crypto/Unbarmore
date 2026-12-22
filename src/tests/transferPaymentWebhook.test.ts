/** A plan paid by transfer or bank is a one-off charge with no Paystack plan code: the webhook must still switch the plan on, once, from the details we put on the link. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
    PAYSTACK_SECRET_KEY: 'sk_test_realistic_key_123',
  });
});

const m = vi.hoisted(() => ({ rpc: [] as { fn: string; args: Record<string, unknown> }[], seen: new Set<string>() }));
vi.mock('../db/supabase.js', () => ({
  getBusiness: async () => ({ id: 'b1', name: 'Ada Fabrics', owner_phone: '2348000000001', subscription_tier: 'growth_15k' }),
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
  beforeEach(() => { m.rpc.length = 0; m.seen.clear(); });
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
