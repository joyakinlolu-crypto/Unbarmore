import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x', PAYSTACK_SECRET_KEY: 'sk_test_realkey_12345', PAYSTACK_PLAN_LITE_MONTHLY: 'PLN_lite_monthly_1', PAYSTACK_PLAN_LITE_ANNUAL: 'PLN_lite_annual_1', PAYSTACK_PLAN_STARTER_MONTHLY: 'PLN_starter_monthly_1' }); });

import { isPaidTierId, PAID_TIERS, PLAN_NAME, PLAN_RANK, PLANS, PRICES_NGN, rewardForTier } from '../config/plans.js';
import { liteEnabled } from '../config/lite.js';
import { planCard } from '../lib/planCard.js';
import { videoPriority } from '../lib/videoLane.js';
import { videoWatermark } from '../lib/watermark.js';
import { parseGrantPlan } from '../lib/grantPlan.js';
import { stageFor } from '../lib/renewal.js';
import { marginAlarms } from '../lib/pricing.js';
import { PAID_TIERS as WEEKLY_PAID } from '../lib/weekly.js';
import { canChoosePayMethod, createCheckoutLink, PaymentsNotLiveError } from '../services/paystack.js';

afterEach(() => { delete process.env.LITE_ENABLED; vi.unstubAllGlobals(); });

describe('what Lite includes (the limits you approved)', () => {
  const L = PLANS.lite, S = PLANS.starter_5k;
  it('costs ₦5,000 a month or ₦50,000 a year (two months free), like the other plans', () => {
    expect(PRICES_NGN.lite).toEqual({ monthly: 5_000, annual: 50_000 }); expect(PRICES_NGN.lite.annual).toBe(PRICES_NGN.lite.monthly * 10);
  });
  it('has unlimited logging, voice, receipts, debt reminders and the everyday protections, 25 alert checks and 8 flyers', () => {
    expect(L).toMatchObject({ tx_logged_this_month: -1, voiceNotes: true, pdf_receipts_used_this_month: -1, chaseDebtors: -1, quoteExpiry: true, inflationShield: true, dailyCheckin: true, ocr_scans_used_this_month: 25, flyers: 8 });
  });
  it('has no included videos, no brand colour, no themes, no weekly report, no staff, no Sheets, no marketing calendar', () => {
    expect(L).toMatchObject({ videos_used_this_month: 0, brandColour: false, themes: false, ceo_reports_used_this_month: 0, outboundCeoTemplate: false, maxStaff: 0, sheetsSync: false, marketingCalendar: false });
  });
  it('is smaller than Starter in every way that costs you money, and never bigger in anything', () => {
    expect(L.videos_used_this_month).toBeLessThan(S.videos_used_this_month); expect(L.ocr_scans_used_this_month).toBeLessThan(S.ocr_scans_used_this_month); expect(L.flyers).toBeLessThan(S.flyers === -1 ? 1e9 : S.flyers);
    for (const k of ['maxStaff', 'ocr_scans_used_this_month', 'videos_used_this_month'] as const) expect(L[k]).toBeLessThanOrEqual(S[k]);
  });
});

describe('Lite is a paid plan everywhere the code asks "is this shop paying?"', () => {
  it('there is ONE list of paid plans, with names and an order', () => {
    expect([...PAID_TIERS]).toEqual(['lite', 'starter_5k', 'growth_15k']); expect(WEEKLY_PAID).toEqual([...PAID_TIERS]);
    expect(PLAN_NAME).toEqual({ lite: 'Lite', starter_5k: 'Starter', growth_15k: 'Growth' }); expect(PLAN_RANK.lite).toBeLessThan(PLAN_RANK.starter_5k!); expect(PLAN_RANK.starter_5k).toBeLessThan(PLAN_RANK.growth_15k!);
    for (const t of PAID_TIERS) expect(isPaidTierId(t)).toBe(true); for (const t of ['trial', 'free_limited', 'boost', '', null, undefined, 'platinum']) expect(isPaidTierId(t as string)).toBe(false);
  });
  it('a Lite shop gets the paid video lane and no watermark, renewal reminders, and a plan card that says Lite and does not promise videos', () => {
    expect(videoPriority({ tier: 'lite' })).toBe(videoPriority({ tier: 'starter_5k' })); expect(videoPriority({ tier: 'free_limited' })).toBeGreaterThan(videoPriority({ tier: 'lite' }));
    expect(videoWatermark({ include_watermark: true }, 'lite')).toBe('none');
    const soon = new Date(Date.now() + 2 * 86_400_000).toISOString();
    expect(stageFor({ tier: 'lite', trial_ends_at: null, subscription_expires_at: soon, hasPaid: true }, Date.now())?.stage).toBe('renew_3');
    const card = planCard({ subscription_tier: 'lite', billing_cycle: 'monthly', subscription_expires_at: soon }, true).join('\n');
    expect(card).toContain('You\'re on Lite!'); expect(card).toContain('25 transfer-alert checks a month'); expect(card).toContain('Videos are not included in Lite'); expect(card).not.toMatch(/HD videos every month|No watermark/);
    expect(planCard({ subscription_tier: 'starter_5k', billing_cycle: 'monthly', subscription_expires_at: soon }).join('\n')).toContain('HD videos every month');      // Starter unchanged
  });
  it('a referrer earns 30% of Lite\'s first monthly payment and 20% of its yearly one, and nothing for a free plan', () => {
    expect(rewardForTier('lite')).toBe(1500); expect(rewardForTier('lite', 'annual')).toBe(10_000); expect(rewardForTier('starter_5k')).toBe(3000); expect(rewardForTier('free_limited')).toBe(0);
  });
  it('the margin alarm covers Lite and never fires for it (it includes no videos, the one thing that costs)', () => {
    expect(marginAlarms(10_000).some((a) => a.plan === 'lite')).toBe(false);
  });
  it('an admin can grant Lite to try it; Starter and Growth grants are unchanged', () => {
    expect(parseGrantPlan('GRANT PLAN 08012345678 lite 7')).toMatchObject({ phone: '2348012345678', tier: 'lite', days: 7 });
    expect(parseGrantPlan('GRANT PLAN 08012345678 starter 7')?.tier).toBe('starter_5k'); expect(parseGrantPlan('GRANT PLAN 08012345678 growth 7')?.tier).toBe('growth_15k'); expect(parseGrantPlan('GRANT PLAN 08012345678 platinum 7')).toBeNull();
  });
});

