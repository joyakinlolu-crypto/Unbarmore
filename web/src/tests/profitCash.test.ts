import { describe, expect, it } from 'vitest';
import { profitFromRow, profitLabel, profitPhrase } from '@/lib/profit';

describe('web profit counts money received', () => {
  const row = { revenue_ngn: '6000000', cash_in_ngn: '500000', debt_collected_ngn: '0', expenses_ngn: '0', restock_ngn: '0', cogs_ngn: '4000000', unpriced_revenue_ngn: '0' };
  it('land sale: ₦500k in of ₦6M sold', () => {
    const v = profitFromRow(row);
    expect(v.inHand).toBe(500_000); expect(v.owed).toBe(5_500_000);
    expect(profitLabel(v)).toBe('Profit so far'); expect(profitPhrase(v)).toBe('₦166,667');
  });
  it('fully paid reads as before', () => {
    const v = profitFromRow({ ...row, cash_in_ngn: '6000000' });
    expect(profitLabel(v)).toBe('Profit'); expect(profitPhrase(v)).toBe('₦2,000,000');
  });
});

import { profitStatus, MISSING_COSTS_SENTENCE } from '@/lib/profit';
import { cashProfitStatus, cashTotals, cashTrendInsight, trend, type Tx } from '@/lib/analytics';

describe('web: when may a profit figure be shown (same rule as the bot)', () => {
  const row = (unpriced: string) => ({ revenue_ngn: '1000000', cash_in_ngn: '1000000', debt_collected_ngn: '0', expenses_ngn: '0', restock_ngn: '0', cogs_ngn: '400000', unpriced_revenue_ngn: unpriced });
  it('every sale has a cost → exact; a small gap (5% of sales and 25% of profit) → partial ("up to" + range); more → unknown (no figure)', () => {
    expect(profitStatus(profitFromRow(row('0')))).toBe('exact');
    expect(profitStatus(profitFromRow(row('50000')))).toBe('partial');
    expect(profitStatus(profitFromRow(row('50001')))).toBe('unknown');
    expect(profitStatus(profitFromRow({ revenue_ngn: '5', expenses_ngn: '0', restock_ngn: '0' }))).toBe('cash');      // an old database never calls it profit
  });
  it('charts: no cost prices → the sentence replaces the profit, the money received stays', () => {
    const land: Tx[] = [{ tx_type: 'sale', category: null, description: '1 × Land', quantity: 1, total_amount_ngn: 6_000_000, amount_paid_ngn: 500_000, payment_method: 'transfer', transaction_date: '2026-11-23T11:00:00Z', customers: null, products: null }];
    const c = cashTotals(land);
    expect(cashProfitStatus(c)).toBe('unknown');
    const s = cashTrendInsight(c, trend(land, new Date('2026-11-22T23:00:00Z'), 1), true);
    expect(s).toContain('You received ₦500,000');
    expect(s).toContain(MISSING_COSTS_SENTENCE);
    expect(s).not.toMatch(/Profit so far|You made|up to/i);
  });
});

describe('charts: the approved rule on the money line', () => {
  const sale = (total: number, cost: number | null): Tx => ({ tx_type: 'sale', category: null, description: '1 × X', quantity: 1, unit_cost_ngn: cost, total_amount_ngn: total, amount_paid_ngn: total, payment_method: 'cash', transaction_date: '2026-11-23T11:00:00Z', customers: null, products: null });
  it('one big sale without a cost among many priced ones: no profit figure (the value counts, not the count)', () => {
    const rows = [sale(9_100_000, 7_800_000), sale(900_000, null)];            // 9% of sales, 56% of profit
    expect(cashProfitStatus(cashTotals(rows))).toBe('unknown');
  });
  it('a small unpriced sale: "up to" with the range', () => {
    const rows = [sale(9_700_000, 6_000_000), sale(300_000, null)];            // 3% of sales, 8% of profit
    const c = cashTotals(rows);
    expect(cashProfitStatus(c)).toBe('partial');
    expect(cashTrendInsight(c, trend(rows, new Date('2026-11-22T23:00:00Z'), 1), true)).toMatch(/up to ₦[\d,]+ \(between ₦[\d,]+ and ₦[\d,]+\)/);
  });
});
