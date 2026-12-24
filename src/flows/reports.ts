import { can, ownerOnlyReply } from '../lib/permissions.js';
import { recordLimitHit } from '../lib/limitHits.js';
import { isServiceShop } from '../lib/shopKind.js';
import { PLANS } from '../config/plans.js';
import { completenessFor } from './completeness.js';
import {
  consumeQuota, refundQuota, refundUnlessLedgered, deadStock, debtors, expensesByCategory, ledgerSummary, signedUrl, topProducts, uploadFile, db,
  type Actor, type Business,
} from '../db/supabase.js';
import { ngn, ngnShort, watWeekKey } from '../lib/money.js';
import { promiseLabel, reminderText, type ReminderLang } from '../lib/debtReminders.js';
import { waLink } from '../lib/waLink.js';
import { weeklyStatementPdf } from '../services/pdfGenerator.js';
import { MAX_STATEMENT_LINES, statementDate, type StatementTx } from '../lib/statementRows.js';
import { reply, type Reply } from '../services/whatsapp.js';
import { loadLogo } from './branding.js';
import { incompleteNote, MISSING_COSTS_SENTENCE, MONEY_IN_OUT_LABEL, NOT_A_BALANCE, profitPhrase, profitStatus, profitView, profitWord, receivedPhrase } from '../lib/profit.js';
import { MARGIN_ESTIMATE_LABEL, moneyBack, moneyBackLine, type MoneyBack } from './moneyBack.js';
import { daysSince, periodRange } from './insights.js';
import { startClearanceVideo } from './video.js';

export interface WeeklyReport {
  revenue: number; expenses: number; restock: number; netProfit: number; cashIn: number; debtCollected: number;
  /** Cost of the goods sold, sales with no known cost price, and whether netProfit is true profit (migration 005) or only cash left. */
  cogs: number; unpriced: number; trueProfit: boolean;
  anomalies: { category: string; amount: number; changePct: number }[];
  expenseByCategory: { category: string; amount: number; changePct: number | null }[];
  debtors: { name: string; amount: number; days: number }[];
  deadStock: { id: string; name: string; qty: number; days: number }[];
  topProducts: { name: string; qty: number; revenue: number }[];
  valueRecovered: number;
  /** All-time debt payments recorded, and (separately) estimated margin protected; undefined only in hand-built test fixtures. */
  moneyBack?: MoneyBack;
  periodLabel: string;
  /** "This is based on 5 of 6 days with records…": see lib/completeness.ts. */
  completeness?: string | null;
}

/** "Week" for a Sunday 6 PM report = Monday 00:00 → now (WAT). */
/** Which stretch a statement covers. The Sunday report is always the week; the monthly statement is asked for by hand (STATEMENT MONTH / STATEMENT LAST MONTH). */
export type StatementSpan = 'week' | 'this_month' | 'last_month';

/** The stretch, the one before it (for "this cost went up"), and its name. A month before last is worked out here because periodRange stops at last month. */
export function spanRanges(span: StatementSpan, now = new Date()): { cur: { from: Date; to: Date }; prev: { from: Date; to: Date }; word: string } {
  if (span === 'week') return { cur: periodRange('this_week', now), prev: periodRange('last_week', now), word: 'week' };
  if (span === 'this_month') return { cur: periodRange('this_month', now), prev: periodRange('last_month', now), word: 'month' };
  const cur = periodRange('last_month', now);
  const watStart = new Date(cur.from.getTime() + 3600_000);
  const before = new Date(Date.UTC(watStart.getUTCFullYear(), watStart.getUTCMonth() - 1, 1) - 3600_000);
  return { cur, prev: { from: before, to: cur.from }, word: 'month' };
}

