/**
 * WEEKLY growth report: pure calculation. Rows in, numbers out. No database, no WhatsApp, no clock except `now` passed in.
 * Read-only by construction: this file cannot write anything.
 *
 * Every figure here is defined in docs/WEEKLY_REPORT.md. The three that are NOT reliable are marked (see `LIMITS`).
 */
import { isPromptMetric } from './limitHits.js';
import { PAID_TIERS as PAID_TIER_IDS } from '../config/plans.js';
import { isUnnamed } from './businessName.js';

export const ACTIVATION_DAYS = 7;
export const PAID_TIERS: string[] = [...PAID_TIER_IDS];
const DAY = 86_400_000;
const WAT = 3_600_000;   // Nigeria is UTC+1 all year

export interface BizRow {
  id: string; owner_phone: string; name: string | null; created_at: string; trial_ends_at: string | null;
  subscription_tier: string; subscription_expires_at: string | null; signup_source: string | null; referred_by_business_id: string | null;
  about_business?: string | null; heard_from?: string | null; business_kind?: string | null;
}
export interface TxRow { business_id: string; status: string; tx_type: string; created_at: string; confirmed_at: string | null }
export interface VideoRow { business_id: string; status: string; created_at: string }
export interface PosterRow { business_id: string; day: string; calls: number }
export interface CustRow { business_id: string; created_at: string; debt_since: string | null; outstanding_debt_ngn: number | string | null }
export interface PayRow { business_id: string | null; amount_ngn: number | string; created_at: string; processed_at: string | null; status: string; raw_payload?: unknown }
export interface LimitRow { business_id: string; metric: string; created_at: string }
export interface Data { businesses: BizRow[]; tx: TxRow[]; videos: VideoRow[]; posters: PosterRow[]; customers: CustRow[]; payments: PayRow[]; extraBusinesses?: BizRow[]; /** Plan limits reached (migration 037). Absent when the table is not there yet. */ limitHits?: LimitRow[] }

/** Numbers that are not real customers: the fake test range and the admin's own number. */
export const isTestNumber = (phone: string | null | undefined, adminPhone?: string | null): boolean => {
  const p = String(phone ?? '').replace(/\D/g, '');
  return !p || p.startsWith('2349000000') || (!!adminPhone && p === adminPhone.replace(/\D/g, ''));
};

/** The Monday (Nigerian time) that starts the week containing `iso`, as YYYY-MM-DD. */
export function weekKey(iso: string): string {
  const d = new Date(Date.parse(iso) + WAT);                       // shift so UTC getters read Nigerian clock time
  const dow = (d.getUTCDay() + 6) % 7;                              // Monday = 0
  const mon = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - dow));
  return mon.toISOString().slice(0, 10);
}
export const watDate = (iso: string): string => new Date(Date.parse(iso) + WAT).toISOString().slice(0, 10);

export const sourceOf = (b: Pick<BizRow, 'signup_source' | 'referred_by_business_id'>): string => b.signup_source ?? (b.referred_by_business_id ? 'referral' : 'direct');

export interface Facts {
  id: string; week: string; source: string; tier: string;
  named: boolean; answered: boolean;
  /** Registered (PROXY): has a name OR has answered what they sell / products-or-services. The name is now asked AFTER the first win, so it alone no longer means "registered". */
  registered: boolean;
  entries: number; sale: boolean; expense: boolean; restock: boolean; debtRepay: boolean;
  debt: boolean; videoDone: boolean; videoTried: boolean; poster: boolean;
  entry2: boolean; activated: boolean; matured: boolean;
  everTx: boolean; everConfirmed: boolean; waiting: boolean; undoneOnly: boolean;
  trialEnded: boolean;
  /** Reached any plan limit within the first 3 days (migration 037), and which limits. */
  hitLimit3: boolean; limitMetrics: string[];
  paidEver: boolean; payingNow: boolean; inGrace: boolean; lapsed: boolean; granted: boolean; revenue: number;
}

const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

