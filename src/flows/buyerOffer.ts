import { db, type Actor, type TxnDraft } from '../db/supabase.js';
import { ngn } from '../lib/money.js';

/**
 * Finding the recent sale that has no buyer yet, and noticing when a NEW message is really "the buyers of that sale".
 * Reads only the shop's own records. Used by the confirmation reply (to offer a shortcut) and by the flows that actually add the names (buyers.ts).
 */
export const BUYER_WINDOW_MS = 24 * 3_600_000;       // a sale can be given a buyer for a day after it was confirmed
export const OFFER_WINDOW_MS = 60 * 60_000;          // "these look like the buyers of your last sale" is only offered within the hour

export interface UnnamedSale {
  id: string; batch_id: string; description: string; quantity: number; total_amount_ngn: number; product_id: string | null;
  product_name: string | null; confirmed_at: string; logged_by_user_id: string | null;
}
export interface SaleBatch { batchId: string; rows: UnnamedSale[]; confirmedAt: string }

const STOP = new Set(['bottle', 'bottles', 'case', 'cases', 'pack', 'packs', 'piece', 'pieces', 'pcs', 'size', 'unit', 'units', 'the', 'and', 'for', 'of', 'big', 'small', 'new']);
const isSize = (t: string) => /^\d+(?:\.\d+)?(?:ml|l|cl|kg|g|cm|m|yd|yds|inch|in)$/.test(t);
/** "Honey (250ml bottle)" and "honey" are the same item; "Honey Badger Shirt" is not. */
export const itemKey = (s: string | null | undefined): string =>
  String(s ?? '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((t) => t && !STOP.has(t) && !isSize(t)).join(' ');

const num = (v: unknown): number => Number(v);

/**
 * The most recent CONFIRMED batch that still holds a sale with no customer, inside `windowMs`. A staff member only ever sees entries they logged
 * (the same rule as Undo); the owner sees the whole business's. Newest first. Filters are applied here as well as in the query, so they are never silently skipped.
 */
export async function findUnnamedSaleBatch(actor: Pick<Actor, 'business' | 'user' | 'isStaff'>, windowMs = BUYER_WINDOW_MS, now = Date.now()): Promise<SaleBatch | null> {
  const { data, error } = await db.from('transactions')
    .select('id, batch_id, description, quantity, total_amount_ngn, product_id, confirmed_at, logged_by_user_id, customer_id, status, tx_type, business_id, products(name)')
    .eq('business_id', actor.business.id).eq('tx_type', 'sale').eq('status', 'confirmed').is('customer_id', null)
    .gte('confirmed_at', new Date(now - windowMs).toISOString()).order('confirmed_at', { ascending: false }).limit(40);
  if (error) throw new Error(`[buyers] lookup failed: ${error.message}`);
  const rows = ((data ?? []) as unknown as (Record<string, unknown> & { products?: { name?: string } | { name?: string }[] | null })[])
    .filter((r) => r.business_id === actor.business.id && r.tx_type === 'sale' && r.status === 'confirmed' && !r.customer_id
      && r.confirmed_at && now - Date.parse(String(r.confirmed_at)) <= windowMs && (!actor.isStaff || r.logged_by_user_id === actor.user.id))
    .sort((a, b) => Date.parse(String(b.confirmed_at)) - Date.parse(String(a.confirmed_at)));
  if (!rows.length) return null;
  const batchId = String(rows[0]!.batch_id);
  const mine = rows.filter((r) => String(r.batch_id) === batchId).map((r): UnnamedSale => {
    const p = Array.isArray(r.products) ? r.products[0] : r.products;
    return { id: String(r.id), batch_id: batchId, description: String(r.description ?? ''), quantity: num(r.quantity), total_amount_ngn: num(r.total_amount_ngn), product_id: (r.product_id as string | null) ?? null,
      product_name: p?.name ?? null, confirmed_at: String(r.confirmed_at), logged_by_user_id: (r.logged_by_user_id as string | null) ?? null };
  });
  return { batchId, rows: mine, confirmedAt: mine[0]!.confirmed_at };
}

/** The line shown to the owner: "5 × Honey (250ml bottle), ₦35,000". */
export const describeSale = (r: Pick<UnnamedSale, 'description' | 'total_amount_ngn'>): string => `${r.description}, ${ngn(r.total_amount_ngn)}`;

/**
 * Pure. Do these NEW draft sales look like the buyers of that earlier unnamed sale? Yes only when all of: every draft is a sale of ONE item with a named customer,
 * the earlier batch has exactly one unnamed sale line of that same item, and the quantities add up to exactly what that line sold.
 * ("Sold 3 to Segun and 2 to Mrs O" right after "sold 5 honey at 7k": 3 + 2 = 5.)
 */
export function looksLikeBuyersOfSale(drafts: Pick<TxnDraft, 'tx_type' | 'item_name' | 'customer_name' | 'quantity'>[], sale: SaleBatch | null): UnnamedSale | null {
  if (!sale || sale.rows.length !== 1 || !drafts.length) return null;
  if (drafts.some((d) => d.tx_type !== 'sale' || !d.customer_name || !d.item_name)) return null;
  const keys = new Set(drafts.map((d) => itemKey(d.item_name)));
  const line = sale.rows[0]!;
  if (keys.size !== 1 || ![...keys][0] || ![...keys].every((k) => k === itemKey(line.product_name ?? line.description.replace(/^\s*[\d.]+\s*×\s*/, '')))) return null;
  const sum = drafts.reduce((t, d) => t + Number(d.quantity), 0);
  return Math.abs(sum - line.quantity) <= 0.005 ? line : null;
}

/** The sentence added under new entries when they look like the buyers of the last sale, or null. */
export async function buyerOffer(actor: Pick<Actor, 'business' | 'user' | 'isStaff'>, drafts: TxnDraft[]): Promise<string | null> {
  if (!drafts.length || drafts.some((d) => d.tx_type !== 'sale' || !d.customer_name)) return null;      // cheap exit: no database read unless it could match
  const sale = await findUnnamedSaleBatch(actor, OFFER_WINDOW_MS);
  const line = looksLikeBuyersOfSale(drafts, sale);
  if (!line) return null;
  return `👥 These look like the *buyers of your last sale* (${describeSale(line)}), which has no name on it. Tap *Use as buyers* to put these names on that sale. If you tap Confirm instead, I record ${drafts.length === 1 ? 'a new sale' : `${drafts.length} new sales`} and your totals double.`;
}
