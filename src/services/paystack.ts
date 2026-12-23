import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { BOOST_PACKS, PRICES_NGN, REFERRAL, packFor, type BoostPackId, type PaidTierId } from '../config/plans.js';
import { liteEnabled } from '../config/lite.js';
import { foundingPrice } from '../lib/pricing.js';
import { hexEqual } from '../lib/hexEqual.js';
import { addBoostDays, addVideoCredits, db, getBusiness, type Business } from '../db/supabase.js';
import { parseReversalEvent, isReversalEvent } from '../lib/referralHold.js';
import { applyReversal } from './referralHold.js';

const API = 'https://api.paystack.co';
type PaidTier = PaidTierId;
type Interval = 'monthly' | 'annual';

/** A value counts as "real" only if it is set and not an obvious placeholder (so a half-filled .env can't pretend payments work). */
const isReal = (v?: string) => !!v && v.trim().length > 8 && !/placeholder|replace_me|paste_|unused|changeme|xxxx/i.test(v);

/** True only when a real Paystack secret key is configured. Until then the bot runs normally and payments say "opening soon". */
export const paymentsLive = (): boolean => isReal(env.PAYSTACK_SECRET_KEY);

export class PaymentsNotLiveError extends Error {
  constructor() { super('payments are not live yet'); this.name = 'PaymentsNotLiveError'; }
}

export function verifyPaystackSignature(rawBody: Buffer, header: string | undefined): boolean {
  if (!header || !paymentsLive()) return false;
  const expected = crypto.createHmac('sha512', env.PAYSTACK_SECRET_KEY!).update(rawBody).digest('hex');
  return hexEqual(header, expected);
}

const PLAN_CODES: Record<PaidTier, Record<Interval, string>> = {
  lite: { monthly: env.PAYSTACK_PLAN_LITE_MONTHLY ?? '', annual: env.PAYSTACK_PLAN_LITE_ANNUAL ?? '' },
  starter_5k: { monthly: env.PAYSTACK_PLAN_STARTER_MONTHLY ?? '', annual: env.PAYSTACK_PLAN_STARTER_ANNUAL ?? '' },
  growth_15k: { monthly: env.PAYSTACK_PLAN_GROWTH_MONTHLY ?? '', annual: env.PAYSTACK_PLAN_GROWTH_ANNUAL ?? '' },
};

function planFromCode(code: string | undefined): { tier: PaidTier; interval: Interval } | null {
  if (!code || !isReal(code)) return null;
  for (const tier of Object.keys(PLAN_CODES) as PaidTier[]) {
    for (const interval of ['monthly', 'annual'] as Interval[]) {
      if (PLAN_CODES[tier][interval] === code) return { tier, interval };
    }
  }
  if (env.PAYSTACK_PLAN_GROWTH_FOUNDING && code === env.PAYSTACK_PLAN_GROWTH_FOUNDING) return { tier: 'growth_15k', interval: 'monthly' };
  return null;
}

async function paystack<T>(path: string, body: unknown): Promise<T> {
  if (!paymentsLive()) throw new PaymentsNotLiveError();
  const res = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as { status: boolean; message: string; data: T };
  if (!res.ok || !json.status) throw new Error(`Paystack ${path}: ${json.message}`);
  return json.data;
}

export type StopRenewalResult = 'stopped' | 'already_stopped';

/**
 * Stop a card plan from renewing. The plan the shop already paid for keeps running to its end date; no new charge is made.
 * Paystack wants the subscription's own email token, so we read it first, then disable. A plan Paystack already shows as cancelled / non-renewing
 * counts as stopped (a second tap, or the shop stopped it from Paystack's own email), so this is safe to repeat.
 */