export function factsFor(b: BizRow, d: Data, now: number): Facts {
  const t0 = Date.parse(b.created_at), t7 = t0 + ACTIVATION_DAYS * DAY, day7 = watDate(new Date(t7).toISOString());
  const tx = d.tx.filter((x) => x.business_id === b.id);
  const conf = tx.filter((x) => x.status === 'confirmed');
  const early = conf.filter((x) => { const t = Date.parse(x.confirmed_at ?? x.created_at); return t >= t0 && t < t7; });
  const types = new Set(early.map((x) => x.tx_type));
  const vids = d.videos.filter((v) => v.business_id === b.id);
  const videoDone = vids.some((v) => v.status === 'completed' && Date.parse(v.created_at) < t7);
  const poster = d.posters.some((p) => p.business_id === b.id && num(p.calls) > 0 && p.day <= day7);
  const debt = d.customers.some((c) => c.business_id === b.id && Date.parse(c.created_at) < t7 && (!!c.debt_since || num(c.outstanding_debt_ngn) > 0));
  const paid = d.payments.filter((p) => p.business_id === b.id && p.processed_at && p.status === 'success');
  const paidTier = PAID_TIERS.includes(b.subscription_tier);
  const expiry = b.subscription_expires_at ? Date.parse(b.subscription_expires_at) : null;
  const entry2 = early.length >= 2;
  const t3 = t0 + 3 * DAY;
  const limitMetrics = [...new Set((d.limitHits ?? []).filter((h) => !isPromptMetric(h.metric) && h.business_id === b.id && Date.parse(h.created_at) >= t0 && Date.parse(h.created_at) < t3).map((h) => h.metric))];
  return {
    id: b.id, week: weekKey(b.created_at), source: sourceOf(b), tier: b.subscription_tier,
    // `answered` = really answered a profile question. "heard from" is not counted: a campaign tag fills it in on arrival, before any question.
    named: !isUnnamed(b.name), answered: !!(b.about_business || b.business_kind), registered: !isUnnamed(b.name) || !!(b.about_business || b.business_kind),
    entries: early.length, sale: types.has('sale'), expense: types.has('expense'), restock: types.has('restock'), debtRepay: types.has('debt_repayment'),
    debt, videoDone, videoTried: vids.length > 0, poster,
    entry2, activated: entry2 || videoDone || poster, matured: now >= t7,
    everTx: tx.length > 0, everConfirmed: conf.length > 0,
    waiting: tx.length > 0 && conf.length === 0 && tx.some((x) => x.status === 'pending_confirm'),
    undoneOnly: tx.length > 0 && conf.length === 0 && tx.every((x) => x.status === 'undone'),
    trialEnded: !!b.trial_ends_at && Date.parse(b.trial_ends_at) < now,
    hitLimit3: limitMetrics.length > 0, limitMetrics,
    paidEver: paid.length > 0,
    payingNow: paid.length > 0 && paidTier,
    inGrace: paid.length > 0 && paidTier && expiry !== null && expiry < now,
    lapsed: paid.length > 0 && !paidTier,
    granted: paid.length === 0 && paidTier,           // a paid plan nobody paid for (GRANT PLAN pilots): never counted as paying
    revenue: paid.reduce((a, p) => a + num(p.amount_ngn), 0),
  };
}

export interface Stats {
  signups: number; registered: number; named: number; answered: number;
  entry2: number; anyEntry: number; sale: number; expense: number; debt: number; videoDone: number; poster: number; activated: number; open: number;
  waiting: number; undoneOnly: number; videoTriedNotDone: number;
  /** Shops that reached a plan limit in their first 3 days, how many of them have paid, and which limits (a shop can hit several). */
  limitHit3: number; limitHit3Paid: number; limitByMetric: Record<string, number>;
  trialStarts: number; trialEnded: number; paidEver: number; convertedOfEnded: number; payingNow: number; starter: number; growth: number; inGrace: number; lapsed: number; granted: number; revenue: number;
}
export const statsOf = (fs: Facts[]): Stats => {
  const c = (f: (x: Facts) => boolean) => fs.filter(f).length;
  return {
    signups: fs.length, registered: c((x) => x.registered), named: c((x) => x.named), answered: c((x) => x.answered),
    entry2: c((x) => x.entry2), anyEntry: c((x) => x.entries >= 1), sale: c((x) => x.sale), expense: c((x) => x.expense), debt: c((x) => x.debt),
    videoDone: c((x) => x.videoDone), poster: c((x) => x.poster), activated: c((x) => x.activated), open: c((x) => !x.matured),
    waiting: c((x) => x.waiting), undoneOnly: c((x) => x.undoneOnly), videoTriedNotDone: c((x) => x.videoTried && !x.videoDone),
    limitHit3: c((x) => x.hitLimit3), limitHit3Paid: c((x) => x.hitLimit3 && x.paidEver),
    limitByMetric: fs.reduce((m, x) => { for (const k of x.limitMetrics) m[k] = (m[k] ?? 0) + 1; return m; }, {} as Record<string, number>),
    trialStarts: fs.length, trialEnded: c((x) => x.trialEnded), paidEver: c((x) => x.paidEver), convertedOfEnded: c((x) => x.trialEnded && x.paidEver),
    payingNow: c((x) => x.payingNow), starter: c((x) => x.payingNow && x.tier === 'starter_5k'), growth: c((x) => x.payingNow && x.tier === 'growth_15k'),
    inGrace: c((x) => x.inGrace), lapsed: c((x) => x.lapsed), granted: c((x) => x.granted), revenue: fs.reduce((a, x) => a + x.revenue, 0),
  };
};

