import { db } from '../db/supabase.js';
import { isPlaceholderName } from '../lib/placeholderName.js';
import { ngn } from '../lib/money.js';

/**
 * Once a month (the first Sunday report), the shop's best customers of LAST month, by money actually paid (cash in hand: sales paid and old debts paid back),
 * with how many days they bought. A thank-you keeps them; the THANK command writes the messages. Owner only (the report goes to the owner).
 */
export interface TopCustomer { name: string; paid: number; visits: number }
const WAT = 3_600_000;

/** Last calendar month in Lagos: [from, to) and its name. */
export function lastMonth(now = Date.now()): { from: string; to: string; label: string } {
  const l = new Date(now + WAT);
  const startThis = Date.UTC(l.getUTCFullYear(), l.getUTCMonth(), 1) - WAT, startLast = Date.UTC(l.getUTCFullYear(), l.getUTCMonth() - 1, 1) - WAT;
  return { from: new Date(startLast).toISOString(), to: new Date(startThis).toISOString(), label: new Date(startLast + WAT).toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' }) };
}
/** The first Sunday report of a month (days 1 to 7 in Lagos). */
export const isFirstSundayOfMonth = (now = Date.now()): boolean => new Date(now + WAT).getUTCDate() <= 7;

/** Pure: transactions in, the top 3 out (named customers only, by money paid, then by visits). */
export function rankTopCustomers(rows: { customer_id: string | null; tx_type: string; amount_paid_ngn: number | string | null; total_amount_ngn: number | string; transaction_date: string; name: string | null }[], n = 3): TopCustomer[] {
  const by = new Map<string, { name: string; paid: number; days: Set<string> }>();
  for (const r of rows) {
    if (!r.customer_id || !r.name || isPlaceholderName(r.name)) continue;
    const paid = r.tx_type === 'sale' ? Number(r.amount_paid_ngn ?? 0) : r.tx_type === 'debt_repayment' ? Number(r.total_amount_ngn) : 0;
    const e = by.get(r.customer_id) ?? { name: r.name, paid: 0, days: new Set<string>() };
    e.paid += paid; if (r.tx_type === 'sale') e.days.add(new Date(Date.parse(r.transaction_date) + WAT).toISOString().slice(0, 10));
    by.set(r.customer_id, e);
  }
  return [...by.values()].filter((e) => e.paid > 0).map((e) => ({ name: e.name, paid: Math.round(e.paid), visits: e.days.size }))
    .sort((a, b) => b.paid - a.paid || b.visits - a.visits).slice(0, n);
}

export async function topCustomersLastMonth(businessId: string, now = Date.now()): Promise<{ label: string; top: TopCustomer[] }> {
  const m = lastMonth(now);
  const { data } = await db.from('transactions').select('customer_id, tx_type, amount_paid_ngn, total_amount_ngn, transaction_date, customers(name)')
    .eq('business_id', businessId).eq('status', 'confirmed').in('tx_type', ['sale', 'debt_repayment']).not('customer_id', 'is', null)
    .gte('transaction_date', m.from).lt('transaction_date', m.to).limit(20000);
  const rows = ((data ?? []) as unknown as { customer_id: string | null; tx_type: string; amount_paid_ngn: number | null; total_amount_ngn: number; transaction_date: string; customers: { name: string } | null }[])
    .map((r) => ({ ...r, name: r.customers?.name ?? null }));
  return { label: m.label, top: rankTopCustomers(rows) };
}

/** The lines for the report. Empty when nobody named paid last month. */
export function topCustomersLines(label: string, top: TopCustomer[]): string[] {
  if (!top.length) return [];
  const medal = ['🥇', '🥈', '🥉'];
  return [
    `🏆 *Your best customers in ${label}:*`,
    ...top.map((t, i) => `${medal[i]} ${t.name}: ${ngn(t.paid)} paid${t.visits > 1 ? `, bought on ${t.visits} days` : ''}`),
    'A thank-you keeps them coming back. For your top one, a small gift or something off their next order goes a long way.',
    'Send *THANK* and I will write a thank-you message for each of them.',
  ];
}