export async function stopRenewal(subscriptionCode: string): Promise<StopRenewalResult> {
  if (!paymentsLive()) throw new PaymentsNotLiveError();
  const auth = { Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}` };
  const got = await fetch(`${API}/subscription/${encodeURIComponent(subscriptionCode)}`, { headers: auth });
  const gj = (await got.json().catch(() => null)) as { status?: boolean; message?: string; data?: { status?: string; email_token?: string } } | null;
  if (!got.ok || !gj?.status || !gj.data) throw new Error(`Paystack subscription lookup: ${gj?.message ?? got.status}`);
  if (gj.data.status === 'cancelled' || gj.data.status === 'non-renewing' || gj.data.status === 'complete' || gj.data.status === 'completed') return 'already_stopped';
  if (!gj.data.email_token) throw new Error('Paystack subscription lookup: no email token');
  await paystack<unknown>('/subscription/disable', { code: subscriptionCode, token: gj.data.email_token });
  return 'stopped';
}

/** WhatsApp users have no email; Paystack needs one. Stable synthetic address per business. */
const syntheticEmail = (b: Business) => `${b.owner_phone}@wa.unbarmore.com`;

/**
 * Checkout link the user taps inside WhatsApp.
 * - No wallet credit → Paystack plan subscription (auto-renews by card).
 * - Wallet credit → single charge for (price − wallet); renewals stay manual until wallet is used up.
 */
/**
 * How the shop pays. 'card' = a Paystack plan: the card is saved and renews itself, but Paystack shows ONLY card on such a payment.
 * 'transfer' = a one-off charge (no plan): Paystack then offers every bank, OPay, Moniepoint, bank transfer and USSD. The plan runs for its period and the shop is
 * reminded to pay again before it ends (the same reminders as any shop that does not pay by card). Wallet credit has always been a one-off charge, so it never needs the question.
 */
export type PayMethod = 'card' | 'transfer';

/** True when the shop has a real choice between card and transfer (a Paystack plan exists and no wallet credit forces a one-off charge). */
export function canChoosePayMethod(b: Business, tier: PaidTier, interval: Interval): boolean {
  const founding = tier === 'growth_15k' && interval === 'monthly' ? foundingPrice(b) : null;
  const planCode = founding ? env.PAYSTACK_PLAN_GROWTH_FOUNDING : PLAN_CODES[tier][interval];
  const price = founding ?? PRICES_NGN[tier][interval];
  const wallet = Number(b.referral_wallet_ngn);
  const walletApplied = b.referral_apply_to_renewal && wallet >= REFERRAL.DISCOUNT_MIN_NGN ? Math.min(wallet, price - 100) : 0;
  return isReal(planCode) && walletApplied <= 0;
}

export async function createCheckoutLink(b: Business, tier: PaidTier, interval: Interval, method: PayMethod = 'card'): Promise<{ url: string; amountNgn: number; walletApplied: number; reference: string | null }> {
  if (tier === 'lite' && !liteEnabled()) throw new PaymentsNotLiveError();      // Lite is not offered yet: no new Lite subscription can start (a payment already made is still honoured by the webhook)
  // A founding shop pays its locked Growth price. With its own Paystack plan it auto-renews; without one it pays by single charge.
  const founding = tier === 'growth_15k' && interval === 'monthly' ? foundingPrice(b) : null;
  const planCode = founding ? env.PAYSTACK_PLAN_GROWTH_FOUNDING : PLAN_CODES[tier][interval];
  if (!paymentsLive() || (!founding && !isReal(planCode))) throw new PaymentsNotLiveError();
  const price = founding ?? PRICES_NGN[tier][interval];
  // Wallet money discounts the owner's own renewal ONLY if they chose it (USE CREDIT); cash is the default. Never below Paystack's ₦100 minimum charge.
  const wallet = Number(b.referral_wallet_ngn);
  const walletApplied = b.referral_apply_to_renewal && wallet >= REFERRAL.DISCOUNT_MIN_NGN ? Math.min(wallet, price - 100) : 0;
  const amountNgn = price - Math.max(0, walletApplied);
  const metadata = { business_id: b.id, tier, interval, wallet_applied: Math.max(0, walletApplied), ...(method === 'transfer' ? { pay_method: 'transfer' } : {}) };

  const data = await paystack<{ authorization_url: string; reference?: string }>('/transaction/initialize', {
    email: syntheticEmail(b),
    amount: amountNgn * 100, // kobo
    currency: 'NGN',
    ...(walletApplied > 0 || method === 'transfer' || !isReal(planCode) ? {} : { plan: planCode }),   // no plan = Paystack offers every bank, transfer and USSD, not only card
    channels: ['card', 'bank_transfer', 'ussd', 'bank'],
    callback_url: `https://wa.me/${env.WHATSAPP_DISPLAY_NUMBER}?text=${encodeURIComponent('I have paid')}`,
    metadata: { ...metadata, custom_fields: [{ display_name: 'Business', variable_name: 'business', value: b.name }] },
  });
  return { url: data.authorization_url, amountNgn, walletApplied: Math.max(0, walletApplied), reference: data.reference ?? null };
}

