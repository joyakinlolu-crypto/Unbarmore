import { ngn } from '@/lib/format';

/**
 * profit = sales − cost of the goods sold − running costs. Stock BOUGHT is shown separately (it is on the shelf, not lost).
 * `basis: 'cash'` only appears until the database has migration 005; then the number is labelled "cash left", never "profit".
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

export const profitLabel = (v: ProfitView) => (v.basis === 'true' ? (v.owed > 0 ? 'Profit so far' : 'Profit') : 'Cash left');
export const profitPhrase = (v: ProfitView) => `${v.incomplete ? 'up to ' : ''}${ngn(v.owed > 0 ? v.profitInHand : v.profit)}`;
