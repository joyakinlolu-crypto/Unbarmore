import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { toCsv } from '@/lib/csv';
import { customerRows, type CustomerIn } from '@/lib/customers';
import { watDate } from '@/lib/format';
import { db } from '@/lib/supabase';

export const runtime = 'nodejs';

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const bid = session.business_id;
  const [cs, tx] = await Promise.all([
    db.from('customers').select('id, name, phone_number, total_spent_ngn, outstanding_debt_ngn').eq('business_id', bid).order('name').limit(20000),
    db.from('transactions').select('customer_id, transaction_date').eq('business_id', bid).eq('tx_type', 'sale').eq('status', 'confirmed').not('customer_id', 'is', null).order('transaction_date', { ascending: false }).limit(50000),
  ]);
  const last = new Map<string, string>();
  for (const t of tx.data ?? []) if (!last.has(t.customer_id as string)) last.set(t.customer_id as string, t.transaction_date as string);
  const rows = customerRows((cs.data ?? []).map((c) => ({ id: c.id as string, name: c.name as string, phone_number: (c.phone_number as string | null) ?? null, total_spent_ngn: Number(c.total_spent_ngn), outstanding_debt_ngn: Number(c.outstanding_debt_ngn) })) as CustomerIn[], last);
  const csv = toCsv(['Name', 'Phone', 'Total spent', 'Still owes', 'Last bought', 'Days since last purchase'],
    rows.map((r) => [r.name, r.phone_number ?? '', r.total_spent_ngn, r.outstanding_debt_ngn, last.has(r.id) ? watDate(last.get(r.id)!) : '', r.daysSince ?? '']));
  return new NextResponse(new Uint8Array(csv), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="customers.csv"', 'cache-control': 'private, no-store' } });
}