export async function buildWeeklyReport(b: Business, span: StatementSpan = 'week'): Promise<WeeklyReport> {
  const { cur, prev } = spanRanges(span);
  const [s, catNow, catPrev, debt, dead, top, mb] = await Promise.all([
    ledgerSummary(b.id, cur.from, cur.to),
    expensesByCategory(b.id, cur.from, cur.to),
    expensesByCategory(b.id, prev.from, prev.to),
    debtors(b.id, 10),
    isServiceShop(b) ? Promise.resolve([] as Awaited<ReturnType<typeof deadStock>>) : deadStock(b.id, 21),
    topProducts(b.id, cur.from, cur.to, 5),
    moneyBack(b).catch(() => undefined),
  ]);
  const prevMap = new Map(catPrev.map((c) => [c.category, c.amount]));
  const expenseByCategory = catNow.map((c) => {
    const p = prevMap.get(c.category);
    return { ...c, changePct: p && p > 0 ? ((c.amount - p) / p) * 100 : null };
  });
  const fmt = (d: Date) => new Date(d.getTime() + 3600_000).toISOString().slice(5, 10);
  return {
    revenue: s.revenue_ngn, expenses: s.expenses_ngn, restock: s.restock_ngn, netProfit: profitView(s).owed > 0 ? profitView(s).profitInHand : profitView(s).profit,
    cogs: s.cogs_ngn ?? 0, unpriced: s.unpriced_revenue_ngn ?? 0, trueProfit: s.cogs_ngn !== undefined,
    cashIn: s.cash_in_ngn, debtCollected: s.debt_collected_ngn,
    expenseByCategory,
    anomalies: expenseByCategory.filter((e): e is typeof e & { changePct: number } => e.changePct !== null && e.changePct > 20),
    debtors: debt.map((d) => ({ name: d.name, amount: d.outstanding_debt_ngn, days: daysSince(d.debt_since) })),
    deadStock: dead.map((p) => ({ id: p.id, name: p.name, qty: Number(p.stock_qty), days: daysSince(p.last_sold_at) })),
    topProducts: top,
    valueRecovered: Number(b.total_value_recovered_ngn),
    moneyBack: mb,
    completeness: await completenessFor(b.id, cur.from, cur.to, s).catch(() => null),
    periodLabel: span === 'week' ? `${fmt(cur.from)} → ${fmt(new Date(cur.to.getTime() - 1))} (${watWeekKey()})` : `${fmt(cur.from)} → ${fmt(new Date(Math.min(cur.to.getTime(), Date.now()) - 1))}`,
  };
}

/** Body text for the in-window (free) version of the CEO report. */
/** The one-line headline that goes with the statement PDF. Never a profit figure when costs are missing. */
export function statementHeadline(r: WeeklyReport): string {
  const pv = viewOf(r);
  if (!r.trueProfit) return `${MONEY_IN_OUT_LABEL}: ${ngn(r.cashIn - r.expenses - r.restock)}. ${NOT_A_BALANCE}`;
  if (profitStatus(pv) === 'unknown') return `${MISSING_COSTS_SENTENCE.replace(/_/g, '')}`;
  return `${profitWord(pv)} ${profitPhrase(pv)}${profitStatus(pv) === 'partial' ? ' (some cost prices are missing)' : ''}.`;
}

/** The app notification that goes with the weekly report. No profit figure when costs are missing. */
export function weeklyPushBody(r: WeeklyReport): string {
  const pv = viewOf(r);
  if (!r.trueProfit) return `${MONEY_IN_OUT_LABEL} ${ngn(r.cashIn - r.expenses - r.restock)} · sales ${ngn(r.revenue)}`;
  if (profitStatus(pv) === 'unknown') return `Add what your goods cost to see your profit · sales ${ngn(r.revenue)}`;
  return `Profit ${profitStatus(pv) === 'partial' ? `up to ${ngn(r.netProfit)}` : ngn(r.netProfit)} · sales ${ngn(r.revenue)}`;
}

