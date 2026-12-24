/**
 * The maths behind the admin "Revenue" page. Pure (facts in, numbers out) so it is unit-tested. It never decides anything for a shop: it only shows the owner of the
 * business where money is coming from and where it is being lost.
 */
import { isPaidTier } from './tiers';
import { PRICE, type ShopStatus } from './adminMetrics';

const DAY = 86_400_000, HOUR = 3_600_000;

export interface RevShop { id: string; name: string; phone: string; tier: string; cycle: string; status: ShopStatus; createdAt: string; trialEndsAt: string; expiresAt: string; hasEntries: boolean; activeDays7: number; entries7: number; revenue30: number }
export interface Attempt { business_id: string; tier: string; cycle: string; method: 'card' | 'transfer'; source: 'whatsapp' | 'web'; amount_ngn: number; paystack_reference: string | null; created_at: string }
/** A successful plan charge: from the webhook's record of it. `tier` is null for a renewal Paystack took by itself (the charge does not say which plan). */
export interface PlanPayment { business_id: string; reference: string; amount_ngn: number; at: string; tier: string | null }

/** Paying right now: on a paid plan that has not run out. */
export const isPayingNow = (s: { tier: string; expiresAt: string }, now: number): boolean => isPaidTier(s.tier) && new Date(s.expiresAt).getTime() > now;

export interface FunnelStep { label: string; n: number; pctOfSignups: number }
/** Shops that signed up in the last `days` days, and how far each got. Steps are shares of those signups, not a strict chain: a shop can pay without being in the habit. */
export function funnel(shops: RevShop[], attempts: Attempt[], payments: PlanPayment[], now: number, days = 30): FunnelStep[] {
  const cohort = shops.filter((s) => now - new Date(s.createdAt).getTime() <= days * DAY);
  const ids = new Set(cohort.map((s) => s.id));
  const opened = new Set(attempts.filter((a) => ids.has(a.business_id)).map((a) => a.business_id));
  const paid = new Set([...payments.filter((p) => ids.has(p.business_id)).map((p) => p.business_id), ...cohort.filter((s) => isPayingNow(s, now)).map((s) => s.id)]);
  const n = cohort.length, pct = (x: number) => (n ? Math.round((x / n) * 100) : 0);
  const steps: [string, number][] = [
    ['Signed up', n],
    ['Recorded something', cohort.filter((s) => s.hasEntries).length],
    ['In the habit now (4+ days of the last 7)', cohort.filter((s) => s.status === 'habit').length],
    ['Opened a payment link', opened.size],
    ['Paid for a plan', paid.size],
  ];
  return steps.map(([label, x]) => ({ label, n: x, pctOfSignups: pct(x) }));
}

export interface WayStats { opened: number; paid: number; ratePct: number | null }
const stat = (rows: Attempt[], paidRefs: Set<string>, now: number): WayStats => {
  // A link opened in the last hour has had no real chance to be paid yet, so it is not counted against the rate.
  const settled = rows.filter((a) => now - new Date(a.created_at).getTime() >= HOUR);
  const paid = settled.filter((a) => a.paystack_reference && paidRefs.has(a.paystack_reference)).length;
  return { opened: rows.length, paid: rows.filter((a) => a.paystack_reference && paidRefs.has(a.paystack_reference)).length, ratePct: settled.length ? Math.round((paid / settled.length) * 100) : null };
};
/** Of the payment links opened, how many were paid: overall, by way of paying and by where the link was opened. */
export function attemptStats(attempts: Attempt[], payments: PlanPayment[], now: number, days = 30): { all: WayStats; card: WayStats; transfer: WayStats; whatsapp: WayStats; web: WayStats } {
  const rows = attempts.filter((a) => now - new Date(a.created_at).getTime() <= days * DAY);
  const refs = new Set(payments.map((p) => p.reference));
  return { all: stat(rows, refs, now), card: stat(rows.filter((a) => a.method === 'card'), refs, now), transfer: stat(rows.filter((a) => a.method === 'transfer'), refs, now),
    whatsapp: stat(rows.filter((a) => a.source === 'whatsapp'), refs, now), web: stat(rows.filter((a) => a.source === 'web'), refs, now) };
}

