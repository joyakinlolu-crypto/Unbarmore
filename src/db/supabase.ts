import { isPlaceholderName, NO_NAME_LABEL, realBuyerName } from '../lib/placeholderName.js';
import { createClient } from '@supabase/supabase-js';
import { chargedViaLedger, markLedgered, nextOpRef, touchOp, type OpRef } from '../lib/opScope.js';
import { env } from '../config/env.js';
import { PLANS, TRIAL_DAYS, type Metric, type Tier, isPaidTierId } from '../config/plans.js';
import { randomCode } from '../lib/money.js';

export const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// ───────────── Row types (mirror supabase/migrations/001_init_schema.sql) ─────────────

export type StudioTheme = 'clean_minimalist' | 'luxury_boutique' | 'outdoor_lifestyle';
export type TxType = 'sale' | 'expense' | 'restock' | 'debt_repayment';
export type PayMethod = 'transfer' | 'cash' | 'pos' | 'credit';
export type SourceChannel = 'whatsapp_text' | 'whatsapp_voice' | 'whatsapp_image' | 'sms_forward' | 'web_form';

export interface Business {
  id: string;
  name: string;
  /** Room tabs are switched on for this shop by an admin (migration 046). Off for everyone else. */
  tabs_enabled?: boolean | null;
  owner_phone: string;
  /** The number customers should message (shown on videos). null = owner_phone. Needs migration 006. */
  sales_phone?: string | null;
  /** Bought pay-as-you-go video credits. Needs migration 008. */
  video_credits?: number;
  business_category: string | null;
  rc_number: string | null;
  logo_url: string | null;
  studio_theme: StudioTheme;
  /** The shop's brand colour key (migration 038); only used on Starter and Growth. null = default green. */
  brand_color?: string | null;
  subscription_tier: Tier;
  billing_cycle: 'monthly' | 'annual';
  paystack_customer_code: string | null;
  paystack_subscription_code: string | null;
  trial_ends_at: string;
  subscription_expires_at: string;
  videos_used_this_month: number;
  ocr_scans_used_this_month: number;
  tx_logged_this_month: number;
  pdf_receipts_used_this_month: number;
  ceo_reports_used_this_month: number;
  referral_code: string;
  referred_by_business_id: string | null;
  referral_reward_paid: boolean;
  referral_wallet_ngn: number;
  /** The owner chose to use wallet money on their own renewal instead of cash. Needs migration 009. */
  referral_apply_to_renewal?: boolean;
  /** Evening profit split "restock/reserve/pay", e.g. 50/20/30. NULL = default. Needs migration 010. */
  setaside_split?: string | null;
  /** Printed under the business name on receipts and invoices. Needs migration 013. */
  address?: string | null;
  /** "GTBank 0123456789 Ada Fabrics": printed on quotes. Needs migration 011. */
  pay_details?: string | null;
  /** End of a paid Boost pass (free plan only). Needs migration 019. */
  boost_until?: string | null;
  /** The OWNER's switch: staff may record expenses and restock. Needs migration 022. Anything but exactly `true` means no. */
  staff_can_record_expenses_and_restock?: boolean | null;
  staff_can_see_customer_names?: boolean | null;
  /** The channel the shop came from, from a tagged link (Hi #fb). Needs migration 017. */
  signup_source?: string | null;
  /** What the shop sells, in its own words, and how it heard about us. Need migration 030. */
  about_business?: string | null;
  heard_from?: string | null;
  /** 'products' | 'services' | 'both'. Needs migration 031. */
  business_kind?: string | null;
  /** Migration 034: 'yes' = someone else records sales, 'solo' = just the owner, null = not answered. */
  has_staff?: 'yes' | 'solo' | null;
  /** Locked Growth price for a founding shop, until founding_until. Needs migration 014. */
  founding_price_ngn?: number | null;
  founding_until?: string | null;
  total_value_recovered_ngn: number;
  google_sheet_id: string | null;
  created_at: string;
}

export interface BusinessUser {
  id: string;
  business_id: string;
  phone_number: string;
  full_name: string;
  role: 'owner' | 'staff';
  is_active: boolean;
}

export interface TxnDraft {
  tx_type: TxType;
  description: string;
  category: string;
  quantity: number;
  unit_price_ngn: number | null;
  total_amount_ngn: number;
  amount_paid_ngn: number;
  payment_method: PayMethod | null;
  item_name: string | null;     // → products (lazy)
  customer_name: string | null; // → customers (lazy)
  bank_session_id?: string | null;
  sender_bank_name?: string | null;
  ocr_fraud_flag?: boolean;
  ocr_fraud_reason?: string | null;
  /** Room tabs (migration 046): set only on entries made when a tab is checked out. */
  section?: 'Rooms' | 'Food' | 'Bar' | 'Other' | null;
  tab_id?: string | null;
  tab_label?: string | null;
  /** Set only when an existing entry is carried over unchanged into a corrected message (editing one line of several): the same product, customer, day and person. */
  product_id?: string | null;
  customer_id?: string | null;
  transaction_date?: string;
  logged_by_user_id?: string | null;
}

export interface TxnRow {
  id: string;
  business_id: string;
  batch_id: string;
  logged_by_user_id: string | null;
  customer_id: string | null;
  product_id: string | null;
  tx_type: TxType;
  category: string;
  description: string;
  quantity: number;
  unit_price_ngn: number | null;
  total_amount_ngn: number;
  amount_paid_ngn: number;
  balance_due_ngn: number;
  payment_method: PayMethod | null;
  status: 'pending_confirm' | 'confirmed' | 'undone';
  confirmed_at: string | null;
  receipt_pdf_url: string | null;
  source_channel: SourceChannel;
  transaction_date: string;
  created_at?: string;
  section?: string | null;
  tab_id?: string | null;
  tab_label?: string | null;
}