const viewOf = (r: WeeklyReport) => profitView({ revenue_ngn: r.revenue, expenses_ngn: r.expenses, restock_ngn: r.restock, net_profit_ngn: r.netProfit, cash_in_ngn: r.cashIn, debt_collected_ngn: r.debtCollected, ...(r.trueProfit ? { cogs_ngn: r.cogs, unpriced_revenue_ngn: r.unpriced } : {}) });

export function reportText(b: Business, r: WeeklyReport): string[] {
  const pv = viewOf(r);
  const owed = r.debtors.reduce((s, d) => s + d.amount, 0);
  return [
    `📈 *${b.name} — Weekly CEO Report*`,
    r.trueProfit && profitStatus(pv) !== 'unknown'
      ? `${receivedPhrase(pv)} · Cost of goods ${ngn(r.cogs)} · Running costs ${ngn(r.expenses)}`
      : r.trueProfit
        ? `${receivedPhrase(pv)} · Running costs ${ngn(r.expenses)}`
        : `${receivedPhrase(pv)} · Costs ${ngn(r.expenses + r.restock)}`,
    r.trueProfit ? (profitStatus(pv) === 'unknown' ? `*${MISSING_COSTS_SENTENCE}*` : `*${profitWord(pv)}: ${profitPhrase(pv)}*`) : `*${MONEY_IN_OUT_LABEL}: ${ngn(r.cashIn - r.expenses - r.restock)}*\n_${NOT_A_BALANCE}_`,
    r.completeness ?? '',
    r.trueProfit && r.restock > 0 ? `_Stock bought this week: ${ngn(r.restock)} (on your shelf, not a cost)_` : '',
    ...r.anomalies.slice(0, 2).map((a) => `⚠️ ${a.category} up ${Math.round(a.changePct)}% (${ngn(a.amount)})`),
    owed > 0 ? `💳 ${r.debtors.length} customer${r.debtors.length > 1 ? 's' : ''} owe you ${ngn(owed)}` : '💳 Nobody owes you 🎉',
    r.deadStock[0] ? `🧊 ${r.deadStock[0].name}: no sale in ${r.deadStock[0].days} days` : '',
    (r.moneyBack ? moneyBackLine(r.moneyBack) : null) ?? (r.valueRecovered > 0 ? `🛡️ ${MARGIN_ESTIMATE_LABEL}: ${ngn(r.valueRecovered)} (an estimate, not cash)` : ''),
  ].concat(r.trueProfit && r.unpriced > 0 ? ['', incompleteNote(profitView({ revenue_ngn: r.revenue, expenses_ngn: r.expenses, restock_ngn: r.restock, net_profit_ngn: r.netProfit, cogs_ngn: r.cogs, unpriced_revenue_ngn: r.unpriced }))!] : []).filter((l, i, a) => l !== '' || (i > 0 && a[i - 1] !== '' && i < a.length - 1));
}

/** Template body params for unbarmore_weekly_ceo_report (approve in Meta with exactly 5 variables). */
export function reportTemplateParams(b: Business, r: WeeklyReport): string[] {
  const owed = r.debtors.reduce((s, d) => s + d.amount, 0);
  const pv = viewOf(r);
  return [
    b.name,
    ngnShort(r.revenue),
    // The approved template has one slot for profit. When costs are missing it carries words, never a number we cannot support.
    r.trueProfit && profitStatus(pv) === 'unknown' ? 'not yet (add your goods costs)' : `${r.trueProfit && profitStatus(pv) === 'partial' ? 'up to ' : ''}${ngnShort(r.netProfit)}`,
    owed > 0 ? `${ngnShort(owed)} (${r.debtors.length} customers)` : '₦0',
    r.anomalies[0] ? `${r.anomalies[0].category} up ${Math.round(r.anomalies[0].changePct)}%` : 'none',
  ];
}

// ───────────── 1-tap action buttons ─────────────

/**
 * One-tap debt reminders. No AI call: fixed templates that get firmer as the debt ages (see lib/debtReminders.ts).
 * Each customer with a saved number gets a wa.me link that opens THEIR chat with the message already typed;
 * the owner just presses send. Everything fits in ONE WhatsApp message.
 */
