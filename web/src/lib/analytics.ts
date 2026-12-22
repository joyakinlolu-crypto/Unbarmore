/**
 * Everything the Charts page shows, computed from the owner's own confirmed transactions.
 * Plain functions with no I/O so they can be tested; the page only fetches rows and calls these.
 */
import { MISSING_COSTS_SENTENCE, profitStatusFor } from './profit';
const WAT = 3600_000;
const DAY = 86_400_000;

export interface Tx {
  tx_type: 'sale' | 'expense' | 'restock' | 'debt_repayment';
  category: string | null; description: string; quantity?: number | string; unit_cost_ngn?: number | string | null; total_amount_ngn: number | string; amount_paid_ngn: number | string;
  payment_method: string | null; transaction_date: string;
  customers: { name: string } | null; products: { name: string } | null;
}
export interface DebtorRow { name: string; outstanding_debt_ngn: number | string; debt_since: string | null }
export interface ProductRow { name: string; stock_qty: number | string; cost_price_ngn: number | string; last_sold_at: string | null }

const n = (v: number | string | null | undefined) => Number(v ?? 0);
/** YYYY-MM-DD of the Lagos calendar day */
export const watDay = (iso: string | Date) => new Date((typeof iso === 'string' ? new Date(iso) : iso).getTime() + WAT).toISOString().slice(0, 10);
const label = (day: string) => new Date(day + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** profit = sales − cost of the goods sold − running costs. Stock bought is kept out of profit (it is on the shelf). */
export interface Totals { revenue: number; cogs: number; running: number; stockBought: number; spend: number; profit: number; unpriced: number }
const cogsOf = (t: Tx) => (t.unit_cost_ngn !== null && t.unit_cost_ngn !== undefined ? n(t.quantity ?? 1) * n(t.unit_cost_ngn) : 0);
export function totals(rows: Tx[]): Totals {
  let revenue = 0, cogs = 0, running = 0, stockBought = 0, unpriced = 0;
  for (const t of rows) {
    if (t.tx_type === 'sale') { revenue += n(t.total_amount_ngn); cogs += cogsOf(t); if (t.unit_cost_ngn === null || t.unit_cost_ngn === undefined) unpriced += n(t.total_amount_ngn); }
    else if (t.tx_type === 'expense') running += n(t.total_amount_ngn);
    else if (t.tx_type === 'restock') stockBought += n(t.total_amount_ngn);
  }
  return { revenue, cogs, running, stockBought, spend: cogs + running, profit: revenue - cogs - running, unpriced };
}

export interface TrendPoint { label: string; revenue: number; spend: number; profit: number }

/**
 * MONEY IN HAND. A sale on credit is not money yet: only what was actually paid counts (plus old debts paid in the period).
 * Profit counts the paid share of a sale's cost, and running costs in full (they are real money out).
 */
export interface CashTotals { sold: number; soldPaid: number; owed: number; oldPaid: number; received: number; cogsPaid: number; running: number; spend: number; profit: number; unpriced: number }
const paidOf = (t: Tx) => Math.min(n(t.total_amount_ngn), Math.max(0, n(t.amount_paid_ngn)));
const cogsPaidOf = (t: Tx) => { const total = n(t.total_amount_ngn); return total > 0 ? cogsOf(t) * (paidOf(t) / total) : cogsOf(t); };
export function cashTotals(rows: Tx[]): CashTotals {
  let sold = 0, soldPaid = 0, oldPaid = 0, cogsPaid = 0, running = 0, unpriced = 0;
  for (const t of rows) {
    if (t.tx_type === 'sale') { sold += n(t.total_amount_ngn); soldPaid += paidOf(t); cogsPaid += cogsPaidOf(t); if (t.unit_cost_ngn === null || t.unit_cost_ngn === undefined) unpriced += n(t.total_amount_ngn); }
    else if (t.tx_type === 'debt_repayment') oldPaid += n(t.amount_paid_ngn);
    else if (t.tx_type === 'expense') running += n(t.total_amount_ngn);
  }
  return { sold, soldPaid, owed: Math.max(0, sold - soldPaid), oldPaid, received: soldPaid + oldPaid, cogsPaid, running, spend: cogsPaid + running, profit: Math.round(soldPaid - cogsPaid - running), unpriced };
}

/** One point per day (≤ 31 days) or per week (longer). Empty days are kept so gaps are visible. `revenue` here is MONEY RECEIVED. */
export function trend(rows: Tx[], from: Date, days: number): TrendPoint[] {
  const per = new Map<string, { revenue: number; spend: number; soldPaid: number }>();
  for (const t of rows) {
    const k = watDay(t.transaction_date); const e = per.get(k) ?? { revenue: 0, spend: 0, soldPaid: 0 };
    if (t.tx_type === 'sale') { e.revenue += paidOf(t); e.soldPaid += paidOf(t); e.spend += cogsPaidOf(t); }   // cost of what was PAID for
    else if (t.tx_type === 'debt_repayment') e.revenue += n(t.amount_paid_ngn);                                // old debt paid: money in
    else if (t.tx_type === 'expense') e.spend += n(t.total_amount_ngn);                                         // running costs; stock bought is NOT a cost
    per.set(k, e);
  }
  const keys = Array.from({ length: days }, (_, i) => watDay(new Date(from.getTime() + i * DAY)));
  const size = days <= 31 ? 1 : 7;
  const out: TrendPoint[] = [];
  for (let i = 0; i < keys.length; i += size) {
    const slice = keys.slice(i, i + size);
    const revenue = slice.reduce((a, k) => a + (per.get(k)?.revenue ?? 0), 0);
    const spend = slice.reduce((a, k) => a + (per.get(k)?.spend ?? 0), 0);
    const soldPaid = slice.reduce((a, k) => a + (per.get(k)?.soldPaid ?? 0), 0);
    out.push({ label: label(slice[0]!), revenue, spend, profit: Math.round(soldPaid - spend) });
  }
  return out;
}

export interface Bar { label: string; value: number; sub?: string }
/**
 * The best-of lists count MONEY RECEIVED, never money promised: a ₦6,000,000 sale of which ₦500,000 was paid counts ₦500,000 (the same rule as the profit). What is still owed is
 * said next to it, so nothing is hidden. For a customer, old debts they paid in the period count too.
 */
interface Acc { v: number; owed: number; c: number }
const fmt = (e: Acc) => `${e.c > 1 ? `${e.c} sales` : '1 sale'}${e.owed > 0 ? ` · ${money(e.owed)} still owed` : ''}`;
const topN = (m: Map<string, Acc>, k: number): Bar[] =>
  [...m].sort((a, b) => b[1].v - a[1].v || b[1].owed - a[1].owed).slice(0, k).map(([label, e]) => ({ label, value: e.v, sub: fmt(e) }));
const owedOf = (t: Tx) => Math.max(0, n(t.total_amount_ngn) - paidOf(t));

export function topProducts(rows: Tx[], k = 6): Bar[] {
  const m = new Map<string, Acc>();
  for (const t of rows) if (t.tx_type === 'sale') { const name = t.products?.name ?? t.description.replace(/^\d+(\.\d+)?\s*[×x]\s*/i, '') ?? 'Other'; const e = m.get(name) ?? { v: 0, owed: 0, c: 0 }; e.v += paidOf(t); e.owed += owedOf(t); e.c++; m.set(name, e); }
  return topN(m, k);
}
export function topCustomers(rows: Tx[], k = 6): Bar[] {
  const m = new Map<string, Acc>();
  for (const t of rows) {
    if (!t.customers?.name) continue;
    if (t.tx_type === 'sale') { const e = m.get(t.customers.name) ?? { v: 0, owed: 0, c: 0 }; e.v += paidOf(t); e.owed += owedOf(t); e.c++; m.set(t.customers.name, e); }
    else if (t.tx_type === 'debt_repayment') { const e = m.get(t.customers.name) ?? { v: 0, owed: 0, c: 0 }; e.v += n(t.amount_paid_ngn); m.set(t.customers.name, e); }   // money they paid on an older debt
  }
  return topN(new Map([...m].filter(([, e]) => e.c > 0 || e.v > 0)), k);
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** Money received by weekday, Monday first (a sale counts what was paid; an old debt paid counts too). */
export function weekdays(rows: Tx[]): Bar[] {
  const sums = new Array(7).fill(0) as number[];
  for (const t of rows) if (t.tx_type === 'sale' || t.tx_type === 'debt_repayment') sums[new Date(new Date(t.transaction_date).getTime() + WAT).getUTCDay()]! += t.tx_type === 'sale' ? paidOf(t) : n(t.amount_paid_ngn);
  return [1, 2, 3, 4, 5, 6, 0].map((d) => ({ label: DAYS[d]!.slice(0, 3), value: sums[d]!, sub: DAYS[d]! }));
}

export interface Slice { label: string; value: number; color: string }
const METHOD = { cash: ['Cash', '#16A34A'], transfer: ['Transfer', '#2563EB'], pos: ['POS', '#7C3AED'] } as const;
/** How money actually arrived (sales paid + old debts collected), plus new sales still on credit. */
export function paymentMix(rows: Tx[]): Slice[] {
  const got = { cash: 0, transfer: 0, pos: 0, other: 0 }; let credit = 0;
  for (const t of rows) {
    if (t.tx_type !== 'sale' && t.tx_type !== 'debt_repayment') continue;
    const paid = n(t.amount_paid_ngn); const m = (t.payment_method ?? '') as keyof typeof METHOD;
    if (m in METHOD) got[m] += paid; else got.other += paid;
    if (t.tx_type === 'sale') credit += Math.max(0, n(t.total_amount_ngn) - paid);
  }
  return [
    ...(Object.keys(METHOD) as (keyof typeof METHOD)[]).map((k) => ({ label: METHOD[k][0], value: got[k], color: METHOD[k][1] })),
    { label: 'Other / not stated', value: got.other, color: '#94A3B8' },
    { label: 'Still on credit', value: credit, color: '#E11D48' },
  ].filter((s) => s.value > 0);
}

export function expenseBreakdown(rows: Tx[], k = 7): Bar[] {
  const m = new Map<string, Acc>();
  for (const t of rows) {
    if (t.tx_type !== 'expense' && t.tx_type !== 'restock') continue;
    const name = t.tx_type === 'restock' ? 'Stock bought (not a cost)' : (t.category || 'Other'); const e = m.get(name) ?? { v: 0, owed: 0, c: 0 }; e.v += n(t.total_amount_ngn); e.c++; m.set(name, e);
  }
  return topN(m, k).map((b) => ({ ...b, sub: b.sub?.replace(/sales?$/, (w) => (w === 'sale' ? 'time' : 'times')) }));
}

/** Who owes you, by how long: the old ones are the hardest to collect. */
export function debtAging(list: DebtorRow[], now = Date.now()): Bar[] {
  const b = [{ label: '0–7 days', value: 0 }, { label: '8–30 days', value: 0 }, { label: '31–60 days', value: 0 }, { label: '60+ days', value: 0 }];
  for (const d of list) {
    const age = d.debt_since ? Math.floor((now - new Date(d.debt_since).getTime()) / DAY) : 0;
    b[age <= 7 ? 0 : age <= 30 ? 1 : age <= 60 ? 2 : 3]!.value += n(d.outstanding_debt_ngn);
  }
  return b;
}

export function stockHealth(products: ProductRow[], now = Date.now()) {
  const out = products.filter((p) => n(p.stock_qty) <= 0).map((p) => p.name);
  const low = products.filter((p) => n(p.stock_qty) > 0 && n(p.stock_qty) <= 2).map((p) => `${p.name} (${n(p.stock_qty)} left)`);
  const dead = products.filter((p) => n(p.stock_qty) > 0 && p.last_sold_at && now - new Date(p.last_sold_at).getTime() > 21 * DAY);
  return { out, low, deadCount: dead.length, deadValue: dead.reduce((a, p) => a + n(p.stock_qty) * n(p.cost_price_ngn), 0) };
}

// ─────────── one plain-language takeaway per chart ───────────
const money = (v: number) => '₦' + Math.round(v).toLocaleString('en-NG');
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : 0);

export function trendInsight(t: Totals, pts: TrendPoint[], daily: boolean): string {
  if (t.revenue === 0 && t.running === 0 && t.stockBought === 0) return 'Nothing recorded in this period yet.';
  const best = [...pts].sort((a, b) => b.profit - a.profit)[0]!;
  const pre = t.unpriced > 0 ? 'Up to ' : '';
  return `${pre}${t.profit >= 0 ? (pre ? 'a profit of' : 'You made') : 'You lost'} ${money(Math.abs(t.profit))}: sales ${money(t.revenue)}, minus what the goods cost ${money(t.cogs)}, minus running costs ${money(t.running)}. Best ${daily ? 'day' : 'week'}: ${best.label}.${t.unpriced > 0 ? ` (${money(t.unpriced)} of sales have no cost price yet, so the real profit is lower.)` : ''}`;
}
/** The sentence under the money line. Says what came in, what is still owed, and the profit on what has been paid. */
/** The same rule as everywhere, applied to the profit shown (on the paid part of sales) and the unpriced value on the same footing. */
export const cashProfitStatus = (c: CashTotals) => { const k = c.sold > 0 ? c.soldPaid / c.sold : 1; return profitStatusFor(c.profit, c.unpriced * k, c.soldPaid); };
export function cashTrendInsight(c: CashTotals, pts: TrendPoint[], daily: boolean): string {
  if (c.sold === 0 && c.received === 0 && c.running === 0) return 'Nothing recorded in this period yet.';
  if (cashProfitStatus(c) === 'unknown') return `You received ${money(c.received)}.${c.owed > 0 ? ` ${money(c.owed)} of the ${money(c.sold)} you sold is still owed.` : ''} ${MISSING_COSTS_SENTENCE} (${money(c.unpriced)} of your ${money(c.sold)} sold has no cost price.)`;
  const best = [...pts].sort((a, b) => b.profit - a.profit)[0]!;
  const partial = cashProfitStatus(c) === 'partial';
  const k = c.sold > 0 ? c.soldPaid / c.sold : 1;
  const profitText = partial ? `up to ${money(c.profit)}, but could be as low as ${money(c.profit - c.unpriced * k)} because a few items have no cost price yet` : `${c.profit >= 0 ? '' : '-'}${money(Math.abs(c.profit))}`;
  const credit = c.owed > 0 ? ` ${money(c.owed)} of the ${money(c.sold)} you sold is still owed, and is not counted until it is paid.` : '';
  return `You received ${money(c.received)}.${credit} Profit${c.owed > 0 ? ' so far' : ''}: ${profitText} (money received for sales, minus what those goods cost, minus running costs ${money(c.running)}). Best ${daily ? 'day' : 'week'}: ${best.label}.`;
}
/** One line of the "Money received and profit" card: a label, a figure, and (when it helps) a short plain explanation under it. */
export interface SummaryRow { label: string; value: string; note?: string; tone?: 'profit' | 'alert' | 'muted'; strong?: boolean }
/**
 * The card as a short list instead of one long sentence: what came in, what is still owed (and not counted), what the goods cost, the running costs, and the profit with what
 * it means. The figures add up: money paid for sales − cost of those goods − running costs = profit.
 */
export function cashSummary(c: CashTotals, pts: TrendPoint[], daily: boolean): SummaryRow[] {
  if (c.sold === 0 && c.received === 0 && c.running === 0) return [];
  const status = cashProfitStatus(c);
  const k = c.sold > 0 ? c.soldPaid / c.sold : 1;
  const rows: SummaryRow[] = [{ label: 'Money received', value: money(c.received), note: c.oldPaid > 0 ? `${money(c.oldPaid)} of it is old debts that were paid.` : undefined, strong: true }];
  if (c.owed > 0) rows.push({ label: 'Still owed to you', value: money(c.owed), note: `from ${money(c.sold)} sold. It is not counted until it is paid.`, tone: 'alert' });
  if (status === 'unknown') {
    rows.push({ label: 'Running costs', value: money(c.running), tone: 'alert' });
    rows.push({ label: 'Profit', value: 'Not yet', note: `${MISSING_COSTS_SENTENCE} ${money(c.unpriced)} of your ${money(c.sold)} sold has no cost price.`, strong: true, tone: 'muted' });
    return rows;
  }
  rows.push({ label: 'Cost of the goods you were paid for', value: money(c.cogsPaid), tone: 'alert' });
  rows.push({ label: 'Running costs', value: money(c.running), tone: 'alert' });
  const lowest = Math.round(c.profit - c.unpriced * k);
  rows.push({
    label: c.owed > 0 ? 'Profit so far' : 'Profit', value: `${status === 'partial' ? 'up to ' : ''}${c.profit < 0 ? '-' : ''}${money(Math.abs(c.profit))}`, strong: true, tone: c.profit >= 0 ? 'profit' : 'alert',
    note: status === 'partial' ? `Could be as low as ${money(lowest)}: ${money(c.unpriced)} of your sales have no cost price yet.` : 'Money paid for sales, minus what those goods cost, minus running costs.',
  });
  const best = pts.length ? [...pts].sort((a, b) => b.profit - a.profit)[0]! : null;
  if (best && best.revenue > 0) rows.push({ label: `Best ${daily ? 'day' : 'week'}`, value: best.label, tone: 'muted' });
  return rows;
}
export function cashCompareInsight(cur: CashTotals, prev: CashTotals): string {
  if (!prev.received && !prev.spend) return 'Not enough history yet to compare.';
  if (!prev.received) return `Money received this period: ${money(cur.received)}. Last period had none.`;
  const ch = Math.round(((cur.received - prev.received) / prev.received) * 100);
  return `Money received is ${ch >= 0 ? 'up' : 'down'} ${Math.abs(ch)}% on the period before (${money(cur.received)} vs ${money(prev.received)}).`;
}
export function weekdayInsight(bars: Bar[]): string {
  const total = bars.reduce((a, b) => a + b.value, 0); if (!total) return 'No money received in this period yet.';
  const best = [...bars].sort((a, b) => b.value - a.value)[0]!; const worst = [...bars].sort((a, b) => a.value - b.value)[0]!;
  return `${best.sub} is your strongest day (${money(best.value)} received, ${pct(best.value, total)}% of the money). ${worst.sub} is your slowest. A promo on ${worst.sub} could fill the gap.`;
}
/** `received` = the money received for sales in the period (what the percentages are of). */
export function productInsight(bars: Bar[], received: number): string {
  if (!bars.length) return 'No sales in this period yet.';
  if (!(bars[0]!.value > 0)) return 'Nothing has been paid for yet, so no product has brought in money. Collect what you are owed.';
  return `${bars[0]!.label} brought in ${money(bars[0]!.value)} of the ${money(received)} you received from sales (${pct(bars[0]!.value, received)}%). Keep it in stock and make a video for it.`;
}
export function customerInsight(bars: Bar[], received: number): string {
  if (!bars.length) return 'Name the buyer when you log a sale and your best customers show up here.';
  if (!(bars[0]!.value > 0)) return 'Nobody has paid yet, so no customer has brought in money. Collect what you are owed.';
  return `${bars[0]!.label} has paid you ${money(bars[0]!.value)}, ${pct(bars[0]!.value, received)}% of the money you received. Thank them, and ask who they can bring.`;
}
export function paymentInsight(s: Slice[]): string {
  const total = s.reduce((a, x) => a + x.value, 0); if (!total) return 'No payments in this period yet.';
  const top = [...s].filter((x) => x.label !== 'Still on credit').sort((a, b) => b.value - a.value)[0];
  const credit = s.find((x) => x.label === 'Still on credit')?.value ?? 0;
  return `${top ? `${top.label} is ${pct(top.value, total)}% of the flow. ` : ''}${credit > 0 ? `${money(credit)} of new sales went out on credit: follow it up.` : 'Nothing new went out on credit.'}`;
}
export function expenseInsight(bars: Bar[]): string {
  const costs = bars.filter((b) => !b.label.startsWith('Stock bought'));   // buying stock is not a cost
  const total = costs.reduce((a, b) => a + b.value, 0); if (!total) return bars.length ? 'No running costs in this period. The stock you bought is on your shelf, not a cost.' : 'No expenses in this period yet.';
  return `${costs[0]!.label} is your biggest cost: ${money(costs[0]!.value)} (${pct(costs[0]!.value, total)}% of your running costs).`;
}
export function agingInsight(bars: Bar[]): string {
  const total = bars.reduce((a, b) => a + b.value, 0); if (!total) return 'Nobody owes you money.';
  const old = bars[2]!.value + bars[3]!.value;
  return old > 0 ? `${money(old)} has been owed for over 30 days (${pct(old, total)}% of what you're owed). Ask for these first.` : `All ${money(total)} owed to you is under 30 days old. Collect before it gets old.`;
}
export function compareInsight(cur: Totals, prev: Totals): string {
  if (!prev.revenue && !prev.spend) return 'Not enough history yet to compare.';
  if (!prev.revenue) return `Sales this period: ${money(cur.revenue)}. Last period had none.`;
  const ch = Math.round(((cur.revenue - prev.revenue) / prev.revenue) * 100);
  return `Sales are ${ch >= 0 ? 'up' : 'down'} ${Math.abs(ch)}% on the period before (${money(cur.revenue)} vs ${money(prev.revenue)}).`;
}
