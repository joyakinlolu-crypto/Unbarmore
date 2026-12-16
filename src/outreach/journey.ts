import { isPaidTierId } from '../config/plans.js';
import { db } from '../db/supabase.js';
import { watDateKey } from '../lib/money.js';
import { monthStartWat } from './ingest.js';
import type { OutreachConfig } from './config.js';
import type { Funnel, OutreachRepo } from './repo.js';

/**
 * JOURNEY: the numbers for "Road to 1,000", counted from the real database, and two draft posts the founder can edit and publish (a daily line and a weekly recap).
 * Nothing is invented: every figure is counted here; what only a person knows (the lesson, what failed) is left as a [bracket] to fill in. "Without ads" is stated only
 * when JOURNEY_NO_ADS=true, because only the founder can vouch for that.
 *   JOURNEY_START_DATE   first day of the challenge (default 2026-12-14)      JOURNEY_DAYS         length (default 30)
 *   JOURNEY_SPRINT_GOAL  the believable goal for this period (default 100)    JOURNEY_GOAL         the long road (default 1000)
 */
type Env = Record<string, string | undefined>;
export interface JourneyConfig { startIso: string; startLabel: string; days: number; sprintGoal: number; goal: number; noAds: boolean }

export function journeyConfig(e: Env = process.env): JourneyConfig {
  const raw = (e.JOURNEY_START_DATE ?? '').trim();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : '2026-12-14';
  const n = (v: string | undefined, d: number, lo: number, hi: number) => { const x = Number(v); return v && Number.isFinite(x) ? Math.min(hi, Math.max(lo, Math.round(x))) : d; };
  return { startIso: new Date(`${date}T00:00:00+01:00`).toISOString(), startLabel: new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }), days: n(e.JOURNEY_DAYS, 30, 1, 365), sprintGoal: n(e.JOURNEY_SPRINT_GOAL, 100, 1, 1_000_000), goal: n(e.JOURNEY_GOAL, 1000, 1, 1_000_000), noAds: (e.JOURNEY_NO_ADS ?? '').toLowerCase() === 'true' };
}

export interface ShopRow { created_at: string; source: string | null; referred: boolean; paid: boolean; logged: boolean }
export interface SourceLine { source: string; signups: number; logged: number; paid: number }
export interface Journey {
  day: number; daysLeft: number; started: boolean; over: boolean; week: number;
  total: number; baseline: number; sinceStart: number; last24h: number; thisWeek: number; prevWeek: number;
  logged: number; paying: number; payingTotal: number; sources: SourceLine[];
}

const DAY = 86_400_000;
const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '0%');
const nice = (n: number) => n.toLocaleString('en-NG');

/** Pure. Everything is counted from each shop's own signup time, so no snapshots are needed and the numbers can be recomputed for any day. */
export function summariseJourney(shops: ShopRow[], cfg: Pick<JourneyConfig, 'startIso' | 'days'>, now: Date): Journey {
  const start = new Date(cfg.startIso).getTime(), t = now.getTime();
  const at = (s: ShopRow) => new Date(s.created_at).getTime();
  const since = shops.filter((s) => at(s) >= start);
  const dayN = t < start ? 0 : Math.floor((t - start) / DAY) + 1;
  const by = new Map<string, SourceLine>();
  for (const s of since) {
    const key = s.source ?? (s.referred ? 'referral' : 'direct');
    const l = by.get(key) ?? { source: key, signups: 0, logged: 0, paid: 0 };
    l.signups++; if (s.logged) l.logged++; if (s.paid) l.paid++; by.set(key, l);
  }
  return {
    day: dayN, daysLeft: Math.max(0, cfg.days - dayN), started: t >= start, over: dayN > cfg.days, week: dayN ? Math.floor((dayN - 1) / 7) + 1 : 0,
    total: shops.length, baseline: shops.length - since.length, sinceStart: since.length,
    last24h: shops.filter((s) => at(s) >= t - DAY).length, thisWeek: shops.filter((s) => at(s) >= t - 7 * DAY).length, prevWeek: shops.filter((s) => at(s) >= t - 14 * DAY && at(s) < t - 7 * DAY).length,
    logged: since.filter((s) => s.logged).length, paying: since.filter((s) => s.paid).length, payingTotal: shops.filter((s) => s.paid).length,
    sources: [...by.values()].sort((a, b) => b.signups - a.signups || a.source.localeCompare(b.source)),
  };
}

export interface JourneyExtras { funnel?: Funnel; spendUsd?: number }