describe('Lite is OFF until it is switched on', () => {
  const biz = { id: 'b1', name: 'Ade', owner_phone: '2348031234567', referral_wallet_ngn: '0', referral_apply_to_renewal: false } as never;
  it('the switch reads LITE_ENABLED=true and nothing else', () => {
    expect(liteEnabled({})).toBe(false); expect(liteEnabled({ LITE_ENABLED: 'false' })).toBe(false); expect(liteEnabled({ LITE_ENABLED: 'yes' })).toBe(false); expect(liteEnabled({ LITE_ENABLED: 'TRUE' })).toBe(true);
  });
  it('while it is off no Lite checkout can start, even with live payments and real plan codes; Starter still can', async () => {
    const fetched: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body: string }) => { fetched.push(init.body); return { ok: true, status: 200, json: async () => ({ status: true, message: 'ok', data: { authorization_url: 'https://pay.example/1' } }) }; }));
    await expect(createCheckoutLink(biz, 'lite', 'monthly')).rejects.toBeInstanceOf(PaymentsNotLiveError); expect(fetched).toHaveLength(0);
    const starter = await createCheckoutLink(biz, 'starter_5k', 'monthly'); expect(starter.amountNgn).toBe(10_000); expect(fetched).toHaveLength(1);
  });
  it('once it is on, a Lite checkout charges the right amount on the right Paystack plan; a yearly one charges ₦50,000', async () => {
    process.env.LITE_ENABLED = 'true';
    const bodies: { amount: number; plan?: string; metadata: { tier: string; interval: string } }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { body: string }) => { bodies.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({ status: true, message: 'ok', data: { authorization_url: 'https://pay.example/2' } }) }; }));
    const m = await createCheckoutLink(biz, 'lite', 'monthly'), y = await createCheckoutLink(biz, 'lite', 'annual');
    expect([m.amountNgn, y.amountNgn]).toEqual([5000, 50_000]);
    expect(bodies[0]).toMatchObject({ amount: 500_000, plan: 'PLN_lite_monthly_1', metadata: { tier: 'lite', interval: 'monthly' } }); expect(bodies[1]).toMatchObject({ amount: 5_000_000, plan: 'PLN_lite_annual_1', metadata: { tier: 'lite', interval: 'annual' } });
  });
});

describe('paying by transfer or bank: a one-off payment with no Paystack plan, so every bank, OPay, Moniepoint and USSD are offered', () => {
  const biz = { id: 'b9', name: 'Shop', owner_phone: '2348031234567', referral_wallet_ngn: 0, referral_apply_to_renewal: false, founding_until: null, founding_price_ngn: null } as never;
  const stub = () => { const bodies: Record<string, any>[] = []; vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { body: string }) => { bodies.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({ status: true, message: 'ok', data: { authorization_url: 'https://checkout.paystack.com/x' } }) }; })); return bodies; };
  it('card (the default) is a plan; transfer is the SAME price and the same plan details, but with no plan code, and says it is a transfer', async () => {
    const bodies = stub();
    const card = await createCheckoutLink(biz, 'starter_5k', 'monthly'), tr = await createCheckoutLink(biz, 'starter_5k', 'monthly', 'transfer');
    expect(card.amountNgn).toBe(10_000); expect(tr.amountNgn).toBe(10_000);
    expect(bodies[0]!.plan).toBe('PLN_starter_monthly_1'); expect(bodies[0]!.metadata.pay_method).toBeUndefined();
    expect(bodies[1]!.plan).toBeUndefined(); expect(bodies[1]).toMatchObject({ amount: 1_000_000, currency: 'NGN', channels: ['card', 'bank_transfer', 'ussd', 'bank'] });
    expect(bodies[1]!.metadata).toMatchObject({ business_id: 'b9', tier: 'starter_5k', interval: 'monthly', wallet_applied: 0, pay_method: 'transfer' });   // the webhook upgrades the plan from this
  });
  it('yearly and Lite work the same way, and Lite is still refused while it is off', async () => {
    const bodies = stub(); process.env.LITE_ENABLED = 'true';
    const y = await createCheckoutLink(biz, 'lite', 'annual', 'transfer'); expect(y.amountNgn).toBe(50_000); expect(bodies[0]!.plan).toBeUndefined(); expect(bodies[0]!.amount).toBe(5_000_000);
    delete process.env.LITE_ENABLED; await expect(createCheckoutLink(biz, 'lite', 'monthly', 'transfer')).rejects.toBeInstanceOf(PaymentsNotLiveError);
  });
  it('a shop only gets the card-or-transfer question when there is a real choice: not when a plan does not exist or wallet credit already makes it a one-off charge', () => {
    expect(canChoosePayMethod(biz, 'starter_5k', 'monthly')).toBe(true);
    expect(canChoosePayMethod({ ...(biz as object), referral_apply_to_renewal: true, referral_wallet_ngn: 3000 } as never, 'starter_5k', 'monthly')).toBe(false);
    expect(canChoosePayMethod(biz, 'growth_15k', 'monthly')).toBe(false);   // no Growth plan code in this test's environment
  });
});
