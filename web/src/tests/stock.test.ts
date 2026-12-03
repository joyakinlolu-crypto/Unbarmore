import { describe, expect, it } from 'vitest';
import { marginPct, sortStock, stockState, stockSummary, type StockRow } from '@/lib/stock';

const NOW = Date.parse('2026-12-03T12:00:00Z');
const day = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
const row = (o: Partial<StockRow>): StockRow => ({ id: 'x', name: 'Lace', sku_code: 'UNB-1', cost_price_ngn: 1000, selling_price_ngn: 1500, stock_qty: 10, last_sold_at: day(1), ...o });

describe('stockState', () => {
  it('flags zero and negative stock as out', () => {
    expect(stockState(row({ stock_qty: 0 }), NOW)).toBe('out');
    expect(stockState(row({ stock_qty: -2 }), NOW)).toBe('out');
  });
  it('low at 3 or fewer, ok at 4', () => {
    expect(stockState(row({ stock_qty: 3 }), NOW)).toBe('low');
    expect(stockState(row({ stock_qty: 4 }), NOW)).toBe('ok');
  });
  it('slow only at 21+ days unsold, and out/low win over slow', () => {
    expect(stockState(row({ last_sold_at: day(20) }), NOW)).toBe('ok');
    expect(stockState(row({ last_sold_at: day(21) }), NOW)).toBe('slow');
    expect(stockState(row({ last_sold_at: day(60), stock_qty: 2 }), NOW)).toBe('low');
  });
});

describe('sortStock + stockSummary', () => {
  const rows = [
    row({ id: 'ok-big', stock_qty: 50 }),
    row({ id: 'slow', last_sold_at: day(30), stock_qty: 10 }),
    row({ id: 'low', stock_qty: 2 }),
    row({ id: 'out', stock_qty: 0 }),
    row({ id: 'ok-small', stock_qty: 5 }),
  ];
  it('puts out, low, slow first then biggest money first', () => {
    expect(sortStock(rows, NOW).map((r) => r.id)).toEqual(['out', 'low', 'slow', 'ok-big', 'ok-small']);
  });
  it('adds up money at cost, counts states, and slow value', () => {
    const s = stockSummary(rows, NOW);
    expect(s).toEqual({ tied: (50 + 10 + 2 + 0 + 5) * 1000, slowValue: 10_000, out: 1, low: 1, slow: 1 });
  });
  it('ignores negative stock when adding money', () => {
    expect(stockSummary([row({ stock_qty: -5 })], NOW).tied).toBe(0);
  });
});

describe('marginPct', () => {
  it('works out profit % of price, negative when below cost, null with no price', () => {
    expect(marginPct({ cost_price_ngn: 1000, selling_price_ngn: 1500 })).toBe(33);
    expect(marginPct({ cost_price_ngn: 2000, selling_price_ngn: 1500 })).toBe(-33);
    expect(marginPct({ cost_price_ngn: 1000, selling_price_ngn: 0 })).toBeNull();
  });
});
