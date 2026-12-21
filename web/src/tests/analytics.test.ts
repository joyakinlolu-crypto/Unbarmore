import { describe, expect, it } from 'vitest';
import {
  agingInsight, cashCompareInsight, cashSummary, cashTotals, customerInsight, productInsight, cashTrendInsight, compareInsight, debtAging, expenseBreakdown, paymentInsight, paymentMix, stockHealth, topCustomers, topProducts, totals, trend, trendInsight, watDay, weekdayInsight, weekdays, type Tx,
} from '@/lib/analytics';

const DAY = 86_400_000;
// 2026-11-23 is a Monday (Lagos). Noon WAT = 11:00 UTC.
const at = (day: string) => `${day}T11:00:00Z`;
let id = 0;
const tx = (o: Partial<Tx> & { day: string }): Tx => ({
  tx_type: 'sale', category: null, description: '1 × Lace', total_amount_ngn: 10000, amount_paid_ngn: 10000, payment_method: 'cash', transaction_date: at(o.day), customers: null, products: { name: 'Lace' }, ...o,
}) as Tx;

const rows: Tx[] = [
  tx({ day: '2026-11-23', quantity: 2, unit_cost_ngn: 15000, total_amount_ngn: 50000, amount_paid_ngn: 30000, payment_method: 'transfer', customers: { name: 'Mama Tunde' } }),   // Mon, 20k on credit, cost 30k
  tx({ day: '2026-11-23', quantity: 1, unit_cost_ngn: 12000, total_amount_ngn: 20000, amount_paid_ngn: 20000, products: { name: 'Gele' }, customers: { name: 'Bisi' } }),       // cost 12k
  tx({ day: '2026-11-28', quantity: 5, unit_cost_ngn: 8000, total_amount_ngn: 100000, amount_paid_ngn: 100000, payment_method: 'pos', customers: { name: 'Mama Tunde' } }),      // Sat, cost 40k
  tx({ day: '2026-11-24', tx_type: 'expense', category: 'Fuel/Diesel', total_amount_ngn: 15000, amount_paid_ngn: 15000, products: null }),
  tx({ day: '2026-11-24', tx_type: 'restock', total_amount_ngn: 40000, amount_paid_ngn: 40000, products: { name: 'Lace' } }),
  tx({ day: '2026-11-25', tx_type: 'debt_repayment', total_amount_ngn: 12000, amount_paid_ngn: 12000, payment_method: 'cash', products: null, customers: { name: 'Femi' } }),
];

