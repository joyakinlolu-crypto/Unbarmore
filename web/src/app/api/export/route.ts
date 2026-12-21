import { NextResponse, type NextRequest } from 'next/server';
import { getSession } from '@/lib/auth';
import { watMonthEnd, watMonthStart } from '@/lib/format';
import { monthlyStatementPdf } from '@/lib/statementPdf';
import { MAX_STATEMENT_LINES, statementDate, type StatementTx } from '@/lib/statementRows';
import { db } from '@/lib/supabase';

export const runtime = 'nodejs';

/** "01 Dec 2026 to 21 Dec 2026": the month, or the month so far when it has not ended. */
const periodLabel = (from: Date, to: Date): string => `${statementDate(from.toISOString())} to ${statementDate(new Date(Math.min(to.getTime() - 1, Date.now())).toISOString())}`;

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const bid = session.business_id;

  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(req.nextUrl.searchParams.get('month') ?? '');
  const from = m ? new Date(Date.UTC(+m[1]!, +m[2]! - 1, 1) - 3600_000) : watMonthStart();
  const to = watMonthEnd(from);
  const label = new Date(from.getTime() + 3600_000).toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

  const args = { p_business_id: bid, p_from: from.toISOString(), p_to: to.toISOString() };
  // The statement lists every confirmed entry of the period, like a bank statement (one more than the limit, so a longer list is noticed).
  const entriesQ = db.from('transactions').select('tx_type, description, category, total_amount_ngn, amount_paid_ngn, payment_method, transaction_date, customers(name)')
    .eq('business_id', bid).eq('status', 'confirmed').gte('transaction_date', from.toISOString()).lt('transaction_date', to.toISOString()).order('transaction_date', { ascending: true }).limit(MAX_STATEMENT_LINES + 1);
  const [sum, cats, top, debt, entries] = await Promise.all([
    db.rpc('ledger_summary', args), db.rpc('expenses_by_category', args), db.rpc('top_products', { ...args, p_limit: 8 }),
    db.from('customers').select('name, outstanding_debt_ngn').eq('business_id', bid).gt('outstanding_debt_ngn', 0).order('outstanding_debt_ngn', { ascending: false }).limit(15),
    entriesQ,
  ]);
  const s = ((sum.data as Record<string, string>[] | null)?.[0]) ?? {};
  const n = (k: string) => Number(s[k] ?? 0);

  // The business's own logo, if it has one (a missing or unreadable file never stops the statement).
  const logoPath = session.business.logo_url && session.business.logo_url !== 'none' ? session.business.logo_url : null;
  const logo = logoPath ? await db.storage.from('cleaned-images').download(logoPath).then(async (r) => (r.data ? Buffer.from(await r.data.arrayBuffer()) : null), () => null) : null;

  const pdf = await monthlyStatementPdf({
    businessName: session.business.name, rcNumber: session.business.rc_number, monthLabel: label,
    revenue: n('revenue_ngn'), expenses: n('expenses_ngn'), restock: n('restock_ngn'), netProfit: 'cogs_ngn' in s ? n('net_profit_ngn') : n('revenue_ngn') - n('expenses_ngn') - n('restock_ngn'),
    ...('cogs_ngn' in s ? { cogs: n('cogs_ngn'), unpriced: n('unpriced_revenue_ngn') } : {}),
    cashIn: n('cash_in_ngn'), debtCollected: n('debt_collected_ngn'),
    categories: ((cats.data ?? []) as { category: string; amount_ngn: string }[]).map((c) => ({ category: c.category, amount: Number(c.amount_ngn) })),
    topProducts: ((top.data ?? []) as { name: string; qty: string; revenue_ngn: string }[]).map((p) => ({ name: p.name, qty: Number(p.qty), revenue: Number(p.revenue_ngn) })),
    debtors: (debt.data ?? []).map((d) => ({ name: String(d.name), amount: Number(d.outstanding_debt_ngn) })),
    entries: (entries.data ?? []) as unknown as StatementTx[],
    periodLabel: periodLabel(from, to),
    issuedOn: statementDate(new Date().toISOString()),
    logo,
  });
  const file = `Statement-${label.replace(' ', '-')}.pdf`;
  return new NextResponse(new Uint8Array(pdf), { headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${file}"`, 'cache-control': 'private, no-store' } });
}
