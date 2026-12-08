import { describe, expect, it } from 'vitest';
import { profitStatusFor, dayLine, incompleteNote, profitBlock, profitPhrase, profitSegment, profitStatus, profitView } from '../lib/profit.js';

const sum = (o: Record<string, number | undefined> = {}) => ({ revenue_ngn: 200000, expenses_ngn: 10000, restock_ngn: 0, net_profit_ngn: 0, cash_in_ngn: 200000, ...o }) as never;

describe('profit = sales − cost of goods sold − running costs', () => {
  it('selling 10 lace at ₦20k that cost ₦15k, with ₦10k rent: profit ₦40k (it used to say ₦190k)', () => {
    const v = profitView(sum({ cogs_ngn: 150000, unpriced_revenue_ngn: 0 }));
    expect(v).toMatchObject({ basis: 'true', revenue: 200000, cogs: 150000, running: 10000, profit: 40000, incomplete: false });
  });
  it('buying ₦700k of stock does not turn a good week into a loss', () => {
    const v = profitView(sum({ cogs_ngn: 150000, unpriced_revenue_ngn: 0, restock_ngn: 700000 }));
    expect(v.profit).toBe(40000);
    expect(v.stockBought).toBe(700000);
  });
  it('a SMALL gap (unpriced sales ≤ 5% of sales value AND ≤ 25% of the profit): "up to", with the range', () => {
    const v = profitView(sum({ cogs_ngn: 60000, unpriced_revenue_ngn: 10000 }));   // 10k of 200k = 5%; profit 130k, 10k ≤ 32.5k
    expect(v.incomplete).toBe(true);
    expect(profitStatus(v)).toBe('partial');
    expect(profitPhrase(v)).toBe('up to ₦130,000 (between ₦120,000 and ₦130,000)');
    expect(incompleteNote(v)).toContain('₦10,000 of your sales have no cost price yet');
    expect(incompleteNote(profitView(sum({ cogs_ngn: 1, unpriced_revenue_ngn: 0 })))).toBeNull();
  });
  it('OVER the limits: NO profit figure anywhere, only what is missing and what to do', () => {
    const s = sum({ cogs_ngn: 60000, unpriced_revenue_ngn: 100000 });               // 50% of sales have no cost
    const v = profitView(s);
    expect(profitStatus(v)).toBe('unknown');
    expect(profitStatus(profitView(sum({ cogs_ngn: 60000, unpriced_revenue_ngn: 10001 })))).toBe('unknown');   // just over 5% of sales
    for (const text of [dayLine(s), profitBlock('X', s).join('\n'), profitSegment(v)]) {
      expect(text).toMatch(/can't calculate/i);
      expect(text).toMatch(/lace costs me 15k|cost price|goods cost/i);
      expect(text).not.toMatch(/up to ₦|Profit \*|Profit: ₦|Profit so far/);
    }
    expect(incompleteNote(v)).toBeNull();                                           // one clear message, not two
  });
  it('costs known for every sale: the figure is exact and unchanged', () => {
    const v = profitView(sum({ cogs_ngn: 60000, unpriced_revenue_ngn: 0 }));
    expect(profitStatus(v)).toBe('exact');
    expect(dayLine(sum({ cogs_ngn: 60000, unpriced_revenue_ngn: 0 }))).toContain('Profit *₦');
  });
  it('before the database upgrade it says money in minus money out (as recorded), never "profit" and never a balance', () => {
    const v = profitView(sum({ restock_ngn: 50000 }));            // no cogs_ngn → old database
    expect(v.basis).toBe('cash');
    expect(v.profit).toBe(140000);                                 // 200k − 10k − 50k
    expect(dayLine(sum({ restock_ngn: 50000 }))).toContain('Money in minus money out (as recorded)');
    expect(dayLine(sum({ restock_ngn: 50000 }))).toContain('This is not your bank or cash balance.');
    expect(dayLine(sum({ restock_ngn: 50000 }))).not.toMatch(/Profit|Cash left/);
    expect(profitBlock('X', sum()).join('\n')).toMatch(/cannot show profit/);
  });
  it('the day line and the full block say the same thing', () => {
    const s = sum({ cogs_ngn: 150000, unpriced_revenue_ngn: 0, restock_ngn: 90000 });
    // Buying stock IS money out (₦90,000 + ₦10,000 running costs), shown immediately; profit only counts it once the goods are sold.
    expect(dayLine(s)).toBe('📊 Today: Sales ₦200,000 · Spent ₦100,000 · Profit *₦40,000*');
    const block = profitBlock('Ada Shop: this week', s).join('\n');
    expect(block).toContain('Cost of what you sold: ₦150,000');
    expect(block).toContain('*Profit: ₦40,000*');
    expect(block).toContain('Money spent: ₦100,000');
    expect(block).toContain('Stock you bought: ₦90,000');
    expect(block).toContain('Running costs (transport, food, fuel, rent…): ₦10,000');
    expect(block).toContain('only becomes a cost when you sell it');
  });

  it('money in minus money out = money received − money spent (running costs AND stock bought), and says it is not a balance', () => {
    const block = profitBlock('Today', { ...sum({ cogs_ngn: 0, unpriced_revenue_ngn: 94000, restock_ngn: 15550, expenses_ngn: 1600 }), cash_in_ngn: 94000 }).join('\n');
    expect(block).toContain('Money spent: ₦17,150');
    expect(block).toContain('*Money in minus money out (as recorded): ₦76,850*');
    expect(block).toContain('This is not your bank or cash balance.');
    expect(block).not.toContain('Cash left');
  });
});


describe('the approved profit rule, by the VALUE of sales (the examples we agreed)', () => {
  // [name, sales R, unpriced U, known cost, running costs, expected]
  const cases: [string, number, number, number, number, 'exact' | 'partial' | 'unknown'][] = [
    ['A. small gap, healthy margin', 1_000_000, 40_000, 570_000, 100_000, 'partial'],      // 4% of sales, 12% of profit
    ['B. ONE big unpriced sale (9% of sales)', 10_000_000, 900_000, 7_800_000, 600_000, 'unknown'],
    ['C. thin margin, small gap (4% of sales, 53% of profit)', 2_000_000, 80_000, 1_700_000, 150_000, 'unknown'],
    ['D. small gap, small effect', 500_000, 20_000, 300_000, 50_000, 'partial'],
    ['E. ₦6M land among ₦46M of sales', 46_000_000, 6_000_000, 30_000_000, 2_000_000, 'unknown'],
    ['F. every sale has a cost', 1_000_000, 0, 600_000, 100_000, 'exact'],
    ['G. ₦6M land, no cost at all', 6_000_000, 6_000_000, 0, 0, 'unknown'],
  ];
  for (const [name, R, U, cogs, run, want] of cases) {
    it(name, () => {
      const v = profitView({ revenue_ngn: R, expenses_ngn: run, restock_ngn: 0, net_profit_ngn: 0, cash_in_ngn: R, debt_collected_ngn: 0, cogs_ngn: cogs, unpriced_revenue_ngn: U } as never);
      expect(profitStatus(v)).toBe(want);
      if (want === 'partial') expect(profitPhrase(v)).toMatch(/^up to ₦[\d,]+ \(between ₦[\d,]+ and ₦[\d,]+\)$/);
      if (want === 'unknown') expect(dayLine(sum({ revenue_ngn: R, cash_in_ngn: R, expenses_ngn: run, cogs_ngn: cogs, unpriced_revenue_ngn: U }))).toMatch(/can't calculate/i);
    });
  }
  it('it is the VALUE that counts, not how many sales: one big unpriced sale hides profit, many tiny ones do not', () => {
    expect(profitStatusFor(1_000_000, 900_000, 10_000_000)).toBe('unknown');   // one ₦900k sale among ₦10M
    expect(profitStatusFor(1_000_000, 40_000, 10_000_000)).toBe('partial');    // forty ₦1k sales: same count of "missing", tiny value
  });
  it('the edges: exactly 5% of sales and exactly 25% of profit are allowed; a loss never gets a range', () => {
    expect(profitStatusFor(200_000, 50_000, 1_000_000)).toBe('partial');
    expect(profitStatusFor(200_000, 50_001, 1_000_000)).toBe('unknown');
    expect(profitStatusFor(100_000, 25_000, 10_000_000)).toBe('partial');
    expect(profitStatusFor(100_000, 25_001, 10_000_000)).toBe('unknown');
    expect(profitStatusFor(-5_000, 1_000, 10_000_000)).toBe('unknown');
    expect(profitStatusFor(0, 0, 0)).toBe('exact');
  });
});
