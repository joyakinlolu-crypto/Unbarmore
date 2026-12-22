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
    expect(cashTrendInsight(c, trend(rows, new Date('2026-11-22T23:00:00Z'), 1), true)).toMatch(/up to ₦[\d,]+, but could be as low as ₦[\d,]+ because a few items have no cost price yet/);
  });
});

import { profitCardTexts } from '@/lib/profit';
describe('the Overview profit card, in plain words', () => {
  // The owner's own screen: ₦6,137,500 sold, ₦627,500 received, items cost ₦3,005,000, running costs ₦6,000, a few items without a cost price.
  const acenook = { revenue_ngn: '6137500', cash_in_ngn: '627500', debt_collected_ngn: '0', expenses_ngn: '6000', restock_ngn: '0', cogs_ngn: '3005000', unpriced_revenue_ngn: '125500' };
  it('one headline figure, the range in a sentence, and the paid-part rule explained (no "between … and …" inside the number, no confusing % of sales)', () => {
    const t = profitCardTexts(profitFromRow(acenook));
    expect(t.value).toMatch(/^up to ₦31\d,\d{3}$/); expect(t.value).not.toContain('between');
    expect(t.sub).toContain('Could be as low as ₦301,'); expect(t.sub).toContain('no cost price yet'); expect(t.sub).toContain('₦627,500 you have received so far'); expect(t.sub).not.toContain('%');
  });
  it('the cost card shows the cost of the part you were paid for, so received − cost − running costs = the profit shown', () => {
    const v = profitFromRow(acenook), t = profitCardTexts(v);
    expect(t.cost).toBeLessThan(v.cogs); expect(t.costSub).toBe('cost of the part you have been paid for');
    expect(v.paid - t.cost - v.running).toBe(v.profitInHand);
  });
  it('fully paid: the whole cost, no paid-part sentence, and the margin as before', () => {
    const v = profitFromRow({ ...acenook, cash_in_ngn: '6137500', unpriced_revenue_ngn: '0' }), t = profitCardTexts(v);
    expect(t.cost).toBe(3_005_000); expect(t.costSub).toBe('what the items cost you'); expect(t.sub).toMatch(/% of sales$/); expect(t.sub).not.toContain('received so far');
  });
  it('costs not known: "Not yet" and what to do; no profit figure', () => {
    const t = profitCardTexts(profitFromRow({ ...acenook, unpriced_revenue_ngn: '3000000' }));
    expect(t.value).toBe('Not yet'); expect(t.sub).toBe('Add the cost price of what you sell');
  });
});

describe('the Today strip and the Charts sentence say it the same plain way as the profit card', () => {
  it('"up to X, could be as low as Y": no "between … and …" anywhere in the app\'s own profit wording', async () => {
    const { profitPhrase, profitFromRow } = await import('@/lib/profit');
    const v = profitFromRow({ revenue_ngn: '1000000', cash_in_ngn: '1000000', expenses_ngn: '100000', restock_ngn: '0', net_profit_ngn: '0', cogs_ngn: '600000', unpriced_revenue_ngn: '20000', gross_profit_ngn: '0', debt_collected_ngn: '0', tx_count: 5 } as never);
    const p = profitPhrase(v); expect(p).toMatch(/^up to ₦[\d,]+, could be as low as ₦[\d,]+$/); expect(p).not.toContain('between');
  });
});