describe('analytics', () => {
  it('TRUE profit = sales − cost of goods sold − running costs; stock bought is NOT a cost; old-debt payments are not sales', () => {
    expect(totals(rows)).toEqual({ revenue: 170000, cogs: 82000, running: 15000, stockBought: 40000, spend: 97000, profit: 73000, unpriced: 0 });
  });
  it('selling stock bought earlier is not 100% profit, and buying stock is not a loss', () => {
    const sale = tx({ day: '2026-11-23', quantity: 10, unit_cost_ngn: 15000, total_amount_ngn: 200000, amount_paid_ngn: 200000 });
    const buy = tx({ day: '2026-11-24', tx_type: 'restock', total_amount_ngn: 700000, amount_paid_ngn: 700000, products: null });
    expect(totals([sale]).profit).toBe(50000);            // was 200000 before the fix
    expect(totals([sale, buy]).profit).toBe(50000);       // was −500000 before the fix
  });
  it('sales with no cost price are flagged: profit is "at most" and the gap is reported', () => {
    const t = totals([tx({ day: '2026-11-23', total_amount_ngn: 30000, amount_paid_ngn: 30000 }), tx({ day: '2026-11-23', quantity: 1, unit_cost_ngn: 10000, total_amount_ngn: 20000, amount_paid_ngn: 20000 })]);
    expect(t).toMatchObject({ revenue: 50000, cogs: 10000, unpriced: 30000, profit: 40000 });
    expect(trendInsight(t, trend([], new Date('2026-11-22T23:00:00Z'), 1), true)).toContain('Up to');
  });
  it('trend: one point per Lagos day, empty days kept, profit per day', () => {
    const pts = trend(rows, new Date('2026-11-22T23:00:00Z'), 7); // starts Mon 23 Nov WAT
    expect(pts).toHaveLength(7);
    // MONEY RECEIVED per day: Monday 30k + 20k paid (20k of the 50k sale is still owed), Wednesday 12k old debt paid, Saturday 100k
    expect(pts.map((p) => p.revenue)).toEqual([50000, 0, 12000, 0, 0, 100000, 0]);
    expect(pts[0]).toMatchObject({ spend: 30000, profit: 20000 });    // Monday: cost of what was PAID for (30k×30/50 = 18k, + 12k)
    expect(pts[1]).toMatchObject({ spend: 15000, profit: -15000 });   // Tuesday: only the fuel; the 40k stock purchase is not a cost
    expect(pts[2]).toMatchObject({ profit: 0 });                      // an old debt paid is money in, not profit
  });
  it('trend: long ranges are grouped weekly', () => {
    expect(trend(rows, new Date('2026-09-01T00:00:00Z'), 90)).toHaveLength(13);
  });
  it('a late-evening sale counts on the Lagos day, not the UTC day', () => {
    expect(watDay('2026-11-23T23:30:00Z')).toBe('2026-11-24');
  });
  it('top products and customers rank by MONEY RECEIVED, not money promised, and say what is still owed', () => {
    expect(topProducts(rows)).toEqual([{ label: 'Lace', value: 130000, sub: '2 sales · ₦20,000 still owed' }, { label: 'Gele', value: 20000, sub: '1 sale' }]);
    expect(topCustomers(rows).map((b) => [b.label, b.value])).toEqual([['Mama Tunde', 130000], ['Bisi', 20000], ['Femi', 12000]]);   // Femi: an old debt he paid
  });
  it('weekdays: Monday-first, and the insight names the best and slowest day', () => {
    const w = weekdays(rows);
    expect(w.map((b) => b.label)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(w[0]!.value).toBe(50000); expect(w[2]!.value).toBe(12000); expect(w[5]!.value).toBe(100000);     // money received: Monday 30k + 20k paid, an old debt paid on Wednesday, Saturday 100k
    expect(weekdayInsight(w)).toContain('Saturday is your strongest day (₦100,000 received, 62% of the money)');
  });
  it('payment mix: money received by method, plus new sales still on credit', () => {
    const mix = Object.fromEntries(paymentMix(rows).map((s) => [s.label, s.value]));
    expect(mix).toEqual({ Cash: 32000 + 0, Transfer: 30000, POS: 100000, 'Still on credit': 20000 });
    expect(paymentInsight(paymentMix(rows))).toContain('₦20,000 of new sales went out on credit');
  });
  it('expense breakdown separates stock bought from running costs', () => {
    expect(expenseBreakdown(rows).map((b) => [b.label, b.value])).toEqual([['Stock bought (not a cost)', 40000], ['Fuel/Diesel', 15000]]);
  });
  it('debt aging buckets by days owed and flags the old money', () => {
    const now = new Date('2026-11-24T12:00:00Z').getTime();
    const b = debtAging([
      { name: 'A', outstanding_debt_ngn: 5000, debt_since: new Date(now - 3 * DAY).toISOString() },
      { name: 'B', outstanding_debt_ngn: 7000, debt_since: new Date(now - 20 * DAY).toISOString() },
      { name: 'C', outstanding_debt_ngn: 9000, debt_since: new Date(now - 45 * DAY).toISOString() },
      { name: 'D', outstanding_debt_ngn: 1000, debt_since: new Date(now - 90 * DAY).toISOString() },
      { name: 'E', outstanding_debt_ngn: 500, debt_since: null },
    ], now);
    expect(b.map((x) => x.value)).toEqual([5500, 7000, 9000, 1000]);
    expect(agingInsight(b)).toContain('₦10,000 has been owed for over 30 days');
  });
  it('compare insight: up/down against the period before, and no history yet', () => {
    const T = (revenue: number) => ({ revenue, cogs: 0, running: 0, stockBought: 0, spend: 0, profit: 0, unpriced: 0 });
    expect(compareInsight(T(150), T(100))).toContain('up 50%');
    expect(compareInsight(T(50), T(100))).toContain('down 50%');
    expect(compareInsight(T(50), T(0))).toContain('Not enough history');
  });
  it('stock health: out, nearly out, and cash tied up in stock that has not sold in 3 weeks', () => {
    const now = Date.now();
    const h = stockHealth([
      { name: 'Gele', stock_qty: 0, cost_price_ngn: 3000, last_sold_at: new Date(now - DAY).toISOString() },
      { name: 'Ankara', stock_qty: 2, cost_price_ngn: 4000, last_sold_at: new Date(now - DAY).toISOString() },
      { name: 'Old lace', stock_qty: 10, cost_price_ngn: 5000, last_sold_at: new Date(now - 40 * DAY).toISOString() },
    ], now);
    expect(h).toEqual({ out: ['Gele'], low: ['Ankara (2 left)'], deadCount: 1, deadValue: 50000 });
  });
  it('empty data never throws', () => {
    expect(totals([])).toEqual({ revenue: 0, cogs: 0, running: 0, stockBought: 0, spend: 0, profit: 0, unpriced: 0 });
    expect(weekdayInsight(weekdays([]))).toContain('No money received');
    expect(paymentMix([])).toEqual([]);
  });
});


describe('money in hand: the ₦6,000,000 land sale with ₦500,000 paid', () => {
  const land: Tx[] = [tx({ day: '2026-11-23', quantity: 1, unit_cost_ngn: 4_000_000, total_amount_ngn: 6_000_000, amount_paid_ngn: 500_000, description: '1 × Land' })];
  it('counts what came in, shows the rest as owed, and profit on the paid part only', () => {
    const c = cashTotals(land);
    expect(c).toMatchObject({ sold: 6_000_000, received: 500_000, owed: 5_500_000, profit: 166_667 });
    expect(trend(land, new Date('2026-11-22T23:00:00Z'), 1)[0]).toMatchObject({ revenue: 500_000, profit: 166_667 });
  });
  it('the sentence says so in plain words', () => {
    const s = cashTrendInsight(cashTotals(land), trend(land, new Date('2026-11-22T23:00:00Z'), 1), true);
    expect(s).toContain('You received ₦500,000');
    expect(s).toContain('₦5,500,000 of the ₦6,000,000 you sold is still owed');
    expect(s).toContain('Profit so far');
  });
  it('the best-of charts count only the ₦500,000 that was paid, and say ₦5,500,000 is still owed (never the ₦6,000,000 promised)', () => {
    expect(topProducts(land)[0]).toMatchObject({ label: 'Lace', value: 500_000, sub: '1 sale · ₦5,500,000 still owed' });
    expect(topCustomers([{ ...land[0]!, customers: { name: 'Ibrahim' } }])[0]).toMatchObject({ label: 'Ibrahim', value: 500_000, sub: '1 sale · ₦5,500,000 still owed' });
    expect(productInsight(topProducts(land), 500_000)).toContain('₦500,000 of the ₦500,000 you received'); expect(productInsight(topProducts(land), 500_000)).not.toContain('6,000,000');
    expect(customerInsight(topCustomers([{ ...land[0]!, customers: { name: 'Ibrahim' } }]), 500_000)).toContain('has paid you ₦500,000');
  });
  it('a product or customer that has paid nothing yet is not called a best seller or best customer', () => {
    const unpaid = [{ ...land[0]!, amount_paid_ngn: 0, customers: { name: 'Ibrahim' } }];
    expect(productInsight(topProducts(unpaid), 0)).toContain('Nothing has been paid for yet'); expect(customerInsight(topCustomers(unpaid), 0)).toContain('Nobody has paid yet');
  });
  it('the card is a short list that adds up: received, still owed, cost of what was paid for, running costs, profit with its meaning', () => {
    const t = [{ ...land[0]!, amount_paid_ngn: 500_000 }, tx({ day: '2026-11-23', tx_type: 'expense', category: 'Fuel/Diesel', total_amount_ngn: 6000, amount_paid_ngn: 6000, products: null })];
    const rowsOf = cashSummary(cashTotals(t), trend(t, new Date('2026-11-22T23:00:00Z'), 1), true);
    expect(rowsOf.map((r) => r.label)).toEqual(['Money received', 'Still owed to you', 'Cost of the goods you were paid for', 'Running costs', 'Profit so far', 'Best day']);
    const v = Object.fromEntries(rowsOf.map((r) => [r.label, r.value]));
    expect(v['Money received']).toBe('₦500,000'); expect(v['Still owed to you']).toBe('₦5,500,000'); expect(v['Cost of the goods you were paid for']).toBe('₦333,333'); expect(v['Running costs']).toBe('₦6,000'); expect(v['Profit so far']).toBe('₦160,667');
    expect(500_000 - 333_333 - 6_000).toBe(160_667);
    expect(rowsOf.find((r) => r.label === 'Still owed to you')!.note).toContain('not counted until it is paid');
  });
  it('some sales without a cost price: the profit says "up to" and the note says how low it could be and why', () => {
    const t = [tx({ day: '2026-11-23', total_amount_ngn: 1_000_000, amount_paid_ngn: 1_000_000, quantity: 1, unit_cost_ngn: 600_000 }), tx({ day: '2026-11-23', total_amount_ngn: 20_000, amount_paid_ngn: 20_000, unit_cost_ngn: null as never })];
    const profit = cashSummary(cashTotals(t), trend(t, new Date('2026-11-22T23:00:00Z'), 1), true).find((r) => r.label === 'Profit')!;
    expect(profit.value).toMatch(/^up to ₦/); expect(profit.note).toContain('Could be as low as'); expect(profit.note).toContain('no cost price yet');
  });
  it('costs missing for most sales: no profit figure, and the reminder to add costs', () => {
    const t = [tx({ day: '2026-11-23', total_amount_ngn: 100_000, amount_paid_ngn: 100_000, unit_cost_ngn: null as never })];
    const profit = cashSummary(cashTotals(t), trend(t, new Date('2026-11-22T23:00:00Z'), 1), true).find((r) => r.label === 'Profit')!;
    expect(profit.value).toBe('Not yet'); expect(profit.note).toContain('cost price');
  });
  it('an empty period has no summary rows', () => { expect(cashSummary(cashTotals([]), [], true)).toEqual([]); });
  it('comparison speaks of money received', () => {
    expect(cashCompareInsight(cashTotals(land), cashTotals([tx({ day: '2026-11-10', total_amount_ngn: 250_000, amount_paid_ngn: 250_000 })]))).toContain('up 100%');
  });
  it('nothing owed: reads like before', () => {
    const c = cashTotals([tx({ day: '2026-11-23', quantity: 1, unit_cost_ngn: 4000, total_amount_ngn: 10000, amount_paid_ngn: 10000 })]);
    expect(c.owed).toBe(0); expect(c.profit).toBe(6000);
  });
});