/** One-off charge for pay-as-you-go video credits (no subscription plan involved). */
export async function createVideoCreditCheckout(b: Business, qty: number, amountNgn: number): Promise<{ url: string; amountNgn: number }> {
  if (!paymentsLive()) throw new PaymentsNotLiveError();
  const data = await paystack<{ authorization_url: string }>('/transaction/initialize', {
    email: syntheticEmail(b),
    amount: amountNgn * 100, // kobo
    currency: 'NGN',
    channels: ['card', 'bank_transfer', 'ussd', 'bank'],
    callback_url: `https://wa.me/${env.WHATSAPP_DISPLAY_NUMBER}?text=${encodeURIComponent('I have paid')}`,
    metadata: { business_id: b.id, kind: 'video_credits', qty, custom_fields: [{ display_name: 'Business', variable_name: 'business', value: b.name }] },
  });
  return { url: data.authorization_url, amountNgn };
}

/** One-off charge for a Boost pass (free plan): a few days of Starter-style features. */
export async function createBoostCheckout(b: Business, packId: BoostPackId): Promise<{ url: string; amountNgn: number }> {
  if (!paymentsLive()) throw new PaymentsNotLiveError();
  const pack = BOOST_PACKS[packId];
  const data = await paystack<{ authorization_url: string }>('/transaction/initialize', {
    email: syntheticEmail(b),
    amount: pack.ngn * 100, // kobo
    currency: 'NGN',
    channels: ['card', 'bank_transfer', 'ussd', 'bank'],
    callback_url: `https://wa.me/${env.WHATSAPP_DISPLAY_NUMBER}?text=${encodeURIComponent('I have paid')}`,
    metadata: { business_id: b.id, kind: 'boost', pack: packId, custom_fields: [{ display_name: 'Business', variable_name: 'business', value: b.name }] },
  });
  return { url: data.authorization_url, amountNgn: pack.ngn };
}

// ───────────── Webhook processing ─────────────

interface PaystackEvent {
  event: string;
  data: {
    reference?: string;
    amount?: number;
    status?: string;
    customer?: { email?: string; customer_code?: string };
    plan?: { plan_code?: string } | Record<string, never>;
    subscription_code?: string;
    metadata?: { business_id?: string; tier?: PaidTier; interval?: Interval; wallet_applied?: number; kind?: string; qty?: number; pack?: string } | string | null;
  };
}

/** A pay-as-you-go video purchase was applied. */
export interface CreditOutcome { kind: 'video_credits'; business: Business; qty: number; balance: number; amountNgn: number }
/** A Boost pass was applied. */
export interface BoostOutcome { kind: 'boost'; business: Business; days: number; until: string; amountNgn: number }

/** A refund or dispute touched a payment; `referrerId` is set when a referral reward was affected. */
export interface ReversalOutcome { kind: 'reversal'; outcome: string; referrerId: string | null; amountNgn: number; reference: string; event: string; detail: string | null; friendName: string | null }

export interface PaymentOutcome {
  business: Business;
  tier: PaidTier;
  interval: Interval;
  amountNgn: number;
  referrerId: string | null;
  referralCredited: boolean;
  referralRewardNgn: number;
  /** When the held reward can be withdrawn (null when no reward was earned). */
  rewardAvailableAt: string | null;
}