/** Who is talking to us. Owner and staff both live in business_users. */
export interface Actor {
  phone: string;
  business: Business;
  user: BusinessUser;
  isStaff: boolean;
}

function must<T>(res: { data: unknown; error: { message: string } | null }, ctx: string): T {
  if (res.error) throw new Error(`[db:${ctx}] ${res.error.message}`);
  return res.data as T;
}

// ───────────── Identity / onboarding ─────────────

/** A free shop with a live Boost pass is treated as the 'boost' tier everywhere (limits, features). The database keeps saying free_limited. */
export const boostActive = (b: Pick<Business, 'subscription_tier' | 'boost_until'>, now = Date.now()): boolean =>
  b.subscription_tier === 'free_limited' && !!b.boost_until && Date.parse(b.boost_until) > now;
export const withBoost = (b: Business, now = Date.now()): Business => (boostActive(b, now) ? { ...b, subscription_tier: 'boost' } : b);

/**
 * A safety net under the hourly downgrade job. A trial or paid plan that has run out is dropped to the free plan by `downgrade_expired()` once an hour. If that job ever
 * stops (a restart loop, Redis down), an expired shop would keep paid features until it runs again. So every time a shop is loaded, its dates are checked too: a trial that
 * ended, or a paid plan more than its 3 grace days past the end, is treated as the free plan right now. The one-hour slack means the job gets its normal chance first, so this
 * only ever acts when the job is late. It changes nothing in the database; the job still does the real downgrade and resets the counters.
 */
export const EXPIRY_SLACK_MS = 3_600_000;
export const PAID_GRACE_MS = 3 * 86_400_000;
export function withExpiry<T extends Pick<Business, 'subscription_tier' | 'trial_ends_at' | 'subscription_expires_at'>>(b: T, now = Date.now()): T {
  const t = b.subscription_tier;
  const trialOver = t === 'trial' && !!b.trial_ends_at && Date.parse(b.trial_ends_at) + EXPIRY_SLACK_MS < now;
  const paidOver = isPaidTierId(t) && !!b.subscription_expires_at && Date.parse(b.subscription_expires_at) + PAID_GRACE_MS + EXPIRY_SLACK_MS < now;
  return trialOver || paidOver ? { ...b, subscription_tier: 'free_limited' } : b;
}
/** What every gate should see: the expiry rule first, then a live Boost pass on top of a free shop. */
export const withAccess = (b: Business, now = Date.now()): Business => withBoost(withExpiry(b, now), now);

export async function addBoostDays(businessId: string, days: number): Promise<string> {
  const { data, error } = await db.rpc('extend_boost', { p_business_id: businessId, p_days: days });
  if (error) throw new Error(`[db:addBoostDays] ${error.message}`);
  return String(data);
}

/** The owner as the website sees them (a logged-in session has a user id and a business id, not a phone). Owner only: staff do not log in to the website. */
export async function resolveOwnerActor(businessId: string, userId: string): Promise<Actor | null> {
  const { data } = await db.from('business_users').select('*, businesses(*)').eq('id', userId).eq('business_id', businessId).eq('is_active', true).eq('role', 'owner').maybeSingle();
  if (!data) return null;
  const { businesses: stored, ...user } = data as BusinessUser & { businesses: Business };
  return { phone: user.phone_number, business: withAccess(stored), user, isStaff: false };
}

/**
 * Who is behind a logged-in web session: the owner OR a staff member of the shop. The person is looked up by id, inside the business named in the login, and must be active.
 * A staff member of a shop that is no longer on a plan with staff gets nothing (the same rule as WhatsApp).
 */
export async function resolveAppActor(businessId: string, userId: string): Promise<Actor | null> {
  const { data } = await db.from('business_users').select('*, businesses(*)').eq('id', userId).eq('business_id', businessId).eq('is_active', true).in('role', ['owner', 'staff']).maybeSingle();
  if (!data) return null;
  const { businesses: stored, ...user } = data as BusinessUser & { businesses: Business };
  const business = withAccess(stored);
  const isStaff = user.role === 'staff';
  if (isStaff && PLANS[business.subscription_tier].maxStaff === 0) return null;
  return { phone: user.phone_number, business, user, isStaff };
}

export async function resolveActor(phone: string): Promise<Actor | null> {
  const { data } = await db
    .from('business_users')
    .select('*, businesses(*)')
    .eq('phone_number', phone)
    .eq('is_active', true)
    .maybeSingle();
  if (!data) return null;
  const { businesses: stored, ...user } = data as BusinessUser & { businesses: Business };
  const business = withAccess(stored);
  const isStaff = user.role === 'staff';
  // A downgraded growth business loses staff access; the owner's data stays intact.
  if (isStaff && PLANS[business.subscription_tier].maxStaff === 0) return null;
  return { phone, business, user, isStaff };
}

export async function findBusinessByReferralCode(code: string): Promise<Business | null> {
  const { data } = await db.from('businesses').select('*').eq('referral_code', code.trim().toUpperCase()).maybeSingle();
  return (data as Business | null) ?? null;
}

