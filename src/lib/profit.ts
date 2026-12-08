import { ngn } from './money.js';

/**
 * What "profit" means in every message and report:
 *   profit = sales − cost of the goods sold − running costs
 * Stock BOUGHT is shown separately: it is stock on the shelf, not money lost.
 * If the cost price of some sold items isn't known, true profit is at most what we show, and we say so.
 *
 * `basis: 'cash'` is only used if the database hasn't been upgraded yet (migration 005): then the number is honestly
 * never called "profit" (we show money in minus money out, as recorded).
 */
export interface ProfitInput {
  revenue_ngn: number; expenses_ngn: number; restock_ngn: number; net_profit_ngn: number;
  cogs_ngn?: number; unpriced_revenue_ngn?: number;
  /** Money that actually came in (sales paid + old debts paid). Missing only on an old database: then sales count as paid. */
  cash_in_ngn?: number; debt_collected_ngn?: number;
}
export interface ProfitView {
  basis: 'true' | 'cash';
  revenue: number; cogs: number; running: number; stockBought: number; profit: number;
  /** Sales whose cost price we don't know (their profit is not subtracted). */
  unpriced: number; incomplete: boolean;
  /** MONEY IN HAND. Sold on credit is not money yet, so it never counts as received. */
  paid: number;       // received for what was sold in this period
  oldPaid: number;    // old debts paid in this period
  inHand: number;     // paid + oldPaid = money that actually arrived
  owed: number;       // sold in this period but not yet paid
  /** Profit on the part that has been paid for (equals `profit` when nothing is owed). */
  profitInHand: number;
}

export function profitView(s: ProfitInput): ProfitView {
  const revenue = Number(s.revenue_ngn), running = Number(s.expenses_ngn), stockBought = Number(s.restock_ngn);
  const oldPaid = s.cash_in_ngn === undefined ? 0 : Number(s.debt_collected_ngn ?? 0);
  const paid = s.cash_in_ngn === undefined ? revenue : Math.min(revenue, Math.max(0, Number(s.cash_in_ngn) - oldPaid));
  const owed = Math.max(0, revenue - paid);
  const inHand = paid + oldPaid;
  if (s.cogs_ngn === undefined) {
    const profit = revenue - running - stockBought;
    return { basis: 'cash', revenue, cogs: 0, running, stockBought, profit, unpriced: 0, incomplete: false, paid, oldPaid, inHand, owed, profitInHand: profit - owed };
  }
  const cogs = Number(s.cogs_ngn), unpriced = Number(s.unpriced_revenue_ngn ?? 0);
  const profit = revenue - cogs - running;
  // Only the paid share of the goods' cost is matched against money received; running costs are real money out, always counted.
  const profitInHand = owed === 0 || revenue <= 0 ? profit : Math.round(paid - cogs * (paid / revenue) - running);
  return { basis: 'true', revenue, cogs, running, stockBought, profit, unpriced, incomplete: unpriced > 0, paid, oldPaid, inHand, owed, profitInHand };
}

/**
 * WHEN MAY WE SHOW A PROFIT FIGURE? One rule, used by every message, report and screen. It is based on the VALUE of sales, never on a count.
 *   R = value of the sales counted, U = value of those sales that have no cost price, P = the profit that would be shown.
 *  - 'exact'   : U = 0                                       → show the profit.
 *  - 'partial' : U ≤ 5% of R  AND  P > 0  AND  U ≤ 25% of P → show "up to ₦P" with the range ₦(P − U) to ₦P, and say some costs are missing.
 *  - 'unknown' : anything else                               → show NO profit figure. Say costs are missing and what to send.
 * (A few big sales without a cost must not be able to hide behind a long list of small, priced ones: that is what the 25%-of-profit test is for.)
 * `basis: 'cash'` (old database) is never called profit at all.
 */