export interface Abandoned { id: string; name: string; phone: string; tier: string; cycle: string; method: string; source: string; amount: number; at: string; hoursAgo: number }
/** Shops that were given a payment link, did not pay it, and are still not paying: one line each (their latest link), newest first. Links under an hour old are left alone. */
export function abandoned(attempts: Attempt[], payments: PlanPayment[], shops: RevShop[], now: number, days = 14): Abandoned[] {
  const refs = new Set(payments.map((p) => p.reference));
  const byShop = new Map(shops.map((s) => [s.id, s]));
  const latest = new Map<string, Attempt>();
  for (const a of attempts) {
    const age = now - new Date(a.created_at).getTime();
    if (age < HOUR || age > days * DAY) continue;
    const cur = latest.get(a.business_id);
    if (!cur || a.created_at > cur.created_at) latest.set(a.business_id, a);
  }
  const out: Abandoned[] = [];
  for (const a of latest.values()) {
    const shop = byShop.get(a.business_id);
    if (!shop || isPayingNow(shop, now)) continue;
    // Any later paid link from the same shop, or this one paid, means it did pay.
    if (attempts.some((x) => x.business_id === a.business_id && x.created_at >= a.created_at && x.paystack_reference && refs.has(x.paystack_reference))) continue;
    out.push({ id: shop.id, name: shop.name, phone: shop.phone, tier: a.tier, cycle: a.cycle, method: a.method, source: a.source, amount: Number(a.amount_ngn), at: a.created_at, hoursAgo: Math.round((now - new Date(a.created_at).getTime()) / HOUR) });
  }
  return out.sort((x, y) => y.at.localeCompare(x.at));
}

export interface Ready { id: string; name: string; tier: string; activeDays7: number; entries7: number; revenue30: number; trialDaysLeft: number | null; lastLinkHoursAgo: number | null }
/** Not paying, and using it like a daily habit: the owners most likely to say yes. Biggest sales first. */
export function readyToPay(shops: RevShop[], attempts: Attempt[], now: number): Ready[] {
  const lastLink = new Map<string, string>();
  for (const a of attempts) if (!lastLink.get(a.business_id) || a.created_at > lastLink.get(a.business_id)!) lastLink.set(a.business_id, a.created_at);
  return shops.filter((s) => !isPayingNow(s, now) && s.status === 'habit')
    .map((s) => {
      const l = lastLink.get(s.id);
      return { id: s.id, name: s.name, tier: s.tier, activeDays7: s.activeDays7, entries7: s.entries7, revenue30: s.revenue30,
        trialDaysLeft: s.tier === 'trial' ? Math.max(0, Math.ceil((new Date(s.trialEndsAt).getTime() - now) / DAY)) : null, lastLinkHoursAgo: l ? Math.round((now - new Date(l).getTime()) / HOUR) : null };
    })
    .sort((a, b) => b.revenue30 - a.revenue30);
}

export interface Lapsed { id: string; name: string; phone: string; lastTier: string | null; lastAmount: number; monthly: number; endedAt: string; daysAgo: number; activeDays7: number }
/** Shops that paid for a plan before and are not paying now, with what that was worth a month. Biggest first. */
export function lapsedPlans(shops: RevShop[], payments: PlanPayment[], now: number): { rows: Lapsed[]; monthlyLost: number } {
  const last = new Map<string, PlanPayment>();
  for (const p of payments) if (!last.get(p.business_id) || p.at > last.get(p.business_id)!.at) last.set(p.business_id, p);
  const rows: Lapsed[] = [];
  for (const s of shops) {
    const p = last.get(s.id);
    if (!p || isPayingNow(s, now)) continue;
    const price = p.tier ? (PRICE as Record<string, { monthly: number; annual: number }>)[p.tier] : undefined;
    // A charge that does not say its plan (a renewal Paystack took by itself): a payment of ₦60,000 or more can only have been a year, so spread it over 12 months.
    const monthly = Math.round(price ? (p.amount_ngn >= price.annual * 12 * 0.9 ? price.annual : price.monthly) : p.amount_ngn >= 60_000 ? p.amount_ngn / 12 : p.amount_ngn);
    rows.push({ id: s.id, name: s.name, phone: s.phone, lastTier: p.tier, lastAmount: Number(p.amount_ngn), monthly, endedAt: s.expiresAt, daysAgo: Math.max(0, Math.floor((now - new Date(s.expiresAt).getTime()) / DAY)), activeDays7: s.activeDays7 });
  }
  rows.sort((a, b) => b.monthly - a.monthly);
  return { rows, monthlyLost: rows.reduce((a, r) => a + r.monthly, 0) };
}

