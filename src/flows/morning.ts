import { PLANS } from '../config/plans.js';
import { isPlaceholderName } from '../lib/placeholderName.js';
import { isServiceShop } from '../lib/shopKind.js';
import { praiseLines, type PraiseFacts } from '../lib/morningPraise.js';
import { claimOutbound, db, debtors, ledgerSummary, topProducts, type Business } from '../db/supabase.js';
import { firstDaysDue, firstDaysLines, type FirstDaysFacts } from '../lib/upgradeMoments.js';
import { ngn, watDateKey } from '../lib/money.js';
import { profitSegment, profitView, receivedPhrase } from '../lib/profit.js';
import { clientStats, lapsed } from './clients.js';
import { periodRange } from './insights.js';
import { firstName, reminderText } from '../lib/debtReminders.js';
import { waLink } from '../lib/waLink.js';
import { openInstalmentsDue, quotesDue, type QuoteDue } from './quotesDue.js';
import { dueInquiries, inquiryWeek, type InquiryDue, type InquiryWeek } from './inquiry.js';
import { addDaysYmd, agoText, describeInquiry, labelOf } from '../lib/inquiry.js';
import type { InstalmentDue } from '../lib/quote.js';
import { runOutFocus, runOutLine, runOutRisk, WINDOW_DAYS, type RunOut } from '../lib/runOut.js';
import { aftercareDue, aftercareText, followUpLink, QUIET_FROM_DAYS, QUIET_TO_DAYS, recentlyFollowed, winbackText } from './followUps.js';

/**
 * The 7 AM note: who to follow up with TODAY. Built from the owner's own records, so it works for a shop (stock, customers who
 * owe, customers gone quiet) and for a service business (clients who owe, clients to win back) alike.
 */
export interface DueDebt { id?: string; /** the tap-to-send link for this person (set by gatherMorning; undefined = the old single link below) */ link?: string | null; name: string; phone?: string | null; amount: number; /** >0 days late, 0 today, <0 due in N days, null = no due date, owed for `age` days */ late: number | null; age: number }
export interface MorningFacts {
  businessName: string;
  yesterday: { count: number; line: string } | null;
  debts: DueDebt[];
  quiet: { name: string; days: number; spent: number; link?: string | null }[];
  /** Bought 3 to 5 days ago: thank them and check they are happy (owner-sent, at most 2 a morning). */
  aftercare?: { name: string; item: string; days: number; link: string | null }[];
  lowStock: { name: string; left: number }[];
  /** Open invoices that expire tomorrow/today or expired yesterday (Starter+ only: free invoices have no expiry). */
  quotes?: QuoteDue[];
  /** Open invoices whose deposit / first instalment is due or late and was never marked paid. */
  instalments?: InstalmentDue[];
  /** Price inquiries due a follow-up today (at most 3). */
  inquiries?: InquiryDue[];
  /** Last week's inquiries and how they ended (shown on Mondays only). */
  inquiryWeek?: InquiryWeek | null;
  /** Items that will sell out within days at their real selling speed (see lib/runOut.ts). Preferred over the flat lowStock line. */
  runningOut?: RunOut[];
  /** Entries logged in the last 3 days that were never confirmed: they are NOT in any total until the owner taps Confirm. */
  unconfirmed?: number;
  /** Products whose stock or prices were set or changed yesterday. That is not a sale, but it is not "nothing" either. */
  productsUpdated?: number;
  /** Customers added yesterday (a customer list is not a sale either). */
  customersAdded?: number;
  /** What to celebrate and suggest when yesterday had sales (see lib/morningPraise.ts). */
  praise?: PraiseFacts | null;
  /** Days 3 to 6 of the trial, once: what the owner has done so far, in counted figures (see lib/upgradeMoments.ts). null = not due. */
  firstDays?: FirstDaysFacts | null;
  isMonday: boolean;
  /** Gentle invitation to the web app: 'open' = hasn't opened it yet, 'install' = opened it but no Home Screen alert yet, null = nothing today. */
  appNudge?: AppNudge;
}
export type AppNudge = 'open' | 'install' | null;
export interface Button { id: string; title: string }
const todayYmd = () => watDateKey();
export interface MorningMessage { lines: string[]; buttons: Button[]; hasWork: boolean }

