import 'server-only';
import { liteOnSale, SITE_PRICES } from './pricing';
import { isPaidTier, PAID_LABEL, type PaidTier } from './tiers';

/**
 * Subscribing from the web app. It starts the SAME Paystack payment the WhatsApp bot starts (same plans, same prices, same details attached), so the bot's existing
 * payment confirmation (webhook) switches the plan on: nothing here upgrades anyone. Settings it needs on Vercel: PAYSTACK_SECRET_KEY and the plan codes
 * (PAYSTACK_PLAN_*, the same values as on Railway).
 */
export type Interval = 'monthly' | 'annual';
export const INTERVALS: readonly Interval[] = ['monthly', 'annual'];

const RANK: Record<PaidTier, number> = { lite: 1, starter_5k: 2, growth_15k: 3 };
const TIER_RANK = (t: string): number => (isPaidTier(t) ? RANK[t] : 0);

/** Set and not an obvious placeholder (the same test the bot uses), so a half-filled setting cannot pretend payments work. */
const isReal = (v?: string) => !!v && v.trim().length > 8 && !/placeholder|replace_me|paste_|unused|changeme|xxxx/i.test(v);
export const paymentsLive = (): boolean => isReal(process.env.PAYSTACK_SECRET_KEY);

const PLAN_CODE: Record<PaidTier, Record<Interval, () => string | undefined>> = {
  lite: { monthly: () => process.env.PAYSTACK_PLAN_LITE_MONTHLY, annual: () => process.env.PAYSTACK_PLAN_LITE_ANNUAL },
  starter_5k: { monthly: () => process.env.PAYSTACK_PLAN_STARTER_MONTHLY, annual: () => process.env.PAYSTACK_PLAN_STARTER_ANNUAL },
  growth_15k: { monthly: () => process.env.PAYSTACK_PLAN_GROWTH_MONTHLY, annual: () => process.env.PAYSTACK_PLAN_GROWTH_ANNUAL },
};

export const priceOf = (tier: PaidTier, interval: Interval): number =>
  (tier === 'lite' ? SITE_PRICES.lite : tier === 'starter_5k' ? SITE_PRICES.starter : SITE_PRICES.growth)[interval];

/** Which plans can be paid for here right now, for the page (never the codes themselves). */
export function availability(): Record<PaidTier, Record<Interval, boolean>> {
  const live = paymentsLive();
  const out = {} as Record<PaidTier, Record<Interval, boolean>>;
  for (const t of ['lite', 'starter_5k', 'growth_15k'] as const) {
    out[t] = { monthly: false, annual: false };
    for (const i of INTERVALS) out[t][i] = live && (t !== 'lite' || liteOnSale()) && isReal(PLAN_CODE[t][i]());
  }
  return out;
}

export interface CheckoutBusiness {
  id: string; name: string; owner_phone: string; subscription_tier: string;
  referral_wallet_ngn?: number | string | null; referral_apply_to_renewal?: boolean | null;
  founding_price_ngn?: number | null; founding_until?: string | null;
}
export type CheckoutResult =
  | { ok: true; url: string; amountNgn: number; reference: string | null }
  | { ok: false; code: 'not_live' | 'plan_unavailable' | 'downgrade' | 'wallet' | 'failed'; message: string };

const fail = (code: Extract<CheckoutResult, { ok: false }>['code'], message: string): CheckoutResult => ({ ok: false, code, message });

/** The locked Growth price while a shop's founding window is open (same rule as the bot). */
const foundingPrice = (b: CheckoutBusiness, now = Date.now()): number | null =>
  b.founding_price_ngn && b.founding_until && Date.parse(b.founding_until) > now ? Number(b.founding_price_ngn) : null;

/** 'card' = a plan that renews itself (Paystack shows only card on it). 'transfer' = a one-off payment: every bank, OPay, Moniepoint, transfer and USSD are offered, and the shop is reminded to pay again. */
export const PAY_METHODS = ['card', 'transfer'] as const;
export type PayMethod = (typeof PAY_METHODS)[number];

export async function startCheckout(b: CheckoutBusiness, tier: PaidTier, interval: Interval, appUrl: string, method: PayMethod = 'card'): Promise<CheckoutResult> {
  if (!paymentsLive()) return fail('not_live', 'Online payment is not open yet. Please send PLANS on WhatsApp and we will sort it with you.');
  if (tier === 'lite' && !liteOnSale()) return fail('plan_unavailable', 'That plan is not on sale. Please pick one of the plans shown.');
  if (TIER_RANK(b.subscription_tier) > RANK[tier]) return fail('downgrade', `You are already on a higher plan than ${PAID_LABEL[tier]}.`);
  // A shop that chose to put its referral credit on its plan pays in WhatsApp, where that credit is taken off. Paying here would charge it in full.
  if (b.referral_apply_to_renewal && Number(b.referral_wallet_ngn ?? 0) >= 1000) return fail('wallet', 'You chose to use your referral credit on your plan. Please pay in WhatsApp (send PLANS) so it is taken off the price.');

  const founding = tier === 'growth_15k' && interval === 'monthly' ? foundingPrice(b) : null;
  const code = founding ? process.env.PAYSTACK_PLAN_GROWTH_FOUNDING : PLAN_CODE[tier][interval]();
  if (!founding && !isReal(code)) return fail('plan_unavailable', 'Online payment for this plan is not open yet. Please send PLANS on WhatsApp.');
  const amountNgn = founding ?? priceOf(tier, interval);

  let res: Response;
  try {
    res = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST', signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: `${b.owner_phone}@wa.unbarmore.com`,           // WhatsApp shops have no email: the same stable address the bot uses
        amount: amountNgn * 100, currency: 'NGN',
        ...(isReal(code) && method === 'card' ? { plan: code } : {}),
        channels: ['card', 'bank_transfer', 'ussd', 'bank'],
        callback_url: `${appUrl}/plans?paid=1`,
        metadata: { business_id: b.id, tier, interval, wallet_applied: 0, ...(method === 'transfer' ? { pay_method: 'transfer' } : {}), custom_fields: [{ display_name: 'Business', variable_name: 'business', value: b.name }] },
      }),
    });
  } catch { return fail('failed', 'We could not reach the payment service. Please try again in a moment.'); }
  const json = (await res.json().catch(() => null)) as { status?: boolean; data?: { authorization_url?: string; reference?: string } } | null;
  const url = json?.data?.authorization_url;
  if (!res.ok || !json?.status || !url || !/^https:\/\/checkout\.paystack\.com\//.test(url)) {
    console.error('[billing] paystack initialize failed', res.status);
    return fail('failed', 'We could not start the payment. Please try again, or send PLANS on WhatsApp.');
  }
  return { ok: true, url, amountNgn, reference: json?.data?.reference ?? null };
}

// A light brake on repeated taps, per server instance (Paystack would not charge anyone for an unpaid link, this just avoids a flood of them).
const hits = new Map<string, number[]>();
export function tooManyTries(key: string, now = Date.now(), max = 8, windowMs = 10 * 60_000): boolean {
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  recent.push(now); hits.set(key, recent);
  return recent.length > max;
}
/** For tests only: forget the earlier taps. */
export const resetBrake = (): void => hits.clear();