/** Step 1 of onboarding: the business only exists once it has a name (name is NOT NULL). */
export async function createBusiness(phone: string, name: string, ownerName: string | null): Promise<Business> {
  const trialEnds = new Date(Date.now() + TRIAL_DAYS * 86_400_000).toISOString(); // overrides the column's 7-day default
  const biz = must<Business>(await db.from('businesses').insert({ owner_phone: phone, name, trial_ends_at: trialEnds }).select('*').single(), 'createBusiness');
  must(await db.from('business_users').insert({
    business_id: biz.id, phone_number: phone, full_name: ownerName ?? 'Owner', role: 'owner',
  }), 'createOwnerUser');
  // A prospect from the internal outreach list just signed up: mark that lead converted so follow-ups stop. Lazy import, never throws, no effect if the outreach tables do not exist.
  await import('../outreach/convert.js').then((m) => m.markLeadConverted(phone, biz.id)).catch(() => 0);
  return biz;
}

export async function getBusiness(id: string): Promise<Business> {
  return withExpiry(must<Business>(await db.from('businesses').select('*').eq('id', id).single(), 'getBusiness'));
}

export async function updateBusiness(id: string, patch: Partial<Business>): Promise<void> {
  must(await db.from('businesses').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id), 'updateBusiness');
}

export async function addStaff(businessId: string, phone: string, fullName: string): Promise<'ok' | 'limit' | 'taken'> {
  const biz = await getBusiness(businessId);
  const { count } = await db.from('business_users').select('id', { count: 'exact', head: true })
    .eq('business_id', businessId).eq('role', 'staff').eq('is_active', true);
  if ((count ?? 0) >= PLANS[biz.subscription_tier].maxStaff) return 'limit';
  const { error } = await db.from('business_users').insert({ business_id: businessId, phone_number: phone, full_name: fullName, role: 'staff' });
  if (error?.code === '23505') return 'taken';
  if (error) throw new Error(`[db:addStaff] ${error.message}`);
  return 'ok';
}

// ───────────── Sessions & 24h window ─────────────

export type SessionState =
  | 'IDLE' | 'ONBOARDING_NAME' | 'ONBOARDING_ABOUT' | 'ONBOARDING_KIND' | 'ONBOARDING_REFERRAL' | 'AWAITING_VIDEO_DETAILS'
  | 'AWAITING_FLYER_INFO' | 'AWAITING_TX_CONFIRM' | 'AWAITING_TX_EDIT' | 'AWAITING_PAYOUT_DETAILS' | 'AWAITING_SHEET_LINK' | 'AWAITING_BUYER' | 'AWAITING_DATE' | 'AWAITING_FEEDBACK' | 'AWAITING_TESTIMONIAL';

export interface Session {
  phone_number: string;
  business_id: string | null;
  current_state: SessionState;
  pending_payload: Record<string, unknown>;
  last_inbound_at: string;
}

/** Called from the webhook (fast path): records inbound time for the free 24h window. */
export async function touchInbound(phone: string): Promise<void> {
  const now = new Date().toISOString();
  must(await db.from('whatsapp_sessions').upsert(
    { phone_number: phone, last_inbound_at: now, last_message_at: now },
    { onConflict: 'phone_number', ignoreDuplicates: false },
  ), 'touchInbound');
}

/** Half-finished steps that should not wait forever: a day later, "sold 2 lace 50k" must be a sale, not the details of a video the owner abandoned. */
export const EXPIRING_STATES: SessionState[] = ['AWAITING_VIDEO_DETAILS', 'AWAITING_FLYER_INFO', 'AWAITING_TX_EDIT', 'AWAITING_BUYER', 'AWAITING_DATE', 'AWAITING_FEEDBACK', 'AWAITING_TESTIMONIAL'];
export const STATE_TTL_MS = 45 * 60_000;
export const stateExpired = (state: string, payload: Record<string, unknown>, now = Date.now()): boolean =>
  (EXPIRING_STATES as string[]).includes(state) && typeof payload._at === 'number' && now - payload._at > STATE_TTL_MS;

export async function getSession(phone: string): Promise<Session> {
  const { data } = await db.from('whatsapp_sessions').select('*').eq('phone_number', phone).maybeSingle();
  const row = data as Session | null;
  if (row && stateExpired(row.current_state, row.pending_payload ?? {})) return { ...row, current_state: 'IDLE', pending_payload: {} };
  return row ?? {
    phone_number: phone, business_id: null, current_state: 'IDLE', pending_payload: {}, last_inbound_at: new Date().toISOString(),
  };
}

export async function setSession(phone: string, state: SessionState, payload: Record<string, unknown> = {}, businessId?: string): Promise<void> {
  must(await db.from('whatsapp_sessions').upsert({
    phone_number: phone, current_state: state, pending_payload: { ...payload, _at: Date.now() },
    ...(businessId ? { business_id: businessId } : {}),
  }, { onConflict: 'phone_number' }), 'setSession');
}

export async function isInServiceWindow(phone: string): Promise<boolean> {
  const { data } = await db.from('whatsapp_sessions').select('last_inbound_at').eq('phone_number', phone).maybeSingle();
  if (!data) return false;
  // 23h, not 24h: headroom so a slow queue never tips us into a paid send.
  return Date.now() - new Date(data.last_inbound_at as string).getTime() < 23 * 3600_000;
}

/** Result of claiming an inbound message id. 'taken' = a row exists whose owner is unknown (made before migration 024, or the column is missing). */
export type MessageClaim = 'claimed' | 'mine' | 'duplicate' | 'taken';
let ownerColumn: boolean | null = null;   // null = not tried yet, false = migration 024 not applied: use the older claim without an owner
export type { OpRef };
export const __resetOwnerColumnProbe = (): void => { ownerColumn = null; };
const missingOwnerColumn = (e: { code?: string; message?: string }): boolean => e.code === '42703' || e.code === 'PGRST204' || /claimed_by/.test(e.message ?? '');