const CHASE_BUDGET = 3300; // characters; WhatsApp's text limit is 4096
export async function chaseDebtsReply(actor: Actor, lang: ReminderLang = 'english'): Promise<Reply> {
  if (!can(actor, 'chase_debtors')) return ownerOnlyReply(actor, 'chase_debtors');   // every debtor, amount and phone number: owner only
  const allOwing = (await debtors(actor.business.id, 12)).filter((d) => d.outstanding_debt_ngn > 0).sort((a, b) => b.outstanding_debt_ngn - a.outstanding_debt_ngn);
  const everyone = allOwing.filter((d) => !d.unnamed);                      // a reminder needs a person: money on entries with no customer name can not be chased
  const unnamedOwed = allOwing.filter((d) => d.unnamed).reduce((a, d) => a + d.outstanding_debt_ngn, 0);
  if (!everyone.length) return reply(actor.phone).text(unnamedOwed > 0 ? `${ngn(unnamedOwed)} is owed on entries that have no customer name, so I can not write a reminder for it. Tell me who bought: send *BUYER Segun Obanla* right after a sale, or send *HELP* and we will sort it out.` : '🎉 Nobody owes you money right now.');
  // The free plan gets ready reminders for the 3 BIGGEST debts: enough to feel it work, and the full list is the reason to upgrade.
  const cap = PLANS[actor.business.subscription_tier]?.chaseDebtors ?? -1;
  const list = cap >= 0 ? everyone.slice(0, cap) : everyone;
  const hidden = everyone.length - list.length;
  const lines: string[] = [];
  const sent: string[] = [];
  let used = 0, noNumber = 0;
  for (const d of list) {
    const days = d.debt_since ? daysSince(d.debt_since) : 0;
    const msg = reminderText({ customer: d.name, amountNgn: d.outstanding_debt_ngn, business: actor.business.name, days, lang });
    const link = waLink(d.phone_number, msg);
    const when = d.debt_due_date ? ` · promised ${promiseLabel(String(d.debt_due_date).slice(0, 10))}` : '';
    const asked = d.last_reminder_sent_at ? ` · reminder prepared ${daysSince(d.last_reminder_sent_at) === 0 ? 'today' : `${daysSince(d.last_reminder_sent_at)}d ago`}` : '';
    const block = ['', `*${d.name}* · ${ngn(d.outstanding_debt_ngn)}${days >= 1 ? ` · ${days}d` : ''}${when}${asked}`, link ? `👉 ${link}` : `${msg}\n_(no number saved: copy this)_`].join('\n');
    if (used + block.length > CHASE_BUDGET && lines.length) break;
    lines.push(block); used += block.length; sent.push(d.id);
    if (!link) noNumber += 1;
  }
  await db.from('customers').update({ last_reminder_sent_at: new Date().toISOString() }).in('id', sent);
  const total = list.reduce((a, d) => a + d.outstanding_debt_ngn, 0);
  const more = list.length - sent.length;
  return reply(actor.phone).text(
    `💬 *${ngn(total)} is waiting for you.* Tap a name's link: WhatsApp opens with the message ready. Change any word you like, then press send. It is firmer for older debts, and offers part-payment on big ones.`,
    ...lines,
    '',
    more > 0 ? `…and ${more} more. Send these first, then say *ASK FOR MONEY* again.` : '',
    hidden > 0 ? `🔒 ${hidden} more customer${hidden > 1 ? 's' : ''} owe you ${ngn(everyone.slice(list.length).reduce((a, d) => a + d.outstanding_debt_ngn, 0))}. The free plan shows your 3 biggest debts. Send *BOOST* for a few days of the full list, or *Starter* for everyone.` : '',
    noNumber > 0 ? `Tip: save their numbers (_Femi's number is 0803…_) and the link opens straight to their chat.` : '',
    `When someone gives a date, tell me: _Femi will pay Friday_ and I'll remind you that morning. Pidgin: *ASK FOR MONEY PIDGIN* · Yoruba: *ASK FOR MONEY YORUBA*`,
  );
}

