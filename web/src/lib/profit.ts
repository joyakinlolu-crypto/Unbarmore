import { ngn } from '@/lib/format';

/**
 * profit = sales − cost of the goods sold − running costs. Stock BOUGHT is shown separately (it is on the shelf, not lost).
 * `basis: 'cash'` only appears until the database has migration 005; then we show money in minus money out (as recorded), never "profit".
 * Mirror of the bot's src/lib/profit.ts.
 */
export interface ProfitView {
  basis: 'true' | 'cash';
  revenue: number; cogs: number; running: number; stockBought: number; profit: number;
  unpriced: number; incomplete: boolean; marginPct: number | null;
  /** Money in hand: credit that is not paid yet is never counted as received. */
  paid: number; oldPaid: number; inHand: number; owed: number; profitInHand: number;
}

/** `row` is one result row of the ledger_summary RPC (numbers arrive as strings). */
export function profitFromRow(row: Record<string, string | number | null | undefined>): ProfitView {
  const n = (k: string) => Number(row[k] ?? 0);
  const revenue = n('revenue_ngn'), running = n('expenses_ngn'), stockBought = n('restock_ngn');
  const basis = 'cogs_ngn' in row ? 'true' : 'cash';
  const cogs = basis === 'true' ? n('cogs_ngn') : 0;
  const unpriced = basis === 'true' ? n('unpriced_revenue_ngn') : 0;
  const profit = basis === 'true' ? revenue - cogs - running : revenue - running - stockBought;
  const hasCash = 'cash_in_ngn' in row;
  const oldPaid = hasCash ? n('debt_collected_ngn') : 0;
  const paid = hasCash ? Math.min(revenue, Math.max(0, n('cash_in_ngn') - oldPaid)) : revenue;
  const owed = Math.max(0, revenue - paid);
  const profitInHand = owed === 0 || revenue <= 0 ? profit : basis === 'true' ? Math.round(paid - cogs * (paid / revenue) - running) : profit - owed;
  const shown = owed > 0 ? profitInHand : profit;
  return { basis, revenue, cogs, running, stockBought, profit, unpriced, incomplete: unpriced > 0, marginPct: revenue > 0 ? Math.round((shown / revenue) * 100) : null, paid, oldPaid, inHand: paid + oldPaid, owed, profitInHand };
}

export const profitLabel = (v: ProfitView) => (v.basis === 'true' ? (v.owed > 0 ? 'Profit so far' : 'Profit') : MONEY_IN_OUT_LABEL);
export function profitPhrase(v: ProfitView): string {
  const { P } = profitInputs(v);
  if (profitStatus(v) === 'partial') { const r = profitRange(v); return `up to ${ngn(r.high)} (between ${ngn(r.low)} and ${ngn(r.high)})`; }
  return ngn(P);
}

/**
 * WHEN MAY WE SHOW A PROFIT FIGURE? Same rule as the bot (src/lib/profit.ts), by the VALUE of sales:
 *   R = value of the sales counted, U = value of those without a cost price, P = the profit that would be shown.
 *  exact   = U is 0                                          → show it;
 *  partial = U ≤ 5% of R, P > 0 and U ≤ 25% of P             → show "up to ₦P" with the range ₦(P − U) to ₦P;
 *  unknown = anything else                                   → show NO profit figure and say what is needed.
 */
export const MAX_UNPRICED_SHARE = 0.05;
export const MAX_UNPRICED_OF_PROFIT = 0.25;
export type ProfitStatus = 'exact' | 'partial' | 'unknown' | 'cash';
export function profitStatusFor(P: number, U: number, R: number): Exclude<ProfitStatus, 'cash'> {
  if (U <= 0) return 'exact';
  return R > 0 && U / R <= MAX_UNPRICED_SHARE && P > 0 && U <= MAX_UNPRICED_OF_PROFIT * P ? 'partial' : 'unknown';
}
/** The numbers the rule is applied to: the profit actually SHOWN and the unpriced value on the same footing (the paid share when credit is outstanding). */
export function profitInputs(v: ProfitView): { P: number; U: number; R: number } {
  const scale = v.owed > 0 && v.revenue > 0 ? v.paid / v.revenue : 1;
  return { P: v.owed > 0 ? v.profitInHand : v.profit, U: v.unpriced * scale, R: v.revenue * scale };
}
export function profitStatus(v: ProfitView): ProfitStatus {
  if (v.basis === 'cash') return 'cash';
  const { P, U, R } = profitInputs(v);
  return profitStatusFor(P, U, R);
}
export const profitRange = (v: ProfitView): { low: number; high: number } => { const { P, U } = profitInputs(v); return { low: Math.round(P - U), high: Math.round(P) }; };
export const MISSING_COSTS_SENTENCE = "I can't calculate your actual profit yet. Please add the cost price of the goods you sell.";

/** The ONE way we describe money in minus money out: arithmetic on what was recorded, not an account balance. */
export const MONEY_IN_OUT_LABEL = 'Money in minus money out (as recorded)';
export const NOT_A_BALANCE = 'This is not your bank or cash balance.';