/**
 * Claims a message id for ONE delivery job. The token (created when the delivery was queued, stable across retries and crash recovery) is stored with
 * the row, so a retry of the job that made the claim can prove it ('mine'), and a genuine duplicate delivery, which has a different token, is
 * recognised ('duplicate') even if it crashes half way. No timestamps are involved.
 */
export async function claimMessage(waMessageId: string, token?: string): Promise<MessageClaim> {
  if (token && ownerColumn !== false) {
    const { error } = await db.from('processed_messages').insert({ wa_message_id: waMessageId, claimed_by: token });
    if (!error) { ownerColumn = true; return 'claimed'; }
    if (error.code === '23505') {
      const { data, error: readError } = await db.from('processed_messages').select('claimed_by').eq('wa_message_id', waMessageId).maybeSingle();
      if (readError) throw new Error(`[db:claimMessage] ${readError.message}`);
      const owner = (data as { claimed_by: string | null } | null)?.claimed_by ?? null;
      return owner === token ? 'mine' : owner === null ? 'taken' : 'duplicate';
    }
    if (!missingOwnerColumn(error)) throw new Error(`[db:claimMessage] ${error.message}`);
    ownerColumn = false;                       // migration 024 is not applied yet: fall through to the older claim
  }
  return (await claimMessageId(waMessageId)) ? 'claimed' : 'taken';
}

/** Returns false if Meta already delivered this message id (webhook retries). */
export async function claimMessageId(waMessageId: string): Promise<boolean> {
  const { error } = await db.from('processed_messages').insert({ wa_message_id: waMessageId });
  if (!error) return true;
  if (error.code === '23505') return false;
  throw new Error(`[db:claimMessageId] ${error.message}`);
}

// ───────────── Quotas ─────────────

// ───────────── Usage ledger (migration 025) ─────────────
// A charge made while a work scope is open (see lib/opScope.ts) goes through the ledger: charged ONCE per logical operation, reused on retries,
// settled when the work succeeds, refunded only when it fails permanently. Without a scope, or before migration 025 is applied, the older
// counters are used exactly as before.

let ledger: boolean | null = null;      // null = not known yet, false = migration 025 not applied
export const __resetLedgerProbe = (): void => { ledger = null; videoKeyColumn = null; quoteKeyColumn = null; };
export const missingFunction = (e: { code?: string; message?: string } | null | undefined): boolean =>
  !!e && (e.code === 'PGRST202' || e.code === '42883' || /Could not find the function|does not exist/i.test(e.message ?? ''));

/** True when the usage-ledger functions exist (checked once per process with a harmless call). */
export async function ledgerReady(): Promise<boolean> {
  if (ledger !== null) return ledger;
  const { error } = await db.rpc('settle_scope', { p_scope: '__probe__' });
  if (!error) ledger = true;
  else if (missingFunction(error)) { ledger = false; console.warn('[ledger] migration 025 is not applied: charges use the older counters'); }
  else throw new Error(`[db:ledgerReady] ${error.message}`);
  return ledger;
}
let videoKeyColumn: boolean | null = null, quoteKeyColumn: boolean | null = null;
/** True when migration 026 (operation keys on video_jobs / quotes) is applied. */
export async function opKeyColumnReady(table: 'video_jobs' | 'quotes'): Promise<boolean> {
  const cached = table === 'video_jobs' ? videoKeyColumn : quoteKeyColumn;
  if (cached !== null) return cached;
  const { error } = await db.from(table).select('op_key').limit(1);
  const ok = !error;
  if (error && !/op_key|column/i.test(error.message ?? '') && error.code !== '42703' && error.code !== 'PGRST204') throw new Error(`[db:opKeyColumnReady] ${error.message}`);
  if (table === 'video_jobs') videoKeyColumn = ok; else quoteKeyColumn = ok;
  return ok;
}

/** The ledger reference for a charge made now: the caller's own, else the next key in the current scope, else none. */
export const opRef = (kind: string, explicit?: OpRef | null): OpRef | null => explicit ?? nextOpRef(kind);

export async function consumeQuota(b: Business, metric: Metric, amount = 1, explicit?: OpRef | null): Promise<boolean> {
  const cap = PLANS[b.subscription_tier][metric];
  const ref = ledger === false ? null : opRef(`q:${metric}`, explicit);
  if (ref) {
    const { data, error } = await db.rpc('consume_quota_op', { p_op: ref.op, p_scope: ref.scope, p_business: b.id, p_metric: metric, p_cap: cap, p_amount: amount });
    if (!error) { ledger = true; markLedgered(); if (data === true) touchOp(ref.op); return data === true; }
    if (!missingFunction(error)) throw new Error(`[db:consumeQuota] ${error.message}`);
    ledger = false; console.warn('[ledger] migration 025 is not applied: charges use the older counters');
  }
  const { data, error } = await db.rpc('consume_quota', { p_business_id: b.id, p_metric: metric, p_cap: cap, p_amount: amount });
  if (error) throw new Error(`[db:consumeQuota] ${error.message}`);
  return data === true;
}

export async function refundQuota(businessId: string, metric: Metric, amount = 1): Promise<void> {
  await db.rpc('refund_quota', { p_business_id: businessId, p_metric: metric, p_amount: amount });
}

