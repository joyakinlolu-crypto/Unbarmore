/** Subscribing from the web app: the right amount, the right plan, only for the logged-in owner, and the same details the WhatsApp payment sends (so the bot's payment confirmation upgrades the plan). */
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.JWT_SECRET = 'x'.repeat(40); process.env.SUPABASE_URL = 'http://x.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'x'; process.env.WHATSAPP_DISPLAY_NUMBER = '2348000000000'; });
vi.mock('server-only', () => ({}));
const st = vi.hoisted(() => ({ session: null as null | Record<string, unknown>, biz: null as null | Record<string, unknown>, inserts: [] as { table: string; row: Record<string, unknown> }[], insertMode: 'ok' as 'ok' | 'error' | 'throw' }));
vi.mock('@/lib/auth', () => ({ getSession: async () => st.session, requireSession: async () => st.session, READ_ONLY_MESSAGE: 'ro' }));
vi.mock('@/lib/supabase', () => ({ db: { from: (table: string) => { const c: any = { select: () => c, eq: () => c, maybeSingle: async () => ({ data: st.biz }), insert: async (row: Record<string, unknown>) => { if (st.insertMode === 'throw') throw new Error('db down'); st.inserts.push({ table, row }); return { error: st.insertMode === 'error' ? { message: 'no table' } : null }; } }; return c; } } }));
vi.mock('@/lib/whatsapp', () => ({ botNumber: () => '2348000000000' }));

import { NextRequest } from 'next/server';
import { POST } from '@/app/api/billing/checkout/route';
import { availability, priceOf, resetBrake, startCheckout, tooManyTries } from '@/lib/billing';

const ENV = { PAYSTACK_SECRET_KEY: 'sk_test_realsecretkey123', PAYSTACK_PLAN_STARTER_MONTHLY: 'PLN_starterM12345', PAYSTACK_PLAN_STARTER_ANNUAL: 'PLN_starterA12345', PAYSTACK_PLAN_GROWTH_MONTHLY: 'PLN_growthM12345', PAYSTACK_PLAN_GROWTH_ANNUAL: 'PLN_growthA12345', PAYSTACK_PLAN_LITE_MONTHLY: 'PLN_liteM1234567', PAYSTACK_PLAN_LITE_ANNUAL: 'PLN_liteA1234567', PAYSTACK_PLAN_GROWTH_FOUNDING: 'PLN_founding12345' };
const OLD = { ...process.env };
const calls: { url: string; body: any; auth: string }[] = [];
const biz = (o: Record<string, unknown> = {}) => ({ id: 'b1', name: 'Sunrise Guest House', owner_phone: '2348031234567', subscription_tier: 'free_limited', referral_wallet_ngn: 0, referral_apply_to_renewal: false, ...o });
const session = (o: Record<string, unknown> = {}) => ({ sub: 'u1', business_id: 'b1', role: 'owner', business: biz(), ...o });
const req = (body: unknown, headers: Record<string, string> = {}) => new NextRequest('https://unbarmore.vercel.app/api/billing/checkout', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

beforeEach(() => {
  st.inserts.length = 0; st.insertMode = 'ok'; Object.assign(process.env, ENV); delete process.env.NEXT_PUBLIC_LITE_ENABLED; delete process.env.APP_URL; calls.length = 0; resetBrake();
  st.session = session(); st.biz = biz();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => { calls.push({ url, body: JSON.parse(init.body), auth: init.headers.Authorization }); return { ok: true, status: 200, json: async () => ({ status: true, data: { authorization_url: 'https://checkout.paystack.com/abc123' } }) } as Response; }));
});
afterEach(() => { process.env = { ...OLD }; vi.unstubAllGlobals(); });

