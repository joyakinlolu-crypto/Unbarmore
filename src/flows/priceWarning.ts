import { db, type TxnDraft } from '../db/supabase.js';
import { ngn } from '../lib/money.js';

/**
 * Before the owner confirms a SALE, say so if its price is far from what that item usually sells for.
 *
 * Why: a message that mixes a cost and sales ("Each 250ml cost around 3,500 per bottle. Sold 3 bottles to Segun and 2 to Mrs Olanrewaju") once made the
 * AI use the COST as the selling price (₦10,500 and ₦7,000 instead of ₦21,000 and ₦14,000). Confirming such an entry also overwrites the product's selling
 * price (confirm_batch), so one wrong confirmation corrupts the price list and every margin after it. This only READS records we already hold: no AI call.
 * It never blocks: the owner still decides (Confirm or Edit). It stays silent when it cannot tell which product a line is, or when there is no known price.
 */
export const PRICE_TOO_LOW = 0.6;
export const PRICE_TOO_HIGH = 1.6;

export interface KnownProduct { id?: string; name: string; name_key?: string | null; selling_price_ngn: number | string | null }

const STOP = new Set(['bottle', 'bottles', 'case', 'cases', 'pack', 'packs', 'piece', 'pieces', 'pcs', 'size', 'unit', 'units', 'the', 'and', 'for', 'of', 'big', 'small', 'new']);
const tokens = (s: string): string[] => String(s ?? '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((t) => t && !STOP.has(t));
const isSize = (t: string) => /^\d+(?:\.\d+)?(?:ml|l|cl|kg|g|cm|m|yd|yds|inch|in)$/.test(t);

/**
 * Pure. Which known product is this line? Exactly one, or null (never a guess). Needs a known selling price.
 * The line must name the SAME thing: its words (sizes and filler like "bottle" aside) equal the product's words, so "Honey Badger Shirt" is not "Honey".
 * When one name has several sizes ("Honey 250ml", "Honey 500ml") the size in the line decides, and no size means no match.
 */
export function matchProduct(itemName: string, products: KnownProduct[]): { id?: string; name: string; price: number } | null {
  const words = (s: string) => tokens(s).filter((t) => !isSize(t)).join(' ');
  const key = words(itemName);
  if (!key) return null;
  let cands = products.filter((p) => Number(p.selling_price_ngn) > 0 && words(p.name) === key);
  if (cands.length > 1) {
    const sizes = tokens(itemName).filter(isSize);
    cands = cands.filter((p) => sizes.length > 0 && sizes.every((z) => tokens(p.name).includes(z)));
  }
  return cands.length === 1 ? { id: cands[0]!.id, name: cands[0]!.name, price: Number(cands[0]!.selling_price_ngn) } : null;
}

/**
 * Pure. Does this item sell at several real prices (cord lace in grades: 14k, 16k, 21.5k, all called "Cord Lace")? Three or more distinct prices
 * whose highest is at least 1.25× the lowest. For such an item a "usual price" does not exist, so warning about it is noise and teaches the owner to ignore warnings.
 */
export function sellsAtManyPrices(prices: number[]): boolean {
  const p = prices.filter((x) => x > 0).map((x) => Math.round(x / 50) * 50);
  const distinct = new Set(p);
  return distinct.size >= 3 && Math.max(...p) >= Math.min(...p) * 1.25;
}

/** Pure. null = nothing to say. */
export function priceWarningText(item: string, price: number, usual: number): string | null {
  if (!(price > 0) || !(usual > 0)) return null;
  if (price >= usual * PRICE_TOO_LOW && price <= usual * PRICE_TOO_HIGH) return null;
  return `⚠️ *${item}* usually sells at ${ngn(usual)} each, but this entry has ${ngn(price)}. If that is a mistake, tap *Edit* before you confirm (confirming also changes the price I have on file).`;
}

const unitPrice = (d: TxnDraft): number => (d.unit_price_ngn && d.unit_price_ngn > 0 ? d.unit_price_ngn : d.quantity > 0 ? d.total_amount_ngn / d.quantity : 0);

/** Looks at the sale lines of one message. At most two warnings, one per distinct item. */
export async function priceWarning(businessId: string, drafts: TxnDraft[]): Promise<string | null> {
  const sales = drafts.filter((d) => d.tx_type === 'sale' && d.item_name && unitPrice(d) > 0);
  if (!sales.length) return null;
  const { data } = await db.from('products').select('id, name, name_key, selling_price_ngn').eq('business_id', businessId).limit(500);
  const products = (data ?? []) as KnownProduct[];
  const seen = new Set<string>(); const lines: string[] = [];
  for (const d of sales) {
    const m = matchProduct(d.item_name!, products);
    if (!m || seen.has(m.name.toLowerCase())) continue;
    // Same item at several prices in THIS message, or in her last 60 days of sales: it is graded stock, not a typo.
    const sameItem = sales.filter((x) => matchProduct(x.item_name!, products)?.name === m.name).map(unitPrice);
    if (sellsAtManyPrices(sameItem) || (m.id && sellsAtManyPrices(await recentPrices(businessId, m.id)))) { seen.add(m.name.toLowerCase()); continue; }
    const w = priceWarningText(m.name, unitPrice(d), m.price);
    if (w) { lines.push(w); seen.add(m.name.toLowerCase()); }
    if (lines.length === 2) break;
  }
  return lines.length ? lines.join('\n') : null;
}

async function recentPrices(businessId: string, productId: string): Promise<number[]> {
  const since = new Date(Date.now() - 60 * 86_400_000).toISOString();
  const { data } = await db.from('transactions').select('unit_price_ngn').eq('business_id', businessId).eq('product_id', productId).eq('tx_type', 'sale')
    .in('status', ['confirmed', 'pending_confirm']).gte('created_at', since).limit(200);
  return ((data ?? []) as { unit_price_ngn: number | null }[]).map((r) => Number(r.unit_price_ngn ?? 0));
}