export function appNudgeText(kind: Exclude<AppNudge, null>): string {
  return kind === 'open'
    ? '📲 *Also in your app:* your charts, who owes you and your profit, all in one place. Tap *Open my app* below. It\'s free.'
    : '📲 *Make it an app on your phone:* open it, tap *Add to Home Screen*, then *Turn on my evening alert*. Then you never have to remember to open WhatsApp.';
}

/** 'none' = never opened the web app, 'opened' = opened it, 'alerts' = installed and alerts on. */
export type AppUsage = 'none' | 'opened' | 'alerts';
export async function appUsage(businessId: string): Promise<AppUsage> {
  const [push, opened] = await Promise.all([
    db.from('push_subscriptions').select('id', { count: 'exact', head: true }).eq('business_id', businessId),
    db.from('web_magic_tokens').select('token_hash', { count: 'exact', head: true }).eq('business_id', businessId).not('used_at', 'is', null),
  ]);
  if ((push.count ?? 0) > 0) return 'alerts';
  return (opened.count ?? 0) > 0 ? 'opened' : 'none';
}

/**
 * Twice a week (mornings Tue/Fri, evenings Wed/Sat, Lagos time), for accounts under 45 days old that haven't finished setting up the app:
 * invite them to open the app, then to put it on the Home Screen. Never for someone who already has alerts on.
 */
export function appNudgeFor(createdAt: string, usage: AppUsage, slot: 'morning' | 'evening', now = Date.now()): AppNudge {
  if (usage === 'alerts') return null;
  if (now - new Date(createdAt).getTime() > 45 * 86_400_000) return null;
  const dow = new Date(now + 3600_000).getUTCDay();                       // Lagos weekday
  if (!(slot === 'morning' ? [2, 5] : [3, 6]).includes(dow)) return null;
  return usage === 'none' ? 'open' : 'install';
}