describe('the payment link is remembered for the admin', () => {
  it('a link given from the website is saved with plan, period, way of paying, amount, source and Paystack reference; the answer to the browser is unchanged', async () => {
    const r = await POST(req({ tier: 'growth_15k', interval: 'annual', method: 'transfer' }));
    expect(await r.json()).toEqual({ url: 'https://checkout.paystack.com/abc123', amountNgn: 250_000 });
    expect(st.inserts).toHaveLength(1); expect(st.inserts[0]).toMatchObject({ table: 'checkout_attempts', row: { business_id: 'b1', tier: 'growth_15k', cycle: 'annual', method: 'transfer', source: 'web', amount_ngn: 250_000 } });
    expect(st.inserts[0]!.row).toHaveProperty('paystack_reference');
  });
  it('card is saved as card by default', async () => { await POST(req({ tier: 'starter_5k', interval: 'monthly' })); expect(st.inserts[0]!.row).toMatchObject({ method: 'card', tier: 'starter_5k', cycle: 'monthly', amount_ngn: 10_000 }); });
  it('if saving fails (no table yet, or the database is down) the payment still starts, exactly as before', async () => {
    for (const mode of ['error', 'throw'] as const) { st.insertMode = mode; const r = await POST(req({ tier: 'starter_5k', interval: 'monthly' })); expect(r.status, mode).toBe(200); expect(await r.json()).toEqual({ url: 'https://checkout.paystack.com/abc123', amountNgn: 10_000 }); }
  });
  it('nothing is saved when no payment was started (refused, wrong method, or not logged in)', async () => {
    await POST(req({ tier: 'starter_5k', interval: 'monthly', method: 'crypto' })); st.session = null; await POST(req({ tier: 'starter_5k', interval: 'monthly' }));
    expect(st.inserts).toHaveLength(0);
  });
});

describe('paying by card or by bank transfer', () => {
  it('card is the default (a plan that renews itself); transfer is a one-off payment at the same price with NO plan code, so every bank, OPay, Moniepoint and USSD are offered', async () => {
    await POST(req({ tier: 'starter_5k', interval: 'monthly' })); await POST(req({ tier: 'starter_5k', interval: 'monthly', method: 'card' })); await POST(req({ tier: 'starter_5k', interval: 'monthly', method: 'transfer' }));
    expect(calls[0]!.body.plan).toBe('PLN_starterM12345'); expect(calls[1]!.body.plan).toBe('PLN_starterM12345'); expect(calls[0]!.body.metadata.pay_method).toBeUndefined();
    expect(calls[2]!.body.plan).toBeUndefined(); expect(calls[2]!.body).toMatchObject({ amount: 1_000_000, channels: ['card', 'bank_transfer', 'ussd', 'bank'] });
    expect(calls[2]!.body.metadata).toMatchObject({ business_id: 'b1', tier: 'starter_5k', interval: 'monthly', wallet_applied: 0, pay_method: 'transfer' });
  });
  it('any other method is refused before Paystack is called', async () => {
    for (const method of ['crypto', '', 5, null, 'Transfer ']) { const r = await POST(req({ tier: 'starter_5k', interval: 'monthly', method })); expect(r.status, String(method)).toBe(400); }
    expect(calls).toHaveLength(0);
  });
  it('the plans page offers the choice, with the one-line reason for each', async () => {
    const { default: PlanPicker } = await import('@/components/PlanPicker');
    const html = renderToStaticMarkup(<PlanPicker bot="2348000000000" plans={[{ tier: 'starter_5k', name: 'Starter', monthly: 10000, annual: 100000, bullets: ['x'], canMonthly: true, canAnnual: true, state: 'choose' }]} />);
    expect(html).toContain('How will you pay?'); expect(html).toContain('💳 Card'); expect(html).toContain('🏦 Transfer / bank'); expect(html).toContain('Renews itself every period. Only cards are shown.'); expect(html).not.toContain('card, bank transfer or USSD');
  });
});