/** What came in for plans in the last `days` days, and from how many shops. */
export function planIncome(payments: PlanPayment[], now: number, days = 30): { ngn: number; payments: number; shops: number } {
  const rows = payments.filter((p) => now - new Date(p.at).getTime() <= days * DAY);
  return { ngn: Math.round(rows.reduce((a, p) => a + Number(p.amount_ngn), 0)), payments: rows.length, shops: new Set(rows.map((p) => p.business_id)).size };
}

const GENERIC = new Set(['shop', 'shops', 'store', 'stores', 'ventures', 'venture', 'enterprises', 'enterprise', 'ltd', 'limited', 'nigeria', 'and', 'the', 'of', 'my', 'business', 'global', 'concept', 'concepts', 'nig']);
/** A business name reduced to what makes it THAT business: lower case, no accents or punctuation, no filler words, and a plural "s" dropped. Empty when nothing distinctive is left ("My Business"). Pure. */
export function nameKey(name: string): string {
  const words = name.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean)
    .filter((w) => !GENERIC.has(w)).map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w));
  const key = words.sort().join(' ');
  return key.replace(/\s/g, '').length >= 3 ? key : '';
}

export interface RepeatShop { id: string; name: string; phone: string; tier: string; createdAt: string; paying: boolean; status: ShopStatus }
export interface RepeatGroup { key: string; shops: RepeatShop[]; paid: boolean; firstAt: string; lastAt: string }
/**
 * Shops under different phone numbers that carry the same business name: the signature of someone who starts a new free trial on a new number. It is only a hint (two real
 * shops can share a name like "Ada Fabrics"), so it is shown to a person, never acted on by itself. Groups that have a paying shop are kept but marked, newest first.
 */
export function repeatGroups(shops: RevShop[], now: number): RepeatGroup[] {
  const by = new Map<string, RevShop[]>();
  for (const s of shops) { const k = nameKey(s.name); if (k) by.set(k, [...(by.get(k) ?? []), s]); }
  const out: RepeatGroup[] = [];
  for (const [key, list] of by) {
    if (new Set(list.map((s) => s.phone)).size < 2) continue;
    const sorted = [...list].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const rows = sorted.map((s) => ({ id: s.id, name: s.name, phone: s.phone, tier: s.tier, createdAt: s.createdAt, paying: isPayingNow(s, now), status: s.status }));
    out.push({ key, shops: rows, paid: rows.some((r) => r.paying), firstAt: sorted[0]!.createdAt, lastAt: sorted[sorted.length - 1]!.createdAt });
  }
  return out.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}

// ───────────── What led a shop to pay ─────────────
/** One row of the bot's `limit_hits` table: a shop reached a plan limit, or (name starts with "prompt:") was shown an offer. */
export interface PromptHit { business_id: string; metric: string; created_at: string }