export function journeyText(j: Journey, cfg: JourneyConfig, x: JourneyExtras = {}): string {
  const head = !j.started ? `📈 *Road to ${nice(cfg.goal)}* · starts ${cfg.startLabel} (day 0)` : j.over ? `📈 *Road to ${nice(cfg.goal)}* · day ${j.day}, the ${cfg.days} days are over` : `📈 *Road to ${nice(cfg.goal)}* · day ${j.day} of ${cfg.days}`;
  const top = j.sources[0];
  return [
    head, '',
    `*${nice(j.total)} shops* on Unbarmore (${nice(j.baseline)} when it started) · *${nice(j.sinceStart)} new* since ${cfg.startLabel}`,
    `${cfg.days}-day goal: ${nice(j.sinceStart)} of ${nice(cfg.sprintGoal)} new shops (${pct(j.sinceStart, cfg.sprintGoal)}) · long road: ${nice(j.total)} of ${nice(cfg.goal)}`,
    `Last 24 hours: +${nice(j.last24h)} · this week: +${nice(j.thisWeek)} · the week before: +${nice(j.prevWeek)}`,
    '',
    `Of the ${nice(j.sinceStart)} new: ${nice(j.logged)} logged a real entry (${pct(j.logged, j.sinceStart)}) · ${nice(j.paying)} paying · all paying shops: ${nice(j.payingTotal)}`,
    ...(j.sources.length ? ['', '*Where they came from*', ...j.sources.slice(0, 8).map((s) => `• ${s.source}: ${s.signups} signed up · ${s.logged} logged · ${s.paid} paying`)] : []),
    ...(x.funnel ? ['', `*Outreach:* Sent ${nice(x.funnel.sent)} · Replied ${nice(x.funnel.replied)} · Signed up ${nice(x.funnel.converted)}${x.spendUsd !== undefined ? ` · Apify spend this month $${x.spendUsd.toFixed(2)}${x.funnel.converted > 0 ? ` ($${(x.spendUsd / x.funnel.converted).toFixed(2)} per outreach signup)` : ''}` : ''}`] : []),
    '', ...posts(j, cfg, top),
  ].join('\n');
}

/** Two drafts that use only the counted numbers. Anything only the founder knows is a [bracket]. */
function posts(j: Journey, cfg: JourneyConfig, top: SourceLine | undefined): string[] {
  if (!j.started) return ['_The first draft post appears on day 1._'];
  const ads = cfg.noAds ? ' without ads' : '';
  const daily = [`Day ${j.day} of ${cfg.days}: building Unbarmore to ${nice(cfg.goal)} Nigerian business owners${ads}.`, `${nice(j.total)} shops now (+${nice(j.last24h)} in the last 24 hours). ${nice(j.logged)} of the ${nice(j.sinceStart)} new ones have already logged a real sale or expense.`, ...(top ? [`Best channel so far: ${top.source} (${top.signups}).`] : []), 'One honest lesson today: [write one line]'];
  const gain = j.thisWeek;
  const weekly = [`Week ${j.week} recap${ads ? ` (${ads.trim()})` : ''}: ${nice(j.total)} shops, +${nice(gain)} this week (+${nice(j.prevWeek)} the week before).`, `${pct(j.logged, j.sinceStart)} of new shops logged a real entry; ${nice(j.paying)} are paying.`, ...(top ? [`What brought the most: ${top.source} (${top.signups} signups).`] : []), 'What worked: [..]', 'What failed: [..]', 'Next week: [..]'];
  return ['*Draft: daily post (edit, then post)*', ...daily, '', '*Draft: weekly recap*', ...weekly, '', '_Every number above was counted from the database. Fill the [brackets] yourself. Only say "no ads" if no ad money was spent._'];
}

const FAKE = /^2349000000/;      // fake test numbers used in tests and demos are never counted

/** Reads every real shop and whether it has logged a confirmed entry. */
export async function readShops(): Promise<ShopRow[]> {
  const { data } = await db.from('businesses').select('id, created_at, signup_source, subscription_tier, referred_by_business_id, owner_phone').limit(20000);
  const shops = ((data ?? []) as { id: string; created_at: string; signup_source: string | null; subscription_tier: string; referred_by_business_id: string | null; owner_phone: string }[]).filter((b) => !FAKE.test(String(b.owner_phone)));
  const logged = new Set<string>();
  for (let i = 0; i < shops.length; i += 500) {
    const ids = shops.slice(i, i + 500).map((s) => s.id);
    const { data: tx } = await db.from('transactions').select('business_id').in('business_id', ids).eq('status', 'confirmed').limit(50000);
    for (const t of (tx ?? []) as { business_id: string }[]) logged.add(t.business_id);
  }
  return shops.map((b) => ({ created_at: b.created_at, source: b.signup_source ?? null, referred: !!b.referred_by_business_id, paid: isPaidTierId(b.subscription_tier), logged: logged.has(b.id) }));
}

/** The reply to JOURNEY. From the Acenook number it is that campaign's own run (leads, replies, orders, spend); from Unbarmore's it is the road to 1,000. */
export async function journeyReply(repo: OutreachRepo, cfg: OutreachConfig, now: Date, env: Env = process.env): Promise<string> {
  const jc = journeyConfig(env);
  const funnel = await repo.funnel().catch(() => undefined);
  const spendUsd = await repo.monthSpendUsd(monthStartWat(now)).catch(() => undefined);
  if (cfg.campaign === 'acenook') {
    if (!funnel) return 'I could not read the Acenook numbers right now.';
    const f = funnel;
    return [`📈 *Acenook journey* · ${watDateKey(now)}`, '', `Leads ${nice(f.total)} · Sent ${nice(f.sent)} · Replied ${nice(f.replied)} (${pct(f.replied, f.sent)} of sent) · *Ordered ${nice(f.converted)}* (${pct(f.converted, f.sent)} of sent)`, `Opted out ${nice(f.optedOut)} · Auto-reply bots ${nice(f.autoBots ?? 0)} · No WhatsApp ${nice(f.noWhatsapp)}`, ...(spendUsd !== undefined ? [`Apify spend this month: $${spendUsd.toFixed(2)}${f.converted > 0 ? ` ($${(spendUsd / f.converted).toFixed(2)} per order)` : ''}`] : []), '', '_Send OUTREACH STATS for the split by search._'].join('\n');
  }
  const shops = await readShops().catch(() => null);
  if (!shops) return 'I could not read the shop numbers right now. Try again in a minute.';
  return journeyText(summariseJourney(shops, jc, now), jc, { funnel, spendUsd });
}