export interface Report {
  weeks: string[]; sources: string[]; total: Stats;
  byWeek: Record<string, Stats>; bySource: Record<string, Stats>; matrix: Record<string, Record<string, number>>;
  collected: Record<string, { subscription: number; payments: number; other: number }>; collectedTotal: number; otherTotal: number; excluded: number;
}

/** `weeks` = how many Nigerian weeks back (including this one). Only businesses created inside the window are cohorts. */
export function buildReport(d: Data, now: number, opts: { weeks?: number; adminPhone?: string | null } = {}): Report {
  const nWeeks = Math.min(26, Math.max(1, Math.round(opts.weeks ?? 4)));
  const thisWeek = weekKey(new Date(now).toISOString());
  const first = new Date(Date.parse(thisWeek + 'T00:00:00Z') - (nWeeks - 1) * 7 * DAY).toISOString().slice(0, 10);
  const weeks: string[] = []; for (let i = 0; i < nWeeks; i++) weeks.push(new Date(Date.parse(first + 'T00:00:00Z') + i * 7 * DAY).toISOString().slice(0, 10));
  const inWindow = d.businesses.filter((b) => weekKey(b.created_at) >= first);
  const real = inWindow.filter((b) => !isTestNumber(b.owner_phone, opts.adminPhone));
  const facts = real.map((b) => factsFor(b, d, now));

  const byWeek: Record<string, Stats> = {}; const bySource: Record<string, Stats> = {}; const matrix: Record<string, Record<string, number>> = {};
  for (const w of weeks) byWeek[w] = statsOf(facts.filter((f) => f.week === w));
  const sources = [...new Set(facts.map((f) => f.source))];
  for (const s of sources) { bySource[s] = statsOf(facts.filter((f) => f.source === s)); matrix[s] = Object.fromEntries(weeks.map((w) => [w, facts.filter((f) => f.source === s && f.week === w).length])); }
  sources.sort((a, b) => bySource[b]!.signups - bySource[a]!.signups || a.localeCompare(b));

  // Money is by the week the payment arrived, for every real shop (not only this window's signups). Test numbers excluded the same way.
  const all = new Map<string, BizRow>([...(d.extraBusinesses ?? []), ...d.businesses].map((b) => [b.id, b]));
  const collected: Report['collected'] = Object.fromEntries(weeks.map((w) => [w, { subscription: 0, payments: 0, other: 0 }]));
  let collectedTotal = 0, otherTotal = 0;
  for (const p of d.payments) {
    if (p.status !== 'success' || !p.business_id) continue;
    const b = all.get(p.business_id); if (!b || isTestNumber(b.owner_phone, opts.adminPhone)) continue;
    const w = weekKey(p.created_at); if (!collected[w]) continue;
    // A subscription charge carries the database's "applied" stamp. Any other successful charge is a boost pass or extra videos.
    if (p.processed_at) { collected[w]!.subscription += num(p.amount_ngn); collected[w]!.payments += 1; collectedTotal += num(p.amount_ngn); }
    else { collected[w]!.other += num(p.amount_ngn); otherTotal += num(p.amount_ngn); }
  }
  return { weeks, sources, total: statsOf(facts), byWeek, bySource, matrix, collected, collectedTotal, otherTotal, excluded: inWindow.length - real.length };
}

/** What this report cannot know. Printed under every report so nobody reads a number as more certain than it is. */
export const LIMITS = [
  'Registration "completed" is a PROXY: the business has a name or answered what it sells. No timestamp or "finished" flag exists, so skipping every question looks the same as stopping. Shops from before the profile questions only have the name test.',
  'Flyers are only visible when an AI flyer was made (usage log). A plain flyer, or one made before usage logging, leaves no record. Videos are exact.',
  'Limit hits (days 1-3) need migration 037; earlier shops have none.',
  '"Told us but never confirmed" counts shops with entries and none ever confirmed. It cannot tell "forgot to tap" from "changed their mind".',
];