describe('the payment that is started', () => {
  it('Starter monthly: ₦10,000, in kobo, on the Starter monthly plan, with the details the bot\'s confirmation needs', async () => {
    const r = await POST(req({ tier: 'starter_5k', interval: 'monthly' }));
    expect(r.status).toBe(200); expect(await r.json()).toEqual({ url: 'https://checkout.paystack.com/abc123', amountNgn: 10_000 });
    const c = calls[0]!;
    expect(c.url).toBe('https://api.paystack.co/transaction/initialize'); expect(c.auth).toBe('Bearer sk_test_realsecretkey123');
    expect(c.body).toMatchObject({ email: '2348031234567@wa.unbarmore.com', amount: 1_000_000, currency: 'NGN', plan: 'PLN_starterM12345', callback_url: 'https://unbarmore.vercel.app/plans?paid=1' });
    expect(c.body.metadata).toMatchObject({ business_id: 'b1', tier: 'starter_5k', interval: 'monthly', wallet_applied: 0 });
  });
  it('every plan and period charges the price list and uses its own plan code', async () => {
    process.env.NEXT_PUBLIC_LITE_ENABLED = 'true';
    const want: [string, string, number, string][] = [['lite', 'monthly', 5000, 'PLN_liteM1234567'], ['lite', 'annual', 50000, 'PLN_liteA1234567'], ['starter_5k', 'annual', 100000, 'PLN_starterA12345'], ['growth_15k', 'monthly', 25000, 'PLN_growthM12345'], ['growth_15k', 'annual', 250000, 'PLN_growthA12345']];
    for (const [tier, interval, amount, plan] of want) {
      calls.length = 0; const r = await POST(req({ tier, interval })); expect(r.status, `${tier} ${interval}`).toBe(200);
      expect(calls[0]!.body.amount, `${tier} ${interval}`).toBe(amount * 100); expect(calls[0]!.body.plan).toBe(plan); expect(calls[0]!.body.metadata).toMatchObject({ tier, interval });
    }
  });
  it('the price comes from the server, never from the browser: an amount sent in the request is ignored', async () => {
    await POST(req({ tier: 'growth_15k', interval: 'monthly', amount: 100, amountNgn: 100, price: 1 }));
    expect(calls[0]!.body.amount).toBe(2_500_000);
  });
  it('a shop with a founding price pays it, on the founding plan, only while the window is open and only for Growth monthly', async () => {
    st.biz = biz({ founding_price_ngn: 25000, founding_until: new Date(Date.now() + 86_400_000).toISOString() });
    await POST(req({ tier: 'growth_15k', interval: 'monthly' })); expect(calls[0]!.body.plan).toBe('PLN_founding12345'); expect(calls[0]!.body.amount).toBe(2_500_000);
    calls.length = 0; await POST(req({ tier: 'growth_15k', interval: 'annual' })); expect(calls[0]!.body.plan).toBe('PLN_growthA12345');
    st.biz = biz({ founding_price_ngn: 25000, founding_until: new Date(Date.now() - 86_400_000).toISOString() }); calls.length = 0;
    await POST(req({ tier: 'growth_15k', interval: 'monthly' })); expect(calls[0]!.body.plan).toBe('PLN_growthM12345');
  });
  it('the callback goes to APP_URL when it is set', async () => { process.env.APP_URL = 'https://app.unbarmore.com/'; await POST(req({ tier: 'starter_5k', interval: 'monthly' })); expect(calls[0]!.body.callback_url).toBe('https://app.unbarmore.com/plans?paid=1'); });
  it('the website prices are the prices the checkout charges', () => { expect(priceOf('starter_5k', 'monthly')).toBe(10_000); expect(priceOf('growth_15k', 'annual')).toBe(250_000); expect(priceOf('lite', 'monthly')).toBe(5_000); });
});