/** Video credits (migration 008). Reads fail closed: if the migration is missing there are simply no credits. */
export async function consumeVideoCredit(businessId: string, explicit?: OpRef | null): Promise<boolean> {
  const ref = ledger === false ? null : opRef('vc', explicit);
  if (ref) {
    const { data, error } = await db.rpc('consume_video_credit_op', { p_op: ref.op, p_scope: ref.scope, p_business: businessId });
    if (!error) { ledger = true; markLedgered(); if (data === true) touchOp(ref.op); return data === true; }
    if (!missingFunction(error)) throw new Error(`[db:consumeVideoCredit] ${error.message}`);
    ledger = false;
  }
  try { const { data, error } = await db.rpc('consume_video_credit', { p_business_id: businessId }); return !error && data === true; } catch { return false; }
}
export async function addVideoCredits(businessId: string, qty: number): Promise<number> {
  const { data, error } = await db.rpc('add_video_credits', { p_business_id: businessId, p_qty: qty });
  if (error) throw new Error(`[db:addVideoCredits] ${error.message}`);
  return Number(data);
}
/** Template flyers (migration 018): count one against this month's allowance. Fails OPEN if the migration is missing, so flyers still work. */
export async function consumeFlyer(b: Pick<Business, 'id' | 'subscription_tier'>, cap: number, month: string, explicit?: OpRef | null): Promise<boolean> {
  const ref = ledger === false ? null : opRef('flyer', explicit);
  if (ref) {
    const { data, error } = await db.rpc('consume_flyer_op', { p_op: ref.op, p_scope: ref.scope, p_business: b.id, p_cap: cap, p_period: month });
    if (!error) { ledger = true; markLedgered(); if (data === true) touchOp(ref.op); return data === true; }
    if (!missingFunction(error)) throw new Error(`[db:consumeFlyer] ${error.message}`);
    ledger = false;
  }
  try {
    const { data, error } = await db.rpc('consume_flyer', { p_business_id: b.id, p_cap: cap, p_period: month });
    if (error) { console.error('[flyers] allowance check failed (is migration 018 run?):', error.message); return true; }
    return data === true;
  } catch { return true; }
}
export async function refundFlyer(businessId: string, month: string): Promise<void> {
  try { await db.rpc('refund_flyer', { p_business_id: businessId, p_period: month }); } catch { /* migration missing */ }
}
export async function refundVideoCredit(businessId: string): Promise<void> {
  await db.rpc('refund_video_credit', { p_business_id: businessId });
}

/** The work finished: its open charges become final. With `keep`, only those operations are settled and any other open charge of the scope (made by an
 *  earlier attempt for something the finishing run did not need) is given back. Idempotent: running it twice changes nothing. */
export async function settleScope(scope: string, keep?: string[] | null): Promise<number> {
  if (ledger === false) return 0;
  const { data, error } = keep ? await db.rpc('settle_scope_keep', { p_scope: scope, p_keep: keep }) : await db.rpc('settle_scope', { p_scope: scope });
  if (error) { if (missingFunction(error)) { ledger = false; return 0; } throw new Error(`[db:settleScope] ${error.message}`); }
  return Number(data ?? 0);
}
/** The work failed permanently: give back what it still has charged. Settled charges are never touched. */
export async function refundScope(scope: string): Promise<number> {
  if (ledger === false) return 0;
  const { data, error } = await db.rpc('refund_scope', { p_scope: scope });
  if (error) { if (missingFunction(error)) { ledger = false; return 0; } throw new Error(`[db:refundScope] ${error.message}`); }
  return Number(data ?? 0);
}
/** Gives one operation back. `fromSettled` is for undoing finished work (a confirmed entry the owner undoes). */
export async function refundOp(op: string, fromSettled = false): Promise<boolean> {
  const { data, error } = await db.rpc('refund_op', { p_op: op, p_from_settled: fromSettled });
  if (error) { if (missingFunction(error)) { ledger = false; return false; } throw new Error(`[db:refundOp] ${error.message}`); }
  return data === true;
}
/** Charges still open (not settled, not refunded) that are older than `ageMs`. They are UNRESOLVED, not failed: nothing here refunds them. */
export async function openCharges(ageMs: number, limit = 500): Promise<{ op_key: string; scope: string; business_id: string; kind: string; amount: number; created_at: string; review_at: string | null }[]> {
  const { data, error } = await db.from('usage_ops').select('op_key, scope, business_id, kind, amount, created_at, review_at').eq('state', 'charged').lt('created_at', new Date(Date.now() - ageMs).toISOString()).order('created_at').limit(limit);
  if (error) { if (missingFunction(error) || /usage_ops/.test(error.message ?? '')) return []; throw new Error(`[db:openCharges] ${error.message}`); }
  return (data ?? []) as never;
}
/** Marks the open charges of a scope as handed to an administrator (so the alert is not repeated for them every run). Money is not touched. */
export async function flagScopeForReview(scope: string, note: string): Promise<void> {
  await db.from('usage_ops').update({ review_at: new Date().toISOString(), review_note: note.slice(0, 300) }).eq('scope', scope).eq('state', 'charged').is('review_at', null);
}
/** Did this operation (or anything in this scope) get charged through the ledger? Used to tell new-style charges from ones made before the ledger. */
export async function opCharged(op: string): Promise<boolean> {
  const { data } = await db.from('usage_ops').select('state').eq('op_key', op).maybeSingle();
  return !!data && ((data as { state: string }).state === 'charged' || (data as { state: string }).state === 'settled');
}
export async function scopeHasOps(scope: string): Promise<boolean> {
  const { data } = await db.from('usage_ops').select('op_key').eq('scope', scope).limit(1);
  return ((data as unknown[] | null)?.length ?? 0) > 0;
}

