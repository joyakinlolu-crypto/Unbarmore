import { env } from '../config/env.js';
import { db } from '../db/supabase.js';
import { ngn } from '../lib/money.js';
import { reply, type Reply } from '../services/whatsapp.js';
import { buildReport, LIMITS, weekKey, type BizRow, type Data, type Report, type Stats } from '../lib/weekly.js';

/**
 * ADMIN: WEEKLY [weeks]. Growth report by signup week and source. READ-ONLY: every query here is a select; there is no insert, update, delete or rpc.
 * The reader is injected so the same code runs against the Supabase client in production and against a real PostgreSQL in tests.
 */
export interface Query { table: string; cols: string; ids?: { col: string; values: string[] }; since?: { col: string; iso: string }; eq?: [string, string] }
export type Reader = (q: Query) => Promise<Record<string, unknown>[]>;

const CHUNK = 80, PAGE = 1000, MAX_PAGES = 60;

/** Production reader: Supabase, paged, ids in chunks so the request stays short. Selects only. */
export const supabaseReader: Reader = async (q) => {
  const groups = q.ids ? Array.from({ length: Math.ceil(q.ids.values.length / CHUNK) }, (_, i) => q.ids!.values.slice(i * CHUNK, (i + 1) * CHUNK)) : [null];
  const out: Record<string, unknown>[] = [];
  for (const g of groups) {
    for (let page = 0; page < MAX_PAGES; page++) {
      let req = db.from(q.table).select(q.cols);
      if (g) req = req.in(q.ids!.col, g);
      if (q.since) req = req.gte(q.since.col, q.since.iso);
      if (q.eq) req = req.eq(q.eq[0], q.eq[1]);
      const { data, error } = await req.order(q.ids?.col ?? 'created_at').range(page * PAGE, page * PAGE + PAGE - 1);
      if (error) throw new Error(`${q.table}: ${error.message}`);
      const rows = (data ?? []) as unknown as Record<string, unknown>[];
      out.push(...rows);
      if (rows.length < PAGE) break;
    }
  }
  return out;
};

const BIZ = 'id, owner_phone, name, created_at, trial_ends_at, subscription_tier, subscription_expires_at, signup_source, referred_by_business_id';
const PROFILE = ', about_business, heard_from, business_kind';

export async function fetchData(read: Reader, now: number, weeks: number): Promise<{ data: Data; first: string }> {
  const n = Math.min(26, Math.max(1, Math.round(weeks)));
  const first = new Date(Date.parse(weekKey(new Date(now).toISOString()) + 'T00:00:00Z') - (n - 1) * 7 * 86_400_000).toISOString().slice(0, 10);
  const sinceIso = new Date(Date.parse(first + 'T00:00:00Z') - 3_600_000).toISOString();   // Monday 00:00 Nigerian time
  const since = { col: 'created_at', iso: sinceIso };
  let businesses: BizRow[];
  try { businesses = (await read({ table: 'businesses', cols: BIZ + PROFILE, since })) as unknown as BizRow[]; }
  catch { businesses = (await read({ table: 'businesses', cols: BIZ, since })) as unknown as BizRow[]; }   // the profile columns arrive with migrations 030/031
  const ids = { col: 'business_id', values: businesses.map((b) => b.id) };
  const [tx, videos, customers, posters, payments, limitHits] = await Promise.all([
    read({ table: 'transactions', cols: 'business_id, status, tx_type, created_at, confirmed_at', ids }),
    read({ table: 'video_jobs', cols: 'business_id, status, created_at', ids }),
    read({ table: 'customers', cols: 'business_id, created_at, debt_since, outstanding_debt_ngn', ids }),
    read({ table: 'ai_usage', cols: 'business_id, day, calls', ids, eq: ['kind', 'ai_poster'] }),
    read({ table: 'billing_events', cols: 'business_id, amount_ngn, created_at, processed_at, status', since, eq: ['event_type', 'charge.success'] }),
    read({ table: 'limit_hits', cols: 'business_id, metric, created_at', ids }).catch(() => []),   // migration 037 not applied yet: no limit data, nothing else changes
  ]);
  const have = new Set(businesses.map((b) => b.id));
  const missing = [...new Set((payments as { business_id: string | null }[]).map((p) => p.business_id).filter((x): x is string => !!x && !have.has(x)))];
  const extraBusinesses = missing.length ? ((await read({ table: 'businesses', cols: 'id, owner_phone', ids: { col: 'id', values: missing } })) as unknown as BizRow[]) : [];
  return { first, data: { businesses, tx, videos, customers, posters, payments, extraBusinesses, limitHits } as unknown as Data };
}

const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '–');
const label = (iso: string) => new Date(Date.parse(iso + 'T00:00:00Z')).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