export const MAX_UNPRICED_SHARE = 0.05;
export const MAX_UNPRICED_OF_PROFIT = 0.25;
export type ProfitStatus = 'exact' | 'partial' | 'unknown' | 'cash';
export function profitStatusFor(P: number, U: number, R: number): Exclude<ProfitStatus, 'cash'> {
  if (U <= 0) return 'exact';
  return R > 0 && U / R <= MAX_UNPRICED_SHARE && P > 0 && U <= MAX_UNPRICED_OF_PROFIT * P ? 'partial' : 'unknown';
}
/** The numbers the rule is applied to: the profit actually SHOWN, and the unpriced value on the same footing (the paid share when credit is outstanding). */
export function profitInputs(v: ProfitView): { P: number; U: number; R: number } {
  const scale = v.owed > 0 && v.revenue > 0 ? v.paid / v.revenue : 1;
  return { P: v.owed > 0 ? v.profitInHand : v.profit, U: v.unpriced * scale, R: v.revenue * scale };
}
export function profitStatus(v: ProfitView): ProfitStatus {
  if (v.basis === 'cash') return 'cash';
  const { P, U, R } = profitInputs(v);
  return profitStatusFor(P, U, R);
}
/** The honest range when a few costs are missing: the profit shown is the top of it. */
export const profitRange = (v: ProfitView): { low: number; high: number } => { const { P, U } = profitInputs(v); return { low: Math.round(P - U), high: Math.round(P) }; };
/** The sentence shown instead of a profit figure when costs are missing. Tells the owner exactly what to do. */
export const MISSING_COSTS_SENTENCE = "I can't calculate your actual profit yet. Please add the cost price of the goods you sell, like _lace costs me 15k_.";
/** The same, shorter, for one-line summaries. */
export const MISSING_COSTS_SHORT = "Profit: can't calculate yet. Add what your goods cost, like _lace costs me 15k_.";

export const profitLabel = (v: ProfitView) => (v.basis === 'true' ? 'Profit' : MONEY_IN_OUT_LABEL);
/** "₦68,000" when every cost is known; "up to ₦68,000 (between ₦60,000 and ₦68,000)" when a few are missing. Callers never ask for it when the status is 'unknown'. */
export function profitPhrase(v: ProfitView): string {
  const { P } = profitInputs(v);
  if (profitStatus(v) === 'partial') { const r = profitRange(v); return `up to ${ngn(r.high)} (between ${ngn(r.low)} and ${ngn(r.high)})`; }
  return ngn(P);
}

/** The ONE way we describe money in minus money out. It is arithmetic on what was recorded, and it is not an account balance. */
export const MONEY_IN_OUT_LABEL = 'Money in minus money out (as recorded)';
export const NOT_A_BALANCE = 'This is not your bank or cash balance.';
/** Money received (sales paid + old debts paid) minus money spent (running costs + stock bought), as recorded. */
export const moneyInOut = (v: ProfitView): number => v.inHand - v.running - v.stockBought;
/** "Profit ₦X" / "Profit so far up to ₦X" / the missing-costs sentence: the profit part of a one-line summary. */
export function profitSegment(v: ProfitView): string {
  const s = profitStatus(v);
  if (s === 'unknown') return MISSING_COSTS_SHORT;
  return `${profitWord(v)} ${profitPhrase(v)}`;
}
/** True when part of what was sold has not been paid yet: the headline then shows money received, not sales. */
export const hasCredit = (v: ProfitView) => v.owed > 0;
/** "Received ₦500,000 · ₦5,500,000 still owed (sold ₦6,000,000)" or, when everything is paid, "Sales ₦X". */
export function receivedPhrase(v: ProfitView): string {
  if (v.owed > 0) return `Received ${ngn(v.inHand)} · ${ngn(v.owed)} still owed (sold ${ngn(v.revenue)})`;
  return v.oldPaid > 0 ? `Received ${ngn(v.inHand)} (sold ${ngn(v.revenue)})` : `Sales ${ngn(v.revenue)}`;
}
/** "Profit" normally; "Profit so far" when some sales are unpaid, because only paid sales are counted. */
export const profitWord = (v: ProfitView) => (v.basis === 'true' ? (v.owed > 0 ? 'Profit so far' : 'Profit') : MONEY_IN_OUT_LABEL);