/** After a RETRYABLE failure: the older code gave the charge back here. With the ledger the charge is kept and reused by the retry, and given back
 *  only on permanent failure (refundScope), so this does nothing. Without the ledger it gives the charge back as before. */
export async function refundUnlessLedgered(legacy: () => Promise<unknown>): Promise<void> {
  if (chargedViaLedger()) return;
  await legacy();
}
/** Undoing FINISHED work (the owner undid a confirmed entry): give back its ledger charge if it has one, else the older counter. */
export async function undoCharge(op: string, legacy: () => Promise<unknown>): Promise<void> {
  if (ledger !== false) {
    const { data } = await db.from('usage_ops').select('state').eq('op_key', op).maybeSingle();
    if (data) { await refundOp(op, true); return; }
  }
  await legacy();
}
/** A DETERMINATE give-back (the work was not done, will not be retried, and the owner is told so): this operation only, at once. */
export async function giveBackNow(ref: OpRef | null, legacy: () => Promise<unknown>): Promise<void> {
  if (ref && chargedViaLedger()) { await refundOp(ref.op); return; }
  await legacy();
}

// ───────────── Lazy products & customers ─────────────

export interface ProductRow {
  id: string; sku_code: string; name: string; cost_price_ngn: number; previous_cost_price_ngn: number | null;
  selling_price_ngn: number; stock_qty: number; last_sold_at: string | null;
}

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

export async function upsertProduct(businessId: string, name: string, attempt = 0): Promise<ProductRow> {
  const existing = await db.from('products').select('*').eq('business_id', businessId).eq('name_key', norm(name)).maybeSingle();
  if (existing.data) return existing.data as ProductRow;
  // Smart Order Code: UNB-XXX, short enough to say in a 15s video and type on a phone.
  const ins = await db.from('products')
    .insert({ business_id: businessId, name: name.trim(), sku_code: `UNB-${randomCode(3, '23456789ABCDEFGHJKMNPQRSTUVWXYZ')}` })
    .select('*').single();
  if (ins.error?.code === '23505' && attempt < 5) return upsertProduct(businessId, name, attempt + 1); // name race or sku clash
  return must<ProductRow>(ins, 'upsertProduct');
}

export async function getProduct(id: string): Promise<ProductRow> {
  return must<ProductRow>(await db.from('products').select('*').eq('id', id).single(), 'getProduct');
}

export async function findProductBySku(businessId: string, sku: string): Promise<ProductRow | null> {
  const { data } = await db.from('products').select('*').eq('business_id', businessId).eq('sku_code', sku.toUpperCase()).maybeSingle();
  return (data as ProductRow | null) ?? null;
}

export async function recentProductNames(businessId: string, limit = 40): Promise<string[]> {
  const { data } = await db.from('products').select('name').eq('business_id', businessId).order('updated_at', { ascending: false }).limit(limit);
  return (data ?? []).map((r) => r.name as string);
}

export async function upsertCustomer(businessId: string, name: string, attempt = 0): Promise<string> {
  // The last line of defence: whichever path got here, a placeholder or a field name never becomes a saved customer.
  if (!realBuyerName(name)) throw new Error(`[db:upsertCustomer] refused a placeholder name: ${String(name).slice(0, 40)}`);
  const existing = await db.from('customers').select('id').eq('business_id', businessId).eq('name_key', norm(name)).maybeSingle();
  if (existing.data) return existing.data.id as string;
  const ins = await db.from('customers').insert({ business_id: businessId, name: name.trim() }).select('id').single();
  if (ins.error?.code === '23505' && attempt < 3) return upsertCustomer(businessId, name, attempt + 1);
  return must<{ id: string }>(ins, 'upsertCustomer').id;
}

// ───────────── Ledger ─────────────

export async function createPendingBatch(
  actor: Actor, source: SourceChannel, drafts: TxnDraft[], occurredAt?: string,
): Promise<{ batchId: string; rows: TxnRow[] }> {
  const batchId = crypto.randomUUID();
  const rows = [];
  const base = Date.now();
  for (const [i, d] of drafts.entries()) {
    const product = d.product_id !== undefined ? null : d.item_name && (d.tx_type === 'sale' || d.tx_type === 'restock') ? await upsertProduct(actor.business.id, d.item_name) : null;
    const buyer = realBuyerName(d.customer_name);
    const customerId = d.customer_id !== undefined ? d.customer_id : buyer ? await upsertCustomer(actor.business.id, buyer) : null;
    rows.push({
      business_id: actor.business.id,
      batch_id: batchId,
      logged_by_user_id: d.logged_by_user_id ?? actor.user.id,
      customer_id: customerId,
      product_id: d.product_id !== undefined ? d.product_id : (product?.id ?? null),
      tx_type: d.tx_type,
      category: d.category,
      description: d.description,
      quantity: d.quantity,
      unit_price_ngn: d.unit_price_ngn,
      total_amount_ngn: d.total_amount_ngn,
      amount_paid_ngn: d.amount_paid_ngn,
      payment_method: d.payment_method,
      source_channel: source,
      bank_session_id: d.bank_session_id ?? null,
      sender_bank_name: d.sender_bank_name ?? null,
      ocr_fraud_flag: d.ocr_fraud_flag ?? false,
      ocr_fraud_reason: d.ocr_fraud_reason ?? null,
      // Only entries from a checked-out tab carry these (migration 046); every other entry is saved exactly as before.
      ...(d.section ? { section: d.section, tab_id: d.tab_id ?? null, tab_label: d.tab_label ?? null } : {}),
      status: 'pending_confirm',
      created_at: new Date(base + i).toISOString(),     // one millisecond apart, in the order typed: "line 3" means the same line every time it is looked up
      ...(d.transaction_date ? { transaction_date: d.transaction_date } : occurredAt ? { transaction_date: occurredAt } : {}),
    });
  }
  const inserted = must<TxnRow[]>(await db.from('transactions').insert(rows).select('*'), 'insertTxns');
  return { batchId, rows: inserted };
}

