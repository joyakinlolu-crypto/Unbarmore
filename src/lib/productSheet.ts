import type { Table } from './tabular.js';

/**
 * A product list in a spreadsheet: a header row naming the columns (any order, many spellings) and one product per row.
 * Prices and costs may be written ₦15,000 / 15000 / 15k / "NGN 15,000"; a quantity may carry a unit ("20 bags").
 */
const NAME_H = /^(?:product|item|goods|stock|article)?\s*(?:name|description|title)$|^(?:product|item|goods|article)s?$/i;
const PRICE_H = /selling|sell\s*price|sales?\s*price|\bsp\b|retail|^price$|unit\s*price|^amount$|^rate$/i;
const COST_H = /cost|buying|purchase|\bcp\b|wholesale|landing/i;
const QTY_H = /^qty$|quantity|^stock$|in\s*stock|stock\s*(?:qty|level|count|left|on\s*hand)|opening|\bunits?\b|^count$|available|on\s*hand|^balance$/i;

export interface ProductRead {
  items: { name: string; quantity?: number; cost_price_ngn?: number; selling_price_ngn?: number }[];
  rows: number;
  noName: number;
  unreadable: number;        // a price/cost/quantity cell that had something in it but was not a number
  costAbovePrice: number;
}

/** Is this table a product list (a header with price / cost / quantity / stock words) rather than a customer list? */
export function looksLikeProductTable(table: Table): boolean {
  const head = table[0] ?? [];
  const phone = head.some((c) => /phone|mobile|\btel\b|whatsapp|\bgsm\b/i.test(c));
  return !phone && head.some((c) => PRICE_H.test(c.trim()) || COST_H.test(c.trim()) || QTY_H.test(c.trim()));
}

/** "₦15,000" · "15000" · "15k" · "NGN 15,000.50" · "1.5m" → number; anything else → null. */
export function money(raw: string): number | null {
  const t = raw.replace(/[₦,\s]|ngn|naira|^n(?=\d)/gi, '').toLowerCase();
  const m = /^(\d+(?:\.\d+)?)(k|m)?$/.exec(t);
  if (!m) return null;
  const n = Number(m[1]) * (m[2] === 'k' ? 1_000 : m[2] === 'm' ? 1_000_000 : 1);
  return Number.isFinite(n) ? n : null;
}
export const qty = (raw: string): number | null => { const m = /^\s*(\d+(?:[.,]\d+)?)\s*[A-Za-z]*\.?\s*$/.exec(raw.replace(/,(?=\d{3}\b)/g, '')); return m ? Number(m[1]!.replace(',', '.')) : null; };

export function readProducts(table: Table): ProductRead {
  const out: ProductRead = { items: [], rows: 0, noName: 0, unreadable: 0, costAbovePrice: 0 };
  const head = (table[0] ?? []).map((c) => c.trim());
  const at = (rx: RegExp, not?: number[]) => head.findIndex((c, i) => rx.test(c) && !(not ?? []).includes(i));
  const nameCol = at(NAME_H);
  if (nameCol < 0) return out;
  const costCol = at(COST_H, [nameCol]);
  const priceCol = at(PRICE_H, [nameCol, costCol]);
  const qtyCol = at(QTY_H, [nameCol, costCol, priceCol]);
  if (priceCol < 0 && costCol < 0 && qtyCol < 0) return out;
  for (const r of table.slice(1)) {
    out.rows++;
    const name = (r[nameCol] ?? '').replace(/\s+/g, ' ').trim();
    if (!/\p{L}{2}/u.test(name)) { out.noName++; continue; }
    const item: ProductRead['items'][number] = { name };
    const take = (col: number, f: (s: string) => number | null, set: (n: number) => void) => {
      const raw = col >= 0 ? (r[col] ?? '').trim() : ''; if (!raw) return;
      const n = f(raw); if (n === null) out.unreadable++; else set(n);
    };
    take(qtyCol, qty, (n) => { item.quantity = n; });
    take(costCol, money, (n) => { item.cost_price_ngn = n; });
    take(priceCol, money, (n) => { item.selling_price_ngn = n; });
    if (item.cost_price_ngn !== undefined && item.selling_price_ngn !== undefined && item.cost_price_ngn > item.selling_price_ngn) out.costAbovePrice++;
    out.items.push(item);
  }
  return out;
}
