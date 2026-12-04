import { db, getBatchRows, type TxnRow } from '../db/supabase.js';
import { ngn } from '../lib/money.js';

/**
 * Unit check. "4 yards at the rate of 16,000" can mean ₦16,000 for all four, or ₦16,000 for EACH. The model guesses "all", and the guess is wrong
 * for every shop that sells by a measure (yards, kg, litres, crates, bundles). We do not ask the owner anything up front. We look at what THIS shop
 * has charged for the same item before: if this entry's per-unit price is far below anything they ever charged, but the figure they said would be a
 * normal price for ONE unit, we offer a one-tap fix. Silent when there is not enough history, when the per-unit price is within her usual band, or
 * when the item already sells at many prices. Pure core + a thin database read. Never blocks; Confirm still saves exactly what was said.
 */
export const MIN_HISTORY = 2;

export interface UnitDoubt { perUnit: number; asEachTotal: number }

/** Pure. The shop's usual per-unit prices for this item (past sales, this batch excluded). */
export function unitDoubt(quantity: number, total: number, usualUnits: number[]): UnitDoubt | null {
  const h = usualUnits.filter((x) => x > 0);
  if (!(quantity >= 2) || !(total > 0) || h.length < MIN_HISTORY) return null;
  const lo = Math.min(...h) * 0.8, hi = Math.max(...h) * 1.25;
  const unit = total / quantity;
  if (unit >= lo) return null;                       // fits what she has charged before: nothing to ask
  if (total < lo || total > hi) return null;         // the figure she said is not a normal one-unit price either: no better reading to offer
  return { perUnit: Math.round(unit), asEachTotal: Math.round(total * quantity) };
}

type Sale = Pick<TxnRow, 'id' | 'tx_type' | 'product_id' | 'quantity' | 'total_amount_ngn' | 'amount_paid_ngn' | 'status' | 'batch_id' | 'business_id'> & { description?: string };

async function usualUnits(businessId: string, productId: string, exceptBatch: string): Promise<number[]> {
  const since = new Date(Date.now() - 90 * 86_400_000).toISOString();
  const { data } = await db.from('transactions').select('unit_price_ngn, batch_id').eq('business_id', businessId).eq('product_id', productId).eq('tx_type', 'sale')
    .in('status', ['confirmed', 'pending_confirm']).gte('created_at', since).limit(200);
  return ((data ?? []) as { unit_price_ngn: number | null; batch_id: string }[]).filter((r) => r.batch_id !== exceptBatch).map((r) => Number(r.unit_price_ngn ?? 0));
}

/** The pending sale lines of a batch that read as "each, not total", with the corrected total. */
export async function doubtfulRows(businessId: string, rows: Sale[]): Promise<{ row: Sale; doubt: UnitDoubt }[]> {
  const out: { row: Sale; doubt: UnitDoubt }[] = [];
  for (const row of rows) {
    if (row.tx_type !== 'sale' || row.status !== 'pending_confirm' || !row.product_id || !(row.quantity >= 2)) continue;
    const d = unitDoubt(Number(row.quantity), Number(row.total_amount_ngn), await usualUnits(businessId, row.product_id, row.batch_id));
    if (d) out.push({ row, doubt: d });
    if (out.length === 3) break;
  }
  return out;
}

export function unitCheckText(hits: { row: Sale; doubt: UnitDoubt }[]): string | null {
  if (!hits.length) return null;
  const h = hits[0]!;
  const total = Number(h.row.total_amount_ngn), qty = Number(h.row.quantity);
  const more = hits.length > 1 ? ` (${hits.length} lines look like this)` : '';
  return `❓ *Is ${ngn(total)} for all ${qty}, or for each?*${more} As written it is ${ngn(h.doubt.perUnit)} each, which is lower than you usually charge. If you meant ${ngn(total)} *each*, tap *Each, not total* and I make it ${ngn(h.doubt.asEachTotal)}. If it was for all ${qty}, just tap Confirm.`;
}

/** Button: the owner says the figure was per unit. Only still-waiting lines of their own batch change; stock and totals have not moved yet. */
export async function applyEach(businessId: string, batchId: string): Promise<number> {
  const rows = (await getBatchRows(batchId)).filter((r) => r.business_id === businessId) as unknown as Sale[];
  const hits = await doubtfulRows(businessId, rows);
  let n = 0;
  for (const { row, doubt } of hits) {
    const oldTotal = Number(row.total_amount_ngn);
    const paid = Number(row.amount_paid_ngn) >= oldTotal ? doubt.asEachTotal : Number(row.amount_paid_ngn);   // fully paid stays fully paid; a part payment stays as said
    const res = await db.from('transactions').update({ unit_price_ngn: oldTotal, total_amount_ngn: doubt.asEachTotal, amount_paid_ngn: paid })
      .eq('id', row.id).eq('business_id', businessId).eq('status', 'pending_confirm').select('id');
    n += (res.data as unknown[] | null)?.length ?? 0;
  }
  return n;
}