export function incompleteNote(v: ProfitView): string | null {
  return v.incomplete && profitStatus(v) !== 'unknown'
    ? `⚠️ ${ngn(v.unpriced)} of your sales have no cost price yet, so your real profit is lower. Tell me what each item costs you, like _lace costs me 15k_.`
    : null;
}

/** One line for confirmations and the 9 PM check-in. */
export function dayLine(s: ProfitInput): string {
  const v = profitView(s);
  if (profitStatus(v) === 'unknown') return `📊 Today: ${receivedPhrase(v)} · Spent ${ngn(v.running + v.stockBought)}\n${MISSING_COSTS_SHORT}`;
  return v.basis === 'true'
    ? `📊 Today: ${receivedPhrase(v)} · Spent ${ngn(v.running + v.stockBought)} · ${profitWord(v)} *${profitPhrase(v)}*`
    : `📊 Today: ${receivedPhrase(v)} · Spent ${ngn(v.running + v.stockBought)}\n${MONEY_IN_OUT_LABEL}: *${ngn(moneyInOut(v))}*\n_${NOT_A_BALANCE}_`;
}

/** The full breakdown people see when they ask "what's my profit?". */
export function profitBlock(title: string, s: ProfitInput & { cash_in_ngn?: number; debt_collected_ngn?: number }): string[] {
  const v = profitView(s);
  const unknown = profitStatus(v) === 'unknown';
  const lines = unknown
    ? [
        `*${title}*`,
        `Sold: ${ngn(v.revenue)}`,
        ...(v.owed > 0 ? [`Money received: ${ngn(v.inHand)}`, `Still owed to you from these sales: ${ngn(v.owed)}`] : []),
        `Money spent: ${ngn(v.running + v.stockBought)}`,
        `   • Running costs (transport, food, fuel, rent…): ${ngn(v.running)}`,
        `   • Stock you bought: ${ngn(v.stockBought)}`,
        '',
        `*${MISSING_COSTS_SENTENCE}*`,
        `_${ngn(v.unpriced)} of your ${ngn(v.revenue)} sold has no cost price yet._`,
      ]
    : v.basis === 'true'
    ? [
        `*${title}*`,
        `Sold: ${ngn(v.revenue)}`,
        ...(v.owed > 0 ? [`Money received: ${ngn(v.inHand)}`, `Still owed to you from these sales: ${ngn(v.owed)}`] : []),
        `Money spent: ${ngn(v.running + v.stockBought)}`,
        `   • Running costs (transport, food, fuel, rent…): ${ngn(v.running)}`,
        `   • Stock you bought: ${ngn(v.stockBought)}`,
        `Cost of what you sold: ${ngn(v.cogs)}`,
        `*${profitWord(v)}: ${profitPhrase(v)}*`,
        ...(v.owed > 0 ? ['_Only money you have received is counted. The rest is not profit until it is paid._'] : []),
        '_Stock you bought is money out today, but it only becomes a cost when you sell it._',
      ]
    : [
        `*${title}*`,
        `Sales: ${ngn(v.revenue)}`,
        `Expenses: ${ngn(v.running)}`,
        `Stock bought: ${ngn(v.stockBought)}`,
        '_Cost prices are not set up yet, so I cannot show profit._',
      ];
  if (s.cash_in_ngn !== undefined && !(v.basis === 'true' && v.owed > 0)) lines.push(`Money received: ${ngn(s.cash_in_ngn)}${s.debt_collected_ngn ? ` (incl. ${ngn(s.debt_collected_ngn)} old debts)` : ''}`);
  // The one money-in/money-out line. Same formula everywhere, and always said to be arithmetic on what was recorded, not a balance.
  lines.push(`*${MONEY_IN_OUT_LABEL}: ${ngn(moneyInOut(v))}*`, `_${NOT_A_BALANCE}_`);
  const note = incompleteNote(v);
  if (note) lines.push('', note);
  return lines;
}
