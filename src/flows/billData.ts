import { db } from '../db/supabase.js';
import { addPeriod, type Frequency } from '../lib/billSchedule.js';
import { effectiveDue, isResolved, isSettled, type Occ } from '../lib/billState.js';

/** MY BILLS: reading bills, their periods and their linked payments. The only code that reads payments for a bill; the ledger itself is never written here. */
export const MAX_BILLS = 30;
export interface BillRow { id: string; name: string; name_key: string; category: string; expected_amount_ngn: number; amount_is_estimate: boolean; frequency: Frequency; next_due_date: string; anchor_day: number; ends_on: string | null; status: 'active' | 'paused' | 'cancelled'; tracking_from: string | null }
export type OccRow = Occ & { id: string };
export type BillStates = Map<string, Map<string, OccRow>>;   // bill id → due date → period
const COLS = 'id, name, name_key, category, expected_amount_ngn, amount_is_estimate, frequency, next_due_date, anchor_day, ends_on, status';
const day = (v: unknown) => String(v).slice(0, 10);

export async function liveBills(businessId: string): Promise<BillRow[]> {
  const q = (cols: string) => db.from('recurring_bills').select(cols).eq('business_id', businessId).neq('status', 'cancelled').order('next_due_date', { ascending: true }).limit(MAX_BILLS + 5);
  let res = await q(`${COLS}, tracking_from`);
  if (res.error) res = await q(COLS);          // part 2's column is not there yet
  return ((res.data ?? []) as unknown as BillRow[]).map((b) => ({ ...b, expected_amount_ngn: Number(b.expected_amount_ngn), next_due_date: day(b.next_due_date), ends_on: b.ends_on ? day(b.ends_on) : null, tracking_from: b.tracking_from ? day(b.tracking_from) : null }));
}

/** Periods acted on and the confirmed payments linked to them. If part 2's tables are not there yet, every bill simply has no payments. */
export async function loadStates(businessId: string, bills: Pick<BillRow, 'id'>[]): Promise<BillStates> {
  const out: BillStates = new Map(bills.map((b) => [b.id, new Map()]));
  if (!bills.length) return out;
  const occs = await db.from('recurring_occurrences').select('id, bill_id, due_date, expected_amount_ngn, status, closed').eq('business_id', businessId).in('bill_id', bills.map((b) => b.id)).limit(3000);
  if (occs.error || !occs.data?.length) return out;
  const byId = new Map<string, OccRow>();
  for (const o of occs.data as unknown as { id: string; bill_id: string; due_date: string; expected_amount_ngn: number; status: string; closed: boolean }[]) {
    const row: OccRow = { id: o.id, due: day(o.due_date), expected: Number(o.expected_amount_ngn), skipped: o.status === 'skipped', closed: !!o.closed, paid: 0, paidAt: null };
    byId.set(o.id, row); out.get(o.bill_id)?.set(row.due, row);
  }
  const pays = await db.from('transactions').select('recurring_occurrence_id, total_amount_ngn, confirmed_at').eq('business_id', businessId).eq('status', 'confirmed').eq('tx_type', 'expense').in('recurring_occurrence_id', [...byId.keys()]).limit(5000);
  for (const p of (pays.data ?? []) as unknown as { recurring_occurrence_id: string; total_amount_ngn: number; confirmed_at: string | null }[]) {
    const o = byId.get(p.recurring_occurrence_id); if (!o) continue;
    o.paid = Math.round((o.paid + Number(p.total_amount_ngn)) * 100) / 100;
    if (p.confirmed_at && (!o.paidAt || p.confirmed_at > o.paidAt)) o.paidAt = p.confirmed_at;
  }
  return out;
}

/** Move a bill's stored date past periods that are paid AND past the Undo window (or skipped), so the stored date stays near today. Never moves it for a payment that could still be undone. */
export async function settleBills(businessId: string, bills: BillRow[], states: BillStates, nowMs = Date.now()): Promise<void> {
  for (const b of bills) {
    const occs = states.get(b.id) ?? new Map();
    let d = b.next_due_date;
    for (let i = 0; i < 500; i++) {
      const o = occs.get(d);
      if (!isResolved(o) || !isSettled(o, nowMs)) break;
      d = addPeriod(d, b.frequency, b.anchor_day);
    }
    if (d !== b.next_due_date) {
      const up = await db.from('recurring_bills').update({ next_due_date: d, updated_at: new Date().toISOString() }).eq('id', b.id).eq('business_id', businessId);
      if (!up.error) b.next_due_date = d;
    }
  }
}

export const currentPeriod = (b: BillRow, states: BillStates) => effectiveDue(b, states.get(b.id) ?? new Map());