const REASON_LABEL: Record<string, string> = {
  tx_logged_this_month: 'Reached the 60-entry limit',
  videos_used_this_month: 'Used up their videos',
  videos_per_day: 'Hit the daily video limit',
  ocr_scans_used_this_month: 'Wanted a fake-transfer check',
  pdf_receipts_used_this_month: 'Used up free receipts or statements',
  ceo_reports_used_this_month: 'Asked for a weekly report',
  flyers: 'Used up free flyers',
  ai_poster_credit: 'Used up the AI poster allowance',
  voice_per_day: 'Hit the daily voice-note limit',
  'prompt:debts': 'Saw "Starter reminds everyone who owes you"',
  'prompt:first_days': 'Saw their first-days summary',
  'prompt:last_trial_video': 'Finished their last trial video',
  'prompt:trial_ending': 'Saw "your trial is ending"',
  'prompt:watermark': 'Saw "remove the watermark"',
  'prompt:locked_theme': 'Tried a video theme',
  'prompt:locked_colour': 'Tried their own brand colour',
  'prompt:locked_staff': 'Tried to add staff',
  'prompt:locked_sheets': 'Tried Google Sheets',
  'prompt:staff_question': 'Said they have staff',
};
export const NO_REASON = 'none';
export const reasonLabel = (key: string): string => (key === NO_REASON ? 'Nothing recorded: they went to Plans on their own' : REASON_LABEL[key] ?? key.replace(/^prompt:/, '').replace(/_/g, ' '));
/** A prompt counts for a payment link opened up to this long after it. */
export const REASON_WINDOW_HOURS = 72;

export interface ReasonRow { key: string; label: string; wall: boolean; shops: number; opened: number; paid: number }
export interface ReasonView { rows: ReasonRow[]; firstPayers: number; explained: number; days: number }

/**
 * For every shop's FIRST plan payment, and for every payment link opened, which limit or offer did the shop see last (within 72 hours before)?
 *  - shops:  how many different shops saw this limit or offer in the period
 *  - opened: how many different shops opened a payment link soon after it
 *  - paid:   how many shops made their first payment soon after it
 * "Last seen" is not proof of cause, and a few payers is a handful of cases, not a pattern: the page says so.
 */
export function paymentReasons(hits: PromptHit[], attempts: Attempt[], payments: PlanPayment[], now: number, days = 90): ReasonView {
  const cutoff = now - days * DAY, win = REASON_WINDOW_HOURS * HOUR;
  const byShop = new Map<string, { at: number; metric: string }[]>();
  for (const h of hits) { const a = byShop.get(h.business_id) ?? []; a.push({ at: Date.parse(h.created_at), metric: h.metric }); byShop.set(h.business_id, a); }
  byShop.forEach((a) => a.sort((x, y) => x.at - y.at));
  const reasonAt = (shop: string, at: number): string => {
    let found = NO_REASON;
    for (const h of byShop.get(shop) ?? []) { if (h.at > at) break; if (h.at >= at - win) found = h.metric; }
    return found;
  };
  const shopsSaw = new Map<string, Set<string>>(), opened = new Map<string, Set<string>>(), paid = new Map<string, Set<string>>();
  const add = (m: Map<string, Set<string>>, key: string, shop: string) => { const s = m.get(key) ?? new Set<string>(); s.add(shop); m.set(key, s); };
  for (const h of hits) if (Date.parse(h.created_at) >= cutoff) add(shopsSaw, h.metric, h.business_id);
  for (const a of attempts) { const at = Date.parse(a.created_at); if (at >= cutoff) add(opened, reasonAt(a.business_id, at), a.business_id); }
  const first = new Map<string, PlanPayment>();
  for (const p of payments) { const cur = first.get(p.business_id); if (!cur || Date.parse(p.at) < Date.parse(cur.at)) first.set(p.business_id, p); }
  let firstPayers = 0, explained = 0;
  for (const p of first.values()) {
    if (Date.parse(p.at) < cutoff) continue;
    firstPayers++;
    const link = attempts.find((a) => a.business_id === p.business_id && a.paystack_reference && a.paystack_reference === p.reference);
    const key = reasonAt(p.business_id, Date.parse(link?.created_at ?? p.at));
    if (key !== NO_REASON) explained++;
    add(paid, key, p.business_id);
  }
  const keys = new Set<string>([...shopsSaw.keys(), ...opened.keys(), ...paid.keys()]);
  const rows: ReasonRow[] = [...keys].map((key) => ({ key, label: reasonLabel(key), wall: key !== NO_REASON && !key.startsWith('prompt:'), shops: shopsSaw.get(key)?.size ?? 0, opened: opened.get(key)?.size ?? 0, paid: paid.get(key)?.size ?? 0 }))
    .sort((a, b) => b.paid - a.paid || b.opened - a.opened || b.shops - a.shops || a.label.localeCompare(b.label));
  return { rows, firstPayers, explained, days };
}