export async function deadStockPromoReply(actor: Actor): Promise<Reply> {
  if (isServiceShop(actor.business)) return reply(actor.phone).text('You sell services, so there is no stock to clear. 💪 To fill your diary, say *BRING BACK* and I will write a come-back message for customers who went quiet.');
  const dead = await deadStock(actor.business.id, 21);
  if (!dead[0]) return reply(actor.phone).text('Everything is selling. Nothing has sat for 21 days. 💪');
  return startClearanceVideo(actor, actor.business, dead[0].id);
}

export async function statementReply(actor: Actor, span: StatementSpan = 'week'): Promise<Reply> {
  if (!can(actor, 'view_statement')) return ownerOnlyReply(actor, 'view_statement');   // revenue, expenses, profit, debtors: owner only
  if (!(await consumeQuota(actor.business, 'pdf_receipts_used_this_month'))) {
    void recordLimitHit(actor.business, 'pdf_receipts_used_this_month');   // measurement only
    return reply(actor.phone).text('You\'ve used your free PDFs this month.').button('PLANS', '⭐ See plans');
  }
  // INTERIM (replaced by the usage ledger): a statement that could not be made must not use up the monthly allowance.
  try {
    const r = await buildWeeklyReport(actor.business, span);
    // Every confirmed entry of the week, listed line by line like a bank statement (one more than the limit, so a longer list is noticed).
    const week = spanRanges(span).cur;
    const listed = await db.from('transactions').select('tx_type, description, category, total_amount_ngn, amount_paid_ngn, payment_method, transaction_date, customers(name)')
      .eq('business_id', actor.business.id).eq('status', 'confirmed').gte('transaction_date', week.from.toISOString()).lt('transaction_date', week.to.toISOString())
      .order('transaction_date', { ascending: true }).limit(MAX_STATEMENT_LINES + 1);
    const pdf = await weeklyStatementPdf({
      businessName: actor.business.name, rcNumber: actor.business.rc_number, periodLabel: `${statementDate(week.from.toISOString())} to ${statementDate(new Date(Math.min(week.to.getTime() - 1, Date.now())).toISOString())}`, logo: await loadLogo(actor.business),
      revenue: r.revenue, expenses: r.expenses, restock: r.restock, netProfit: r.netProfit, cogs: r.cogs, unpriced: r.unpriced, trueProfit: r.trueProfit, cashIn: r.cashIn,
      debtCollected: r.debtCollected, expenseByCategory: r.expenseByCategory, topProducts: r.topProducts,
      debtors: r.debtors, deadStock: r.deadStock, valueRecovered: r.valueRecovered,
      entries: (listed.error ? undefined : (listed.data ?? [])) as unknown as StatementTx[] | undefined, issuedOn: statementDate(new Date().toISOString()),
    });
    const name = span === 'week' ? `Statement-${watWeekKey()}.pdf` : `Statement-${new Date(week.from.getTime() + 3600_000).toISOString().slice(0, 7)}.pdf`;
    const path = await uploadFile('pdf-receipts', `${actor.business.id}/statements/${name}`, pdf, 'application/pdf');
    return reply(actor.phone)
      .document(await signedUrl('pdf-receipts', path), name)
      .text(`📄 Income & Expense Statement${span === 'week' ? '' : span === 'this_month' ? ' (this month so far)' : ' (last month)'}, ${r.periodLabel}. ${statementHeadline(r)}`, 'Good for loan applications & your accountant.');
  } catch (e) {
    await refundUnlessLedgered(() => refundQuota(actor.business.id, 'pdf_receipts_used_this_month')).catch(() => undefined);
    throw e;
  }
}