describe('who may start a payment, and what is refused', () => {
  it('not logged in: 401. The admin\'s read-only view: 403. Neither reaches the payment service', async () => {
    st.session = null; expect((await POST(req({ tier: 'starter_5k', interval: 'monthly' }))).status).toBe(401);
    st.session = session({ readOnly: true, viewingAs: true }); expect((await POST(req({ tier: 'starter_5k', interval: 'monthly' }))).status).toBe(403);
    expect(calls).toHaveLength(0);
  });
  it('a request from another website is refused; so is one that is not JSON', async () => {
    expect((await POST(req({ tier: 'starter_5k', interval: 'monthly' }, { origin: 'https://evil.example' }))).status).toBe(403);
    expect((await POST(req({ tier: 'starter_5k', interval: 'monthly' }, { origin: 'https://unbarmore.vercel.app' }))).status).toBe(200);
    expect((await POST(req('tier=starter_5k', { 'content-type': 'application/x-www-form-urlencoded' }))).status).toBe(415);
    expect(calls).toHaveLength(1);
  });
  it('an unknown plan, an unknown period, nonsense or an empty body: 400', async () => {
    for (const b of [{ tier: 'platinum', interval: 'monthly' }, { tier: 'starter_5k', interval: 'weekly' }, { tier: 'starter_5k' }, { tier: 5, interval: 'monthly' }, {}, 'not json', { tier: 'free_limited', interval: 'monthly' }])
      expect((await POST(req(b as never))).status, JSON.stringify(b)).toBe(400);
    expect(calls).toHaveLength(0);
  });
  it('Lite cannot be bought while it is not on sale', async () => { const r = await POST(req({ tier: 'lite', interval: 'monthly' })); expect(r.status).toBe(409); expect((await r.json()).error).toBe('plan_unavailable'); expect(calls).toHaveLength(0); });
  it('a shop cannot "buy" a cheaper plan than the one it is on; the same plan (a renewal) and a higher one are fine', async () => {
    st.biz = biz({ subscription_tier: 'growth_15k' });
    expect((await POST(req({ tier: 'starter_5k', interval: 'monthly' }))).status).toBe(409); expect(calls).toHaveLength(0);
    expect((await POST(req({ tier: 'growth_15k', interval: 'monthly' }))).status).toBe(200);
    st.biz = biz({ subscription_tier: 'starter_5k' }); expect((await POST(req({ tier: 'growth_15k', interval: 'annual' }))).status).toBe(200);
  });
  it('a shop that chose to use its referral credit on its plan is sent to WhatsApp, where the credit is taken off (it would be charged in full here)', async () => {
    st.biz = biz({ referral_wallet_ngn: 3000, referral_apply_to_renewal: true });
    const r = await POST(req({ tier: 'starter_5k', interval: 'monthly' })); expect(r.status).toBe(409); expect((await r.json()).error).toBe('wallet'); expect(calls).toHaveLength(0);
    st.biz = biz({ referral_wallet_ngn: 3000, referral_apply_to_renewal: false }); expect((await POST(req({ tier: 'starter_5k', interval: 'monthly' }))).status).toBe(200);
  });
  it('payments not set up (no key, or a placeholder key), or a plan with no real code: a plain "not open yet", never a broken checkout', async () => {
    process.env.PAYSTACK_SECRET_KEY = ''; expect((await (await POST(req({ tier: 'starter_5k', interval: 'monthly' }))).json()).error).toBe('not_live');
    process.env.PAYSTACK_SECRET_KEY = 'sk_test_PLACEHOLDER_value'; expect((await (await POST(req({ tier: 'starter_5k', interval: 'monthly' }))).json()).error).toBe('not_live');
    process.env.PAYSTACK_SECRET_KEY = ENV.PAYSTACK_SECRET_KEY; process.env.PAYSTACK_PLAN_STARTER_MONTHLY = 'PLN_xxx';
    expect((await (await POST(req({ tier: 'starter_5k', interval: 'monthly' }))).json()).error).toBe('plan_unavailable'); expect(calls).toHaveLength(0);
  });
  it('if Paystack refuses or returns something odd: a clear message, no link; a link that is not Paystack\'s is never passed on', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 400, json: async () => ({ status: false, message: 'Invalid key' }) }) as Response));
    const r = await POST(req({ tier: 'starter_5k', interval: 'monthly' })); expect(r.status).toBe(502); const j = await r.json(); expect(j.url).toBeUndefined(); expect(JSON.stringify(j)).not.toMatch(/Invalid key|sk_test/);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ status: true, data: { authorization_url: 'https://evil.example/pay' } }) }) as Response));
    expect((await POST(req({ tier: 'starter_5k', interval: 'monthly' }))).status).toBe(502);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network'); }));
    expect((await POST(req({ tier: 'starter_5k', interval: 'monthly' }))).status).toBe(502);
  });
  it('repeated taps are slowed down', () => { const k = 'brake-test'; const t = Date.now(); for (let i = 0; i < 8; i++) expect(tooManyTries(k, t + i)).toBe(false); expect(tooManyTries(k, t + 9)).toBe(true); expect(tooManyTries(k, t + 11 * 60_000)).toBe(false); });
});