function block(title: string, s: Stats): string[] {
  if (!s.signups) return [`*${title}*: no signups`];
  return [
    `*${title}*: ${s.signups} signed up`,
    `  Registered (proxy): ${s.named} named (${pct(s.named, s.signups)}) · ${s.answered} answered a profile question`,
    `  Activated in 7 days: *${s.activated}* (${pct(s.activated, s.signups)})${s.open ? ` · ${s.open} still inside their 7 days` : ''}`,
    `    2+ entries ${s.entry2} · any entry ${s.anyEntry} · sale ${s.sale} · expense ${s.expense} · debt ${s.debt} · video ${s.videoDone} · AI flyer ${s.poster}`,
    `  Told us, never confirmed: ${s.waiting} waiting for Confirm · ${s.undoneOnly} only undone${s.videoTriedNotDone ? ` · ${s.videoTriedNotDone} video tried, none finished` : ''}`,
    ...(s.limitHit3 > 0 ? [`  Hit a plan limit in days 1-3: ${s.limitHit3} (${s.limitHit3Paid} have paid)`] : []),
    `  Trial: ${s.trialStarts} started · ${s.trialEnded} ended · ${s.paidEver} paid (${pct(s.convertedOfEnded, s.trialEnded)} of ended)`,
  ];
}

export function formatReport(r: Report, maxSources = 8): string[] {
  const lines: string[] = [`📈 *Weekly growth* · weeks start Monday (Nigerian time) · ${r.total.signups} signups${r.excluded ? ` (${r.excluded} test/admin numbers left out)` : ''}`, ''];
  lines.push('*Signups by week and source*', `_${r.weeks.map(label).join(' | ')}_`);
  const shown = r.sources.slice(0, maxSources), rest = r.sources.slice(maxSources);
  for (const s of shown) lines.push(`${s}: ${r.weeks.map((w) => r.matrix[s]![w]).join(' | ')}  = ${r.bySource[s]!.signups}`);
  if (rest.length) lines.push(`other (${rest.length} source${rest.length === 1 ? '' : 's'}): ${r.weeks.map((w) => rest.reduce((a, s) => a + r.matrix[s]![w]!, 0)).join(' | ')}  = ${rest.reduce((a, s) => a + r.bySource[s]!.signups, 0)}`);
  lines.push('');
  const WEEK_SLOT = lines.length;   // week blocks are inserted here, newest first, while the message still fits in one WhatsApp text
  lines.push('*By source (whole window)*');
  for (const s of shown) { const x = r.bySource[s]!; lines.push(`${s}: ${x.signups} signed up · ${x.named} named · ${x.activated} activated (${pct(x.activated, x.signups)}) · ${x.paidEver} paid`); }
  const t = r.total;
  lines.push('', '*Money and plans*',
    `Paying now: ${t.payingNow} (Starter ${t.starter} · Growth ${t.growth})${t.inGrace ? ` · ${t.inGrace} past expiry, in the 3-day grace` : ''}`,
    `Lapsed (paid before, now free): ${t.lapsed}${t.granted ? ` · ${t.granted} on a granted plan, not counted as paying` : ''}`,
    `Paid so far: ${t.paidEver} of ${t.trialStarts} signups (some paid before their trial ended)`,
    `*Trial conversion: ${t.convertedOfEnded} of ${t.trialEnded} whose trial has ended (${pct(t.convertedOfEnded, t.trialEnded)})* · ${t.trialStarts - t.trialEnded} trials still running`,
    `Subscription revenue collected, by week paid: ${r.weeks.map((w) => `${label(w)} ${ngn(r.collected[w]!.subscription)}`).join(' · ')} = *${ngn(r.collectedTotal)}*`,
    ...(r.otherTotal ? [`Boost and extra-video payments (not subscriptions): ${ngn(r.otherTotal)}`] : []),
    ...(Object.keys(t.limitByMetric).length ? [`Limits reached in days 1-3, by limit: ${Object.entries(t.limitByMetric).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k.replace(/_used_this_month|_this_month/g, '')} ${n}`).join(' · ')}`] : []),
    '', '*Cannot be measured reliably*', ...LIMITS.map((l) => `• ${l}`),
    '', '_Send *WEEKLY 8* for more weeks. Activation = 2+ confirmed entries, or a finished video, or an AI flyer, within 7 days of signup._');
  const LIMIT = 3900;   // WhatsApp refuses a text over 4,096 characters
  const room = LIMIT - lines.join('\n').length;
  const blocks: string[][] = []; let used = 0, left = 0;
  for (const w of [...r.weeks].reverse()) {
    const b = [...block(`Week of ${label(w)}`, r.byWeek[w]!), ''];
    const len = b.join('\n').length + 1;
    if (used + len <= room - 60) { blocks.push(b); used += len; } else left++;
  }
  lines.splice(WEEK_SLOT, 0, ...blocks.flat(), ...(left ? [`_${left} older week${left === 1 ? '' : 's'} left out to fit one message. Send *WEEKLY ${Math.max(1, r.weeks.length - left)}*._`, ''] : []));
  return lines;
}

export async function weeklyReply(phone: string, weeks = 4, read: Reader = supabaseReader, now = Date.now()): Promise<Reply> {
  try {
    const { data } = await fetchData(read, now, weeks);
    return reply(phone).text(...formatReport(buildReport(data, now, { weeks, adminPhone: env.ADMIN_PHONE ?? null })));
  } catch (e) {
    return reply(phone).text(`The weekly report could not be read right now (${String((e as Error).message).slice(0, 120)}). Nothing was changed. Try again in a minute.`);
  }
}
