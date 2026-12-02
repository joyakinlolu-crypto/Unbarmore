import { db, signedUrl, uploadFile, type Actor } from '../db/supabase.js';
import { can, ownerOnlyReply } from '../lib/permissions.js';
import { toCsv } from '../lib/csv.js';
import { lagosDay, dayLabel } from '../lib/dateSpec.js';
import { watDateKey } from '../lib/money.js';
import { reply, type Reply } from '../services/whatsapp.js';

/**
 * EXPORT: the owner's own records as one spreadsheet file (CSV opens in Excel and Google Sheets), sent right here in WhatsApp.
 * Why: "what if I leave, or my phone is stolen, and my records are gone?" must never be a reason to stay away. The records are theirs.
 *   EXPORT        everything (up to MAX_ROWS, newest kept)
 *   EXPORT MONTH  this calendar month        EXPORT WEEK  the last 7 days
 * Owner only (it contains customer phone numbers, costs and profit). Confirmed entries only: waiting and undone ones are not records.
 * Does not use up any plan allowance: it is the owner's own data.
 */
export const MAX_ROWS = 20000;
const PAGE = 1000;
export type ExportRange = 'all' | 'month' | 'week';

export const HEADER = ['Date', 'Type', 'Item / note', 'Customer', 'Customer phone', 'Qty', 'Unit price (NGN)', 'Total (NGN)', 'Paid (NGN)', 'Still owed (NGN)', 'Paid by', 'Entered by', 'Receipt no.'];

function since(range: ExportRange, now = new Date()): string | null {
  if (range === 'week') return new Date(now.getTime() - 7 * 86_400_000).toISOString();
  if (range === 'month') return new Date(`${watDateKey(now).slice(0, 7)}-01T00:00:00+01:00`).toISOString();
  return null;
}
const TYPE_NAME: Record<string, string> = { sale: 'Sale', expense: 'Expense', restock: 'Restock', debt_repayment: 'Debt payment' };

type Row = {
  transaction_date: string; tx_type: string; description: string | null; quantity: number | null; unit_price_ngn: number | null; total_amount_ngn: number | null;
  amount_paid_ngn: number | null; balance_due_ngn: number | null; payment_method: string | null; receipt_number?: string | null;
  customers: { name: string | null; phone_number: string | null } | null; business_users: { full_name: string | null } | null;
};

export function exportRows(rows: Row[]): unknown[][] {
  return rows.map((t) => [
    lagosDay(t.transaction_date), TYPE_NAME[t.tx_type] ?? t.tx_type, t.description ?? '', t.customers?.name ?? '', t.customers?.phone_number ?? '',
    t.quantity ?? '', t.unit_price_ngn ?? '', t.total_amount_ngn ?? 0, t.amount_paid_ngn ?? 0, Math.max(0, Number(t.balance_due_ngn ?? 0)),
    t.payment_method ?? '', t.business_users?.full_name ?? '', t.receipt_number ?? '',
  ]);
}

/** Newest first from the database (so the cap keeps the latest), written oldest first so it reads like a ledger. */
async function fetchAll(businessId: string, from: string | null): Promise<{ rows: Row[]; capped: boolean }> {
  const out: Row[] = [];
  for (let off = 0; off < MAX_ROWS; off += PAGE) {
    let q = db.from('transactions')
      .select('transaction_date, tx_type, description, quantity, unit_price_ngn, total_amount_ngn, amount_paid_ngn, balance_due_ngn, payment_method, customers(name, phone_number), business_users:logged_by_user_id(full_name)')
      .eq('business_id', businessId).eq('status', 'confirmed');
    if (from) q = q.gte('transaction_date', from);
    const { data, error } = await q.order('transaction_date', { ascending: false }).order('id').range(off, off + PAGE - 1);
    if (error) throw new Error(`[export] ${error.message}`);
    const page = (data ?? []) as unknown as Row[];
    out.push(...page);
    if (page.length < PAGE) return { rows: out.reverse(), capped: false };
  }
  return { rows: out.reverse(), capped: true };
}

export async function exportReply(actor: Actor, range: ExportRange = 'all'): Promise<Reply> {
  if (!can(actor, 'export_records')) return ownerOnlyReply(actor, 'export_records');
  const { rows, capped } = await fetchAll(actor.business.id, since(range));
  const label = range === 'month' ? 'this month' : range === 'week' ? 'the last 7 days' : 'all your records';
  if (!rows.length) return reply(actor.phone).text(`There is nothing recorded for ${label} yet.`, range === 'all' ? 'Log a sale first, then send *EXPORT* again.' : 'Try *EXPORT* for everything.');
  const name = `Unbarmore-${range}-${watDateKey()}.csv`;
  const path = await uploadFile('pdf-receipts', `${actor.business.id}/exports/${name}`, toCsv(HEADER, exportRows(rows)), 'text/csv');
  const sales = rows.filter((r) => r.tx_type === 'sale').length;
  return reply(actor.phone)
    .document(await signedUrl('pdf-receipts', path), name)
    .text(`📁 *Your records*, ${label}: ${rows.length} entries (${sales} sales).`,
      capped ? `Your history is bigger than one file, so this holds the latest ${MAX_ROWS.toLocaleString('en-NG')}. Send *EXPORT MONTH* for a smaller one.` : 'Opens in Excel or Google Sheets. Keep a copy safe: these are yours. 🔒',
      `Newest entry: ${dayLabel(rows[rows.length - 1]!.transaction_date)}.`,
      range === 'all' ? '_Smaller files: *EXPORT MONTH* or *EXPORT WEEK*._' : '');
}