describe('what the page offers', () => {
  it('only plans that can really be paid for are enabled; Lite is not offered until it is on sale', () => {
    const a = availability(); expect(a.starter_5k).toEqual({ monthly: true, annual: true }); expect(a.lite).toEqual({ monthly: false, annual: false });
    process.env.NEXT_PUBLIC_LITE_ENABLED = 'true'; expect(availability().lite).toEqual({ monthly: true, annual: true });
    process.env.PAYSTACK_PLAN_GROWTH_ANNUAL = ''; expect(availability().growth_15k).toEqual({ monthly: true, annual: false });
  });
  const page = async (tier: string, q: { paid?: string } = {}, readOnly = false) => { st.session = session({ business: biz({ subscription_tier: tier }), readOnly }); const { default: Plans } = await import('@/app/(app)/plans/page'); return renderToStaticMarkup(await Plans({ searchParams: Promise.resolve(q) })); };
  it('a free shop sees Starter (recommended) and Growth with real prices; no Lite while it is off', async () => {
    const h = await page('free_limited');
    expect(h).toContain('Recommended'); expect(h).toContain('₦10,000'); expect(h).toContain('₦25,000'); expect(h).toContain('₦100,000/year'); expect(h).not.toContain('Lite'); expect(h).toContain('Pay monthly');
  });
  it('with Lite on sale it is shown, and says what it lacks', async () => { process.env.NEXT_PUBLIC_LITE_ENABLED = 'true'; const h = await page('free_limited'); expect(h).toContain('₦5,000'); expect(h).toContain('No sales videos, no Sunday report and no brand colour'); });
  it('a Starter shop sees "Your plan" with Renew, and Growth to upgrade to', async () => { const h = await page('starter_5k'); expect(h).toContain('Your plan'); expect(h).toContain('Renew monthly'); expect(h).toContain('Pay monthly'); });
  it('a Growth shop is told the lower plans are lower', async () => { const h = await page('growth_15k'); expect(h).toContain('You are already on a higher plan.'); });
  it('after paying: a thank-you that says the plan switches on within a minute', async () => { expect(await page('free_limited', { paid: '1' })).toContain('Your payment is being confirmed'); expect(await page('free_limited')).not.toContain('Your payment is being confirmed'); });
  it('the admin\'s read-only view shows no pay buttons', async () => { const h = await page('free_limited', {}, true); expect(h).toContain('Read-only admin view'); expect(h).not.toContain('Pay monthly'); });
  it('a plan whose online payment is not open yet says so and offers WhatsApp, instead of a dead button', async () => { process.env.PAYSTACK_PLAN_STARTER_ANNUAL = ''; const h = await page('free_limited'); expect(h).toContain('opens very soon'); expect(h).toContain('Pay in WhatsApp now'); });
});

describe('startCheckout is the only place that talks to the payment service', () => {
  it('a business object missing optional columns (older database) still works', async () => {
    const r = await startCheckout({ id: 'b1', name: 'X Shop', owner_phone: '2348000000001', subscription_tier: 'trial' }, 'starter_5k', 'monthly', 'https://x.test');
    expect(r.ok).toBe(true);
  });
});
