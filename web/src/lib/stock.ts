export interface StockRow { id: string; name: string; sku_code: string; cost_price_ngn: number; selling_price_ngn: number; stock_qty: number; last_sold_at: string | null }
export type StockState = 'out' | 'low' | 'slow' | 'ok';

export const LOW_QTY = 3;     // "running low" at 3 or fewer
export const SLOW_DAYS = 21;  // matches the bot's dead-stock rule (unsold 21+ days)

export function stockState(p: StockRow, now = Date.now()): StockState {
  if (p.stock_qty <= 0) return 'out';
  if (p.stock_qty <= LOW_QTY) return 'low';
  const days = p.last_sold_at ? (now - new Date(p.last_sold_at).getTime()) / 86_400_000 : 0;
  return days >= SLOW_DAYS ? 'slow' : 'ok';
}

const ORDER: Record<StockState, number> = { out: 0, low: 1, slow: 2, ok: 3 };

/** Needs-attention first, then biggest money tied up. */
export function sortStock(rows: StockRow[], now = Date.now()): StockRow[] {
  return [...rows].sort((a, b) => ORDER[stockState(a, now)] - ORDER[stockState(b, now)]
    || b.stock_qty * b.cost_price_ngn - a.stock_qty * a.cost_price_ngn);
}

/** Money sitting on the shelf (at cost) and how much of it is not moving. */
export function stockSummary(rows: StockRow[], now = Date.now()) {
  let tied = 0, slowValue = 0, out = 0, low = 0, slow = 0;
  for (const p of rows) {
    const s = stockState(p, now);
    const v = Math.max(0, p.stock_qty) * p.cost_price_ngn;
    tied += v;
    if (s === 'out') out++; else if (s === 'low') low++; else if (s === 'slow') { slow++; slowValue += v; }
  }
  return { tied, slowValue, out, low, slow };
}

/** Profit per item as % of price; null when no price is set. Negative = selling below cost. */
export const marginPct = (p: Pick<StockRow, 'cost_price_ngn' | 'selling_price_ngn'>) =>
  p.selling_price_ngn > 0 ? Math.round(((p.selling_price_ngn - p.cost_price_ngn) / p.selling_price_ngn) * 100) : null;
