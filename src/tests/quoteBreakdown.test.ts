import { describe, expect, it } from 'vitest';
import { lineNets, quoteBreakdown, validEmail } from '../lib/quote.js';

const L = (item: string, qty: number, unit: number) => ({ item, qty, unit });
describe('invoice money', () => {
  it('items − discount + delivery, then VAT on all of that', () => {
    expect(quoteBreakdown([L('Lace', 2, 50_000), L('Gele', 1, 5_000)], 2_000, 5_000, 7.5)).toEqual({ subtotal: 105_000, discount: 5_000, delivery: 2_000, vatPercent: 7.5, vat: 7_650, total: 109_650 });
  });
  it('no discount and no VAT: just the items and delivery, as always', () => {
    expect(quoteBreakdown([L('Lace', 1, 10_000)], 500)).toMatchObject({ discount: 0, vat: 0, total: 10_500 });
  });
  it('a discount never goes below zero money, VAT is held between 0 and 100, and amounts are whole naira', () => {
    expect(quoteBreakdown([L('Lace', 1, 10_000)], 0, 99_999, 0)).toMatchObject({ discount: 10_000, total: 0 });
    expect(quoteBreakdown([L('Lace', 1, 100)], 0, 0, 250)).toMatchObject({ vatPercent: 100, vat: 100 });
    expect(quoteBreakdown([L('Lace', 3, 333)], 0, 0, 7.5)).toMatchObject({ vat: 75, total: 1_074 });   // 999 × 7.5% = 74.925 → 75
    expect(quoteBreakdown([L('Lace', 1, 100)], 0, -5, -3)).toMatchObject({ discount: 0, vatPercent: 0, vat: 0 });
  });
  it('the discount is spread over the lines in proportion and always adds up, whatever the rounding', () => {
    const lines = [L('A', 1, 3_333), L('B', 1, 3_333), L('C', 1, 3_334)];
    for (const off of [0, 1, 100, 1_000, 9_999]) { const nets = lineNets(lines, off); expect(nets.reduce((a, b) => a + b, 0)).toBe(10_000 - off); expect(nets.every((n) => n >= 0)).toBe(true); }
    expect(lineNets([L('A', 1, 100), L('B', 1, 300)], 40)).toEqual([90, 270]);
  });
  it('an email must look like one', () => {
    for (const ok of ['ada@example.com', 'a.b+c@mail.co.ng']) expect(validEmail(ok)).toBe(true);
    for (const bad of ['ada', 'ada@', '@x.com', 'ada@x', 'a b@x.com', 'a'.repeat(120) + '@x.com']) expect(validEmail(bad), bad).toBe(false);
  });
});