/** "You updated 3 products and added 1 customer": what she DID that is not a sale. Pure. */
export function doneLine(products: number, customers: number): string {
  const parts = [products > 0 ? `updated ${products === 1 ? '1 product' : `${products} products`}` : null, customers > 0 ? `added ${customers === 1 ? '1 customer' : `${customers} customers`}` : null].filter(Boolean);
  return `You ${parts.join(' and ')}`;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

function debtLine(d: DueDebt): string {
  if (d.late === null) return `• ${d.name} has owed you ${ngn(d.amount)} for ${plural(d.age, 'day')}`;
  if (d.late > 0) return `• ${d.name} owes you ${ngn(d.amount)}: ${plural(d.late, 'day')} late`;
  if (d.late === 0) return `• ${d.name} owes you ${ngn(d.amount)}: due today`;
  return `• ${d.name} owes you ${ngn(d.amount)}: due in ${plural(-d.late, 'day')}`;
}

const whoFor = (q: QuoteDue) => `${q.label}${q.customer ? ` (${q.customer}, ${ngn(q.total)})` : ` (${ngn(q.total)})`}`;
const quoteWhen = (left: number) => (left < 0 ? 'expired yesterday' : left === 0 ? 'expires today' : 'expires tomorrow');
function instalmentLine(i: InstalmentDue): string {
  const who = i.customer ? `${i.customer}'s ` : '';
  return `• ${who}${i.instalment} on ${i.label} (${ngn(i.amount)}) ${i.late === 0 ? 'is due today' : `was due ${plural(i.late, 'day')} ago`} and is not marked paid`;
}
function instalmentFocus(i: InstalmentDue): string {
  return `👉 *Did ${i.customer ?? 'the customer'} pay the ${i.instalment} on ${i.label}?* If yes, say *${i.label} PAID ${shortMoneyLine(i.amount)}* so I record it. If not, a kind reminder today.`;
}
const shortMoneyLine = (n: number) => (n >= 1000 && n % 1000 === 0 ? `${n / 1000}k` : String(n));
function quoteLine(q: QuoteDue): string { return `• Invoice ${whoFor(q)} ${quoteWhen(q.left)}`; }
function quoteFocus(q: QuoteDue): string {
  return q.left < 0
    ? `👉 *Invoice ${q.label} has expired.* Did they pay? Say *${q.label} PAID*, or give more time: *${q.label} EXTEND 3*.`
    : `👉 *Ask ${q.customer ?? 'the customer'} to pay ${q.label} ${q.left === 0 ? 'today' : 'before it expires tomorrow'}.* Or say *${q.label} EXTEND 3* to hold the price longer.`;
}

/** Pure: facts in, message out. Priority of the single "start with" line: overdue/today debts > upcoming > quiet customers > low stock > log yesterday. */
export function composeMorning(f: MorningFacts): MorningMessage {
  const inq = (f.inquiries ?? []).slice(0, 3), inst = (f.instalments ?? []).slice(0, 2), quotes = (f.quotes ?? []).slice(0, 2), debts = f.debts.slice(0, 3), quiet = f.quiet.slice(0, 1), ro = f.runningOut?.[0], low = ro ? [] : f.lowStock.slice(0, 1);
  const lines: string[] = [`☀️ *Good morning, ${f.businessName}!*`];
  const y: string[] = [];       // what happened yesterday (and what is waiting): it comes AFTER "Follow up today" when there is something to follow up
  const unconfirmed = Math.max(0, f.unconfirmed ?? 0), prods = Math.max(0, f.productsUpdated ?? 0), custs = Math.max(0, f.customersAdded ?? 0), touched = prods + custs;
  if (f.yesterday && f.yesterday.count > 0) { y.push(`Yesterday: ${f.yesterday.line}`); if (f.praise) y.push(...praiseLines(f.praise)); }
  else if (unconfirmed > 0) y.push('Nothing was *confirmed* yesterday.');
  else if (touched > 0) y.push(`${doneLine(prods, custs)} yesterday. That is not a sale, so no sales were recorded.`);
  else y.push('Nothing was recorded yesterday.');
  if (unconfirmed > 0) y.push(`⚠️ *${unconfirmed} ${unconfirmed === 1 ? 'entry' : 'entries'}* you logged ${unconfirmed === 1 ? 'is' : 'are'} waiting for your ✅ *Confirm*. Until you tap it, ${unconfirmed === 1 ? 'it is' : 'they are'} not counted in your sales or profit. Scroll up to that message and tap ✅ Confirm (or ✖ to cancel).`);

  if (f.firstDays) { const fd = firstDaysLines(f.firstDays); if (fd.length) y.push('', ...fd); }

  const perPerson = debts.some((d) => d.link !== undefined) || quiet.some((c) => c.link !== undefined) || (f.aftercare ?? []).length > 0;
  const sendLine = (link: string | null | undefined) => (link ? [`   👉 Send: ${link}`] : link === null ? ['   _(no number saved)_'] : []);
  const items = [
    ...debts.flatMap((d) => [debtLine(d), ...sendLine(d.link)]),
    ...inq.map((i) => `• ${labelOf(i)} asked about ${describeInquiry(i)}, ${agoText(i.created_at, todayYmd())}`),
    ...inst.map(instalmentLine),
    ...quotes.map(quoteLine),
    ...quiet.flatMap((c) => [`• ${c.name} hasn't bought in ${plural(c.days, 'day')} (spent ${ngn(c.spent)})`, ...sendLine(c.link)]),
    ...(f.aftercare ?? []).slice(0, 2).flatMap((a) => [`• Thank ${a.name} for the ${a.item} (bought ${plural(a.days, 'day')} ago) and check they are happy`, ...sendLine(a.link)]),
    ...(ro ? [`• ${runOutLine(ro)}`] : []),
    ...low.map((p) => `• ${p.name}: only ${p.left} left`),
  ];

  const urgent = debts.find((d) => d.late !== null && d.late >= 0);
  const upcoming = debts.find((d) => d.late !== null && d.late < 0);
  let focus: string;
  if (urgent) focus = `👉 *Start with ${urgent.name}: ${ngn(urgent.amount)}.* A kind message this morning is better than waiting.`;
  else if (debts[0] && debts[0].late === null) focus = `👉 *Start with ${debts[0].name}:* ${ngn(debts[0].amount)} is still waiting. A friendly nudge today.`;
  else if (upcoming) focus = `👉 Get ready: ${upcoming.name}'s ${ngn(upcoming.amount)} is due soon. Remind them early.`;
  else if (inq[0]) focus = `👉 *${inq[0].customer_name ? `Message ${inq[0].customer_name} today.* They` : 'Start with this one.* Someone'} asked about the ${inq[0].item} ${agoText(inq[0].created_at, todayYmd())}. A short follow-up wins sales people forget about.`;
  else if (inst[0]) focus = instalmentFocus(inst[0]);
  else if (quotes[0]) focus = quoteFocus(quotes[0]);
  else if (quiet[0]) focus = `👉 *Message ${quiet[0].name} today.* A past customer is the cheapest sale you can make.`;
  else if (f.aftercare?.[0]) focus = `👉 *Thank ${f.aftercare[0].name} today.* A customer who feels cared for comes back, and tells a friend.`;
  else if (ro) focus = runOutFocus(ro);
  else if (low[0]) focus = `👉 Restock *${low[0].name}* before you miss a sale.`;
  else if (unconfirmed > 0) focus = '👉 First, tap ✅ *Confirm* on the entries waiting above, so your numbers are right.';
  else if ((!f.yesterday || f.yesterday.count === 0) && touched > 0) focus = '👉 Now tell me what you *sold*, like _Sold 2 lace 40k_ or _Did braids for Ada 15k_, and I will show what you received and what is still owed.';
  else if (!f.yesterday || f.yesterday.count === 0) focus = '👉 Send me yesterday\'s sales and spending in one voice note and I\'ll show you what you received and what is still owed.';
  else focus = '👉 Have a great day! Send a voice note when the first sale or expense happens.';
  const closing: string[] = [focus];     // the "start with" line and the tap-to-send link go right under the follow-up list
  const target = urgent ?? (debts[0] && debts[0].late === null ? debts[0] : undefined);
  const link = target ? waLink(target.phone, reminderText({ customer: target.name, amountNgn: target.amount, business: f.businessName, days: target.age })) : null;
  if (target && link && !perPerson) closing.push(`👉 Tap to send ${firstName(target.name)}'s reminder: ${link}`);
  if (perPerson && items.length) closing.push('_Each link opens your WhatsApp with the message typed. Check it, then send. Someone answers? Forward me their reply._');
  else if (!target && inq[0]) closing.push(inq[0].link ? `👉 Tap to send ${firstName(labelOf(inq[0]))}'s message: ${inq[0].link}` : `💬 _${inq[0].customer_name ? `You have no number for ${firstName(inq[0].customer_name)}` : 'No name or number for this one'}. Open that chat and send:_ "${inq[0].text}"`);
  // Follow up today comes first, because it is the part that earns money and WhatsApp hides everything after the first screen behind "Read more".
  if (items.length) lines.push('', '*Follow up today:*', ...items, '', ...closing, '', ...y);
  else lines.push(...y, '', ...closing);
  if (f.isMonday && f.inquiryWeek && f.inquiryWeek.opened > 0) {
    const w = f.inquiryWeek;
    lines.push('', `🙋 *Asked your price last week:* ${w.opened}. ${w.won} bought${w.wonNgn ? ` (${ngn(w.wonNgn)})` : ''}${w.lost ? `, ${w.lost} got no answer${w.lostQuotedNgn ? ` (about ${ngn(w.lostQuotedNgn)})` : ''}` : ''}.`);
  }
  if (f.appNudge) lines.push('', appNudgeText(f.appNudge));
  if (f.isMonday) lines.push('', '_Reply REMINDERS OFF to pause these morning and evening notes._');

  // A tap is an inbound message: it keeps the free 24-hour WhatsApp window open for tomorrow's note too.
  const buttons: Button[] = [];
  if (debts.length) buttons.push({ id: 'BTN_CHASE_DEBT', title: '💬 Ask for my money' });
  if (quiet.length) buttons.push({ id: 'WINBACK', title: '👋 Bring them back' });
  if (f.appNudge) buttons.push({ id: 'DASHLINK', title: '📲 Open my app' });
  buttons.push({ id: 'LOGHOW', title: '📝 Log a sale' });
  return { lines, buttons: buttons.slice(0, 3), hasWork: items.length > 0 };
}

const DAY = 86_400_000;
const dayNum = (ymd: string) => Math.floor(Date.parse(`${ymd}T00:00:00Z`) / DAY);

/** Debts that need attention: overdue, due today, or due within `horizonDays`; plus the oldest undated debt if nothing else. Most urgent first. */
export async function dueDebts(businessId: string, horizonDays = 2, today = watDateKey()): Promise<DueDebt[]> {
  const { data } = await db.from('customers').select('id, name, phone_number, outstanding_debt_ngn, debt_due_date, debt_since').eq('business_id', businessId).gt('outstanding_debt_ngn', 0).limit(500);
  const t = dayNum(today);
  const rows = (data ?? []).filter((c) => !isPlaceholderName(c.name as string)).map((c) => ({
    id: (c.id as string | undefined) ?? undefined, name: c.name as string, phone: (c.phone_number as string | null) ?? null, amount: Number(c.outstanding_debt_ngn),
    late: c.debt_due_date ? t - dayNum(String(c.debt_due_date).slice(0, 10)) : null,
    age: c.debt_since ? Math.max(0, Math.floor((Date.now() - new Date(c.debt_since as string).getTime()) / DAY)) : 0,
  }));
  const dated = rows.filter((d) => d.late !== null && d.late >= -horizonDays).sort((a, b) => (b.late! - a.late!) || b.amount - a.amount);
  const oldest = rows.filter((d) => d.late === null && d.age >= 14).sort((a, b) => b.amount - a.amount)[0];
  return oldest && dated.length < 3 ? [...dated, oldest] : dated;
}

/** Items that will sell out within a few days at the speed they really sell (last 14 days of confirmed sales). */
export async function runningOutFor(businessId: string): Promise<RunOut[]> {
  const since = new Date(Date.now() - WINDOW_DAYS * DAY).toISOString();
  const { data: sales } = await db.from('transactions').select('product_id, quantity')
    .eq('business_id', businessId).eq('tx_type', 'sale').eq('status', 'confirmed').not('product_id', 'is', null).gte('transaction_date', since).limit(5000);
  const sold = new Map<string, number>();
  for (const t of sales ?? []) sold.set(t.product_id as string, (sold.get(t.product_id as string) ?? 0) + Number(t.quantity));
  if (!sold.size) return [];
  const { data: prods } = await db.from('products').select('id, name, stock_qty').eq('business_id', businessId).in('id', [...sold.keys()]).gt('cost_price_ngn', 0);
  return runOutRisk((prods ?? []).map((p) => ({ id: p.id as string, name: p.name as string, stock: Number(p.stock_qty) })), sold).slice(0, 3);
}

/** Entries logged in the last 3 days that are still waiting for the owner's Confirm tap. */
async function unconfirmedCount(businessId: string): Promise<number> {
  const since = new Date(Date.now() - 3 * 86_400_000).toISOString();
  const { count } = await db.from('transactions').select('id', { count: 'exact', head: true }).eq('business_id', businessId).eq('status', 'pending_confirm').gte('created_at', since);
  return count ?? 0;
}
/** Products whose stock or prices were set or changed in the period. */
/** Customers added in the period. */
export async function customersAddedBetween(businessId: string, from: Date, to: Date): Promise<number> {
  const { count } = await db.from('customers').select('id', { count: 'exact', head: true }).eq('business_id', businessId).gte('created_at', from.toISOString()).lt('created_at', to.toISOString());
  return count ?? 0;
}
export async function productsUpdatedBetween(businessId: string, from: Date, to: Date): Promise<number> {
  const { count } = await db.from('products').select('id', { count: 'exact', head: true }).eq('business_id', businessId).gte('updated_at', from.toISOString()).lt('updated_at', to.toISOString());
  return count ?? 0;
}

/** The numbers behind the thumbs-up: her usual day (the 7 days before yesterday), yesterday's best seller, and on Mondays last week vs the week before. */
async function gatherPraise(biz: Business, from: Date, to: Date, revenue: number): Promise<PraiseFacts> {
  const week = new Date(from.getTime() - 7 * DAY);
  const isMonday = new Date(Date.now() + 3600_000).getUTCDay() === 1;
  const [before, top, lw] = await Promise.all([
    ledgerSummary(biz.id, week, from).catch(() => null),
    revenue > 0 ? topProducts(biz.id, from, to, 1).catch(() => []) : Promise.resolve([]),
    isMonday ? (async () => { const r = periodRange('last_week'); const [cur, prev] = await Promise.all([ledgerSummary(biz.id, r.from, r.to), ledgerSummary(biz.id, new Date(r.from.getTime() - 7 * DAY), r.from)]); return { revenue: profitView(cur).revenue, prev: profitView(prev).revenue }; })().catch(() => null) : Promise.resolve(null),
  ]);
  const prior = before ? profitView(before).inHand : 0;
  return { revenue, avgDaily: prior > 0 ? prior / 7 : null, top: top[0] ?? null, service: isServiceShop(biz), week: lw };
}

/** The "Yesterday:" line of the 7 AM note: money received first, and profit only when costs allow it. */
export const yesterdayLine = (s: Parameters<typeof profitView>[0]): string => { const v = profitView(s); return `${receivedPhrase(v)} · ${profitSegment(v)}`; };

/** Trial days 3 to 6, once per shop: only counted figures. Claimed here so the line is shown one morning only. null when not due or there is nothing to show yet. */
async function gatherFirstDays(biz: Business): Promise<FirstDaysFacts | null> {
  if (!firstDaysDue(biz.subscription_tier, biz.created_at, Date.now())) return null;
  const [sum, owing, inq] = await Promise.all([
    ledgerSummary(biz.id, new Date(biz.created_at), new Date()),
    debtors(biz.id, 50).catch(() => []),
    db.from('inquiries').select('id', { count: 'exact', head: true }).eq('business_id', biz.id).eq('status', 'open').then((r) => (r.error ? 0 : (r.count ?? 0)), () => 0),
  ]);
  const facts: FirstDaysFacts = {
    entries: Number(sum.tx_count ?? 0), sales: Number(sum.revenue_ngn ?? 0),
    owed: owing.reduce((a, d) => a + d.outstanding_debt_ngn, 0), owedCount: owing.filter((d) => d.outstanding_debt_ngn > 0).length,
    debtPayments: Number(sum.debt_collected_ngn ?? 0), openInquiries: inq,
    trialEnds: biz.trial_ends_at ? new Date(Date.parse(biz.trial_ends_at) + 3_600_000).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }) : null,
  };
  if (facts.entries < 1) return null;                                                   // no result yet: no prompt
  if (!(await claimOutbound(biz.id, 'trial_first_days', 'once'))) return null;           // shown on one morning only
  return facts;
}