/**
 * Move a batch that is still WAITING for Confirm to another day. Only pending rows of this business change (a confirmed entry has already moved stock and
 * customer totals, so it is never re-dated here). Returns how many entries moved; 0 = nothing was waiting.
 */
export async function setPendingDate(businessId: string, batchId: string, iso: string): Promise<number> {
  const res = await db.from('transactions').update({ transaction_date: iso })
    .eq('business_id', businessId).eq('batch_id', batchId).eq('status', 'pending_confirm').select('id');
  return must<{ id: string }[]>(res, 'setPendingDate').length;
}

/** The newest batch this person still has waiting for Confirm (within `maxAgeMs`), or null. Used by the typed DATE command. */
export async function latestPendingBatch(actor: Actor, maxAgeMs = 6 * 3_600_000): Promise<string | null> {
  const res = await db.from('transactions').select('batch_id, created_at')
    .eq('business_id', actor.business.id).eq('logged_by_user_id', actor.user.id).eq('status', 'pending_confirm')
    .order('created_at', { ascending: false }).limit(1);
  const row = must<{ batch_id: string; created_at: string }[]>(res, 'latestPendingBatch')[0];
  return row && Date.now() - Date.parse(row.created_at) <= maxAgeMs ? row.batch_id : null;
}

export async function getBatchRows(batchId: string): Promise<(TxnRow & { customers: { name: string; phone_number?: string | null } | null })[]> {
  return must(await db.from('transactions').select('*, customers(name, phone_number)').eq('batch_id', batchId).order('created_at').order('id'), 'getBatchRows');
}

export async function confirmBatch(batchId: string): Promise<number> {
  const { data, error } = await db.rpc('confirm_batch', { p_batch_id: batchId });
  if (error) throw new Error(`[db:confirmBatch] ${error.message}`);
  return Number(data ?? 0);
}

export async function undoBatch(batchId: string): Promise<boolean> {
  const { data, error } = await db.rpc('undo_batch', { p_batch_id: batchId });
  if (error) throw new Error(`[db:undoBatch] ${error.message}`);
  return data === true;
}

export async function setReceiptUrl(batchId: string, path: string): Promise<void> {
  await db.from('transactions').update({ receipt_pdf_url: path }).eq('batch_id', batchId);
}

/** Latest batch by this person that UNDO can still reverse. */
export async function latestUndoableBatch(businessId: string, userId: string): Promise<string | null> {
  const fiveMinAgo = new Date(Date.now() - 5 * 60_000).toISOString();
  const { data } = await db.from('transactions')
    .select('batch_id, status, confirmed_at')
    .eq('business_id', businessId).eq('logged_by_user_id', userId)
    .in('status', ['pending_confirm', 'confirmed'])
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (!data) return null;
  if (data.status === 'pending_confirm') return data.batch_id as string;
  return (data.confirmed_at as string) >= fiveMinAgo ? (data.batch_id as string) : null;
}

/** Same NIP session id seen before (any business) = recycled/forged screenshot. */
export async function findBankSessionReuse(sessionId: string, preferBusinessId?: string): Promise<{ business_id: string; transaction_date: string } | null> {
  // The caller's own earlier entry wins, so a duplicate of your OWN screenshot is reported as yours even when another shop also holds one.
  if (preferBusinessId) {
    const own = await db.from('transactions').select('business_id, transaction_date')
      .eq('bank_session_id', sessionId).eq('business_id', preferBusinessId).neq('status', 'undone').limit(1).maybeSingle();
    if (own.data) return own.data as { business_id: string; transaction_date: string };
  }
  const { data } = await db.from('transactions').select('business_id, transaction_date')
    .eq('bank_session_id', sessionId).neq('status', 'undone').limit(1).maybeSingle();
  return (data as { business_id: string; transaction_date: string } | null) ?? null;
}

// ───────────── Analytics (numbers come from SQL, never from the LLM) ─────────────

export interface LedgerSummary {
  revenue_ngn: number; cash_in_ngn: number; expenses_ngn: number; restock_ngn: number;
  debt_collected_ngn: number; net_profit_ngn: number; tx_count: number;
  /** Present once the database has migration 005 (true profit); absent before, and then net_profit_ngn is only "cash left". */
  cogs_ngn?: number; gross_profit_ngn?: number; unpriced_revenue_ngn?: number;
}

export async function ledgerSummary(businessId: string, from: Date, to: Date): Promise<LedgerSummary> {
  const { data, error } = await db.rpc('ledger_summary', { p_business_id: businessId, p_from: from.toISOString(), p_to: to.toISOString() });
  if (error) throw new Error(`[db:ledgerSummary] ${error.message}`);
  const r = ((data as Record<string, string | number>[])[0] ?? {}) as Record<string, string | number>;
  const n = (k: string) => Number(r[k] ?? 0);
  return {
    revenue_ngn: n('revenue_ngn'), cash_in_ngn: n('cash_in_ngn'), expenses_ngn: n('expenses_ngn'), restock_ngn: n('restock_ngn'),
    debt_collected_ngn: n('debt_collected_ngn'), net_profit_ngn: n('net_profit_ngn'), tx_count: n('tx_count'),
    ...('cogs_ngn' in r ? { cogs_ngn: n('cogs_ngn'), gross_profit_ngn: n('gross_profit_ngn'), unpriced_revenue_ngn: n('unpriced_revenue_ngn') } : {}),
  };
}