async function resolveBusinessId(e: PaystackEvent): Promise<string | null> {
  const meta = typeof e.data.metadata === 'object' && e.data.metadata ? e.data.metadata : {};
  if (meta.business_id) return meta.business_id;
  const code = e.data.customer?.customer_code;
  if (code) {
    const { data } = await db.from('businesses').select('id').eq('paystack_customer_code', code).maybeSingle();
    if (data) return data.id as string;
  }
  const email = e.data.customer?.email;
  if (email?.endsWith('@wa.unbarmore.com')) {
    const { data } = await db.from('businesses').select('id').eq('owner_phone', email.split('@')[0]).maybeSingle();
    if (data) return data.id as string;
  }
  return null;
}

/**
 * The least a plan payment may be. The list price; for Growth monthly, the lowest of the list price and the shop's founding (locked) price, which it may have kept even after
 * the founding window closed. A payment below this is not a plan payment.
 */
export function subscriptionFloorNgn(tier: PaidTier, interval: Interval, foundingPriceNgn?: number | null): number {
  const list = PRICES_NGN[tier][interval];
  return tier === 'growth_15k' && interval === 'monthly' && foundingPriceNgn && foundingPriceNgn > 0 ? Math.min(list, Number(foundingPriceNgn)) : list;
}

/** Idempotent. Returns an outcome only the first time a successful charge is applied. */
export async function handlePaystackEvent(e: PaystackEvent): Promise<PaymentOutcome | CreditOutcome | BoostOutcome | ReversalOutcome | null> {
  const reference = e.data.reference ?? e.data.subscription_code ?? crypto.createHash('sha1').update(JSON.stringify(e)).digest('hex');
  const businessId = await resolveBusinessId(e);
  const amountNgn = (e.data.amount ?? 0) / 100;

  const ins = await db
    .from('billing_events')
    .upsert(
      {
        event_type: e.event, paystack_reference: reference, business_id: businessId,
        amount_ngn: amountNgn, status: e.data.status ?? 'n/a', raw_payload: e,
      },
      { onConflict: 'event_type,paystack_reference', ignoreDuplicates: true },
    )
    .select('id')
    .maybeSingle();
  if (ins.error) throw new Error(`billing_events: ${ins.error.message}`);
  if (!ins.data) return null; // duplicate delivery

  // Refund / dispute of a payment: freezes, cancels or takes back the referral reward of that payment. Needs no business id (the payment reference is the key).
  const rev = parseReversalEvent(e);
  if (rev) {
    const r = await applyReversal(ins.data.id, rev);
    let friendName: string | null = null;
    if (r.referrerId) {
      const { data: l } = await db.from('referral_ledger').select('related_business_id').eq('payment_reference', rev.reference).eq('entry_type', 'referrer_bonus').maybeSingle();
      if (l?.related_business_id) friendName = ((await db.from('businesses').select('name').eq('id', l.related_business_id as string).maybeSingle()).data?.name as string | undefined) ?? null;
    }
    return { kind: 'reversal', outcome: r.outcome, referrerId: r.referrerId, amountNgn: r.amountNgn, reference: rev.reference, event: rev.event, detail: r.detail, friendName };
  }
  if (isReversalEvent(e.event)) throw new Error(`refund/dispute event ${e.event} has no payment reference we recognise: check the payload (stored in billing_events)`);

  if (!businessId) return null;

  if (e.event === 'subscription.create' && e.data.subscription_code) {
    await db.from('businesses').update({
      paystack_subscription_code: e.data.subscription_code,
      paystack_customer_code: e.data.customer?.customer_code ?? null,
    }).eq('id', businessId);
    return null;
  }
  if (e.event !== 'charge.success' || e.data.status !== 'success') return null;

  const meta = typeof e.data.metadata === 'object' && e.data.metadata ? e.data.metadata : {};

  // Pay-as-you-go video credits. Idempotent already (billing_events insert above returns only the first delivery).
  if (meta.kind === 'video_credits') {
    const qty = Number(meta.qty);
    const pack = packFor(qty, amountNgn);
    // The amount paid must match a pack we sold (the current one or an older price): a tampered or underpaid charge gets nothing.
    if (!pack) {
      console.error('[paystack] video credit charge does not match a pack', { reference, qty, amountNgn });
      return null;
    }
    const balance = await addVideoCredits(businessId, pack.qty);
    return { kind: 'video_credits', business: await getBusiness(businessId), qty: pack.qty, balance, amountNgn };
  }

  // Boost pass for a free shop. Same safety as credits: the amount paid must match the pack, and only the first delivery counts.
  if (meta.kind === 'boost') {
    const pack = (BOOST_PACKS as Record<string, (typeof BOOST_PACKS)[BoostPackId]>)[String((meta as { pack?: string }).pack)];
    if (!pack || Math.abs(amountNgn - pack.ngn) > 1) {
      console.error('[paystack] boost charge does not match a pack', { reference, pack: (meta as { pack?: string }).pack, amountNgn });
      return null;
    }
    const until = await addBoostDays(businessId, pack.days);
    return { kind: 'boost', business: await getBusiness(businessId), days: pack.days, until, amountNgn };
  }

  const plan = (meta.tier && meta.interval ? { tier: meta.tier, interval: meta.interval } : null)
    ?? planFromCode((e.data.plan as { plan_code?: string } | undefined)?.plan_code);
  if (!plan) return null; // not a subscription charge

  if (e.data.customer?.customer_code) {
    await db.from('businesses').update({ paystack_customer_code: e.data.customer.customer_code }).eq('id', businessId);
  }

  // The amount must cover the plan. A Paystack plan made with a wrong amount (₦500 instead of ₦5,000), or a payment for something else, must not switch a plan on.
  // The payment is kept in billing_events and the owner is told, so a person can decide (for example GRANT PLAN after checking the money really arrived).
  const shop = await getBusiness(businessId).catch(() => null);
  const floor = subscriptionFloorNgn(plan.tier, plan.interval, shop?.founding_price_ngn);
  const wallet = Number(meta.wallet_applied ?? 0);
  if (amountNgn + wallet < floor - 1) {
    console.error('[paystack] plan payment is less than the plan price: not applied', { reference, tier: plan.tier, interval: plan.interval, paid: amountNgn, wallet, price: floor });
    try { const { alertAdmin } = await import('../lib/alerts.js'); await alertAdmin('webhook', `Payment too small for the plan: NOT applied (${shop?.name ?? businessId})`, `Paid ₦${amountNgn.toLocaleString('en-NG')} for ${plan.tier} ${plan.interval}, which costs ₦${floor.toLocaleString('en-NG')}. Reference ${reference}. Check the Paystack plan's amount. If the money really arrived and you accept it, GRANT PLAN gives them the plan.`, { key: `underpay:${reference}`, cooldownS: 3600 }); } catch { /* an alert that fails never blocks the webhook */ }
    return null;
  }

  const { data, error } = await db.rpc('apply_subscription_payment', {
    p_billing_event_id: ins.data.id,
    p_business_id: businessId,
    p_tier: plan.tier,
    p_cycle: plan.interval,
    p_amount_ngn: amountNgn,
    p_wallet_applied: Number(meta.wallet_applied ?? 0),
  });
  if (error) throw new Error(`apply_subscription_payment: ${error.message}`);
  const row = (data as { processed: boolean; referrer_id: string | null; referral_credited: boolean; reward_ngn: string | number | null; available_at: string | null }[])[0];
  if (!row?.processed) return null;

  return {
    business: await getBusiness(businessId),
    tier: plan.tier,
    interval: plan.interval,
    amountNgn,
    referrerId: row.referrer_id,
    referralCredited: row.referral_credited,
    referralRewardNgn: Number(row.reward_ngn ?? 0),
    rewardAvailableAt: row.available_at ?? null,
  };
}