export async function gatherMorning(biz: Business): Promise<MorningFacts> {
  const { from, to } = periodRange('yesterday');
  const [s, debts, clients, prods] = await Promise.all([
    ledgerSummary(biz.id, from, to),
    dueDebts(biz.id),
    clientStats(biz.id).catch(() => []),
    isServiceShop(biz) ? Promise.resolve({ data: [] as { name: string; stock_qty: number }[] }) : db.from('products').select('name, stock_qty').eq('business_id', biz.id).gt('cost_price_ngn', 0).lte('stock_qty', 2).order('stock_qty', { ascending: true }).limit(2),
  ]);
  const v = profitView(s);
  // Owner-sent follow-ups: anyone the owner messaged from a link recently is left out for a few days (a debt due TODAY still shows), quiet = 30 to 60 days.
  const done = await recentlyFollowed(biz.id).catch(() => ({ debt: new Set<string>(), winback: new Set<string>(), aftercare: new Set<string>(), referral: new Set<string>() }));
  const showDebts = debts.filter((d) => !d.id || !done.debt.has(d.id) || d.late === 0).slice(0, 3);
  const quietPick = lapsed(clients).filter((c) => { const d = Math.floor((Date.now() - new Date(c.lastBuy!).getTime()) / DAY); return d >= QUIET_FROM_DAYS && d <= QUIET_TO_DAYS && !done.winback.has(c.id); }).slice(0, 2);
  const debtsWithLinks = await Promise.all(showDebts.map(async (d) => ({ ...d, link: await followUpLink(biz.id, d.id ?? null, 'debt', d.phone ?? null, reminderText({ customer: d.name, amountNgn: d.amount, business: biz.name, days: d.age })).catch(() => null) })));
  const careDue = (await aftercareDue(biz.id, new Set([...done.aftercare, ...debts.map((d) => d.id ?? '')])).catch(() => [])).slice(0, 2);
  const aftercare = await Promise.all(careDue.map(async (a) => ({ name: a.name, item: a.item, days: a.days, link: await followUpLink(biz.id, a.id, 'aftercare', a.phone, aftercareText(a.name, a.item, biz.name)).catch(() => null) })));
  const quietWithLinks = await Promise.all(quietPick.map(async (c) => ({ name: c.name, days: Math.floor((Date.now() - new Date(c.lastBuy!).getTime()) / DAY), spent: c.spent, link: await followUpLink(biz.id, c.id, 'winback', c.phone, winbackText(c.name, biz.name)).catch(() => null) })));
  return {
    businessName: biz.name,
    yesterday: { count: s.tx_count, line: yesterdayLine(s) },
    debts: debtsWithLinks,
    quiet: quietWithLinks,
    aftercare,
    lowStock: (prods.data ?? []).map((p) => ({ name: p.name as string, left: Math.max(0, Number(p.stock_qty)) })),
    runningOut: isServiceShop(biz) ? [] : await runningOutFor(biz.id).catch(() => []),
    quotes: PLANS[biz.subscription_tier].quoteExpiry ? await quotesDue(biz.id).catch(() => []) : [],
    instalments: await openInstalmentsDue(biz.id).catch(() => []),
    inquiries: await dueInquiries(biz).catch(() => []),
    inquiryWeek: new Date(Date.now() + 3600_000).getUTCDay() === 1 ? await inquiryWeek(biz.id, addDaysYmd(watDateKey(), -7), watDateKey()).catch(() => null) : null,
    praise: v.inHand > 0 ? await gatherPraise(biz, from, to, v.inHand).catch(() => null) : null,
    unconfirmed: await unconfirmedCount(biz.id).catch(() => 0),
    productsUpdated: await productsUpdatedBetween(biz.id, from, to).catch(() => 0),
    customersAdded: await customersAddedBetween(biz.id, from, to).catch(() => 0),
    firstDays: await gatherFirstDays(biz).catch(() => null),
    isMonday: new Date(Date.now() + 3600_000).getUTCDay() === 1,
    appNudge: appNudgeFor(biz.created_at, await appUsage(biz.id).catch(() => 'alerts' as const), 'morning'),
  };
}

/** One line for the 9 PM note: what is due tomorrow. */
export async function tomorrowLine(businessId: string): Promise<string | null> {
  const due = (await dueDebts(businessId, 1)).filter((d) => d.late !== null && d.late >= -1 && d.late <= 0);
  if (!due.length) return null;
  const tomorrow = due.filter((d) => d.late === -1), today = due.filter((d) => d.late === 0);
  const bits = [...today.map((d) => `${d.name} ${ngn(d.amount)} (due today)`), ...tomorrow.map((d) => `${d.name} ${ngn(d.amount)}`)];
  return `📅 *Follow up ${tomorrow.length && !today.length ? 'tomorrow' : 'soon'}:* ${bits.slice(0, 3).join(' · ')}`;
}
