/**
 * (A copy of web/src/lib/statementRows.ts: the app and WhatsApp statements list entries the same way; a test keeps the two identical.)
 * The line-by-line part of the monthly statement, the way a bank statement lists it: date, details, how it was paid, money IN, money OUT, and a running total.
 * Pure (no I/O), so it is tested. "Money in" is only what was actually PAID: a sale on credit shows what was received and says what is still owed, so nothing promised is counted as received.
 * The running total is money in minus money out as recorded. It is NOT a bank or cash balance, and the statement says so.
 */
export interface StatementTx {
  tx_type: 'sale' | 'expense' | 'restock' | 'debt_repayment' | string;
  description: string; category: string | null; total_amount_ngn: number | string; amount_paid_ngn: number | string;
  payment_method: string | null; transaction_date: string; customers: { name: string } | null;
}
export interface StatementLine { date: string; details: string; note: string | null; method: string; moneyIn: number; moneyOut: number; running: number }
export interface StatementLines { lines: StatementLine[]; totalIn: number; totalOut: number; owedOnSales: number; shown: number; truncated: boolean }

export const MAX_STATEMENT_LINES = 2000;
const n = (v: number | string | null | undefined) => Number(v ?? 0);
const WAT = 3_600_000;
const ngn = (v: number) => '₦' + Math.round(v).toLocaleString('en-NG');
/** "05 Dec 2026" on the Lagos calendar. */
export const statementDate = (iso: string): string => new Date(new Date(iso).getTime() + WAT).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
const METHOD: Record<string, string> = { cash: 'Cash', transfer: 'Transfer', pos: 'POS', credit: 'Credit' };
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const clip = (s: string, k: number) => (s.length > k ? s.slice(0, k - 1) + '…' : s);

export function statementLines(rows: StatementTx[]): StatementLines {
  const sorted = [...rows].sort((a, b) => Date.parse(a.transaction_date) - Date.parse(b.transaction_date));
  const truncated = sorted.length > MAX_STATEMENT_LINES;
  const lines: StatementLine[] = [];
  let running = 0, totalIn = 0, totalOut = 0, owedOnSales = 0;
  for (const t of sorted.slice(0, MAX_STATEMENT_LINES)) {
    const total = n(t.total_amount_ngn), paid = Math.min(total, Math.max(0, n(t.amount_paid_ngn)));
    const who = t.customers?.name ? clean(t.customers.name) : '';
    let moneyIn = 0, moneyOut = 0, details = '', note: string | null = null;
    if (t.tx_type === 'sale') {
      moneyIn = paid; details = clip(clean(t.description), 60) + (who ? ` · ${clip(who, 28)}` : '');
      if (total - paid > 0) { owedOnSales += total - paid; note = paid > 0 ? `Sold for ${ngn(total)}. ${ngn(total - paid)} still owed.` : `Sold on credit for ${ngn(total)}. Nothing paid yet.`; }
    } else if (t.tx_type === 'debt_repayment') {
      moneyIn = Math.max(0, n(t.amount_paid_ngn)); details = `Payment received${who ? ` from ${clip(who, 34)}` : ''}`;
    } else if (t.tx_type === 'expense') {
      moneyOut = total; details = clip(clean(t.category && t.description && clean(t.description) !== t.category ? `${t.category}: ${t.description}` : (t.category || t.description || 'Expense')), 70);
    } else if (t.tx_type === 'restock') {
      moneyOut = total; details = `Stock bought: ${clip(clean(t.description || 'stock'), 50)}`; note = 'Stock on the shelf, not a cost until it is sold.';
    } else continue;
    running += moneyIn - moneyOut; totalIn += moneyIn; totalOut += moneyOut;
    lines.push({ date: statementDate(t.transaction_date), details, note, method: moneyIn > 0 || moneyOut > 0 ? (METHOD[String(t.payment_method ?? '')] ?? '') : (t.tx_type === 'sale' ? 'Credit' : ''), moneyIn, moneyOut, running });
  }
  return { lines, totalIn, totalOut, owedOnSales, shown: lines.length, truncated };
}