export async function expensesByCategory(businessId: string, from: Date, to: Date): Promise<{ category: string; amount: number }[]> {
  const { data } = await db.rpc('expenses_by_category', { p_business_id: businessId, p_from: from.toISOString(), p_to: to.toISOString() });
  return ((data ?? []) as { category: string; amount_ngn: string }[]).map((r) => ({ category: r.category, amount: Number(r.amount_ngn) }));
}

export async function topProducts(businessId: string, from: Date, to: Date, limit = 5): Promise<{ name: string; qty: number; revenue: number }[]> {
  const { data } = await db.rpc('top_products', { p_business_id: businessId, p_from: from.toISOString(), p_to: to.toISOString(), p_limit: limit });
  return ((data ?? []) as { name: string; qty: string; revenue_ngn: string }[]).map((r) => ({ name: r.name, qty: Number(r.qty), revenue: Number(r.revenue_ngn) }));
}

/** `unnamed` = the saved name is a placeholder (the money is real, the person is not known): never nudged, never chased, never shown to the AI as someone who owes. */
export interface Debtor { id: string; name: string; unnamed?: boolean; phone_number: string | null; outstanding_debt_ngn: number; debt_since: string | null; debt_due_date: string | null; last_reminder_sent_at: string | null }

export async function debtors(businessId: string, limit = 20): Promise<Debtor[]> {
  const { data } = await db.from('customers').select('id, name, phone_number, outstanding_debt_ngn, debt_since, debt_due_date, last_reminder_sent_at')
    .eq('business_id', businessId).gt('outstanding_debt_ngn', 0)
    .order('outstanding_debt_ngn', { ascending: false }).limit(limit);
  return ((data ?? []) as Debtor[]).map((d) => (isPlaceholderName(d.name) ? { ...d, name: NO_NAME_LABEL, unnamed: true, outstanding_debt_ngn: Number(d.outstanding_debt_ngn) } : { ...d, outstanding_debt_ngn: Number(d.outstanding_debt_ngn) }));
}

export async function deadStock(businessId: string, days = 21): Promise<ProductRow[]> {
  const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
  const { data } = await db.from('products').select('*')
    .eq('business_id', businessId).gt('stock_qty', 0).lt('last_sold_at', cutoff)
    .order('last_sold_at', { ascending: true }).limit(10);
  return (data ?? []) as ProductRow[];
}

export async function lowStock(businessId: string, productName?: string): Promise<ProductRow[]> {
  let q = db.from('products').select('*').eq('business_id', businessId);
  if (productName) q = q.eq('name_key', norm(productName));
  const { data } = await q.order('stock_qty', { ascending: true }).limit(10);
  return (data ?? []) as ProductRow[];
}

/** Dedupe for scheduled sends. Returns false if already sent for this period. */
export async function claimOutbound(businessId: string, kind: string, periodKey: string): Promise<boolean> {
  const { error } = await db.from('outbound_log').insert({ business_id: businessId, kind, period_key: periodKey });
  if (!error) return true;
  if (error.code === '23505') return false;
  throw new Error(`[db:claimOutbound] ${error.message}`);
}

/** Takes back a send claim whose send did not happen, so that the same period can be sent later (a manual re-run, a retry) instead of being lost. */
export async function releaseOutbound(businessId: string, kind: string, periodKey: string): Promise<void> {
  await db.from('outbound_log').delete().eq('business_id', businessId).eq('kind', kind).eq('period_key', periodKey);
}

// ───────────── Storage ─────────────

export async function uploadFile(bucket: string, path: string, body: Buffer, contentType: string): Promise<string> {
  const { error } = await db.storage.from(bucket).upload(path, body, { contentType, upsert: true });
  if (error) throw new Error(`[storage:${bucket}] ${error.message}`);
  return path;
}

/** Meta fetches media from this URL once; keep TTL short. */
export async function signedUrl(bucket: string, path: string, ttlSeconds = 3600): Promise<string> {
  const { data, error } = await db.storage.from(bucket).createSignedUrl(path, ttlSeconds);
  if (error || !data) throw new Error(`[storage:sign] ${error?.message}`);
  return data.signedUrl;
}

export async function downloadFile(bucket: string, path: string): Promise<Buffer> {
  const { data, error } = await db.storage.from(bucket).download(path);
  if (error || !data) throw new Error(`[storage:download] ${error?.message}`);
  return Buffer.from(await data.arrayBuffer());
}

/**
 * Remember that a shop was given a plan payment link (migration 053), so the admin can see who tried to pay and did not. Best effort: it never throws and never
 * delays or blocks a payment (if the table is not there yet, the line is simply not saved).
 */
export async function recordCheckoutAttempt(a: { business_id: string; tier: string; cycle: 'monthly' | 'annual'; method: 'card' | 'transfer'; source: 'whatsapp' | 'web'; amount_ngn: number; reference: string | null }): Promise<void> {
  try {
    const { error } = await db.from('checkout_attempts').insert({ business_id: a.business_id, tier: a.tier, cycle: a.cycle, method: a.method, source: a.source, amount_ngn: a.amount_ngn, paystack_reference: a.reference });
    if (error) console.error('[checkout_attempts] not saved:', error.message);
  } catch (e) { console.error('[checkout_attempts] not saved:', (e as Error).message); }
}
