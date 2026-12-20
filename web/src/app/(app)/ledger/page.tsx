import Link from 'next/link';
import { ChevronDown, Download, FileText, MessageCircle, Search } from 'lucide-react';
import ReceiptActions from '@/components/ReceiptActions';
import { requireSession } from '@/lib/auth';
import { ngn, waLink, waNumber, watDate } from '@/lib/format';
import { db } from '@/lib/supabase';
import { botNumber } from '@/lib/whatsapp';
import RemoveEntry from '@/components/RemoveEntry';
import { asFilter, countOf, customerRows, pick, type CustomerFilter } from '@/lib/customers';
import { marginPct, sortStock, stockState, stockSummary, type StockRow } from '@/lib/stock';

export const metadata = { title: 'Money' };
export const dynamic = 'force-dynamic';

const PAGE = 25;
const TYPES = { sale: 'Sales', expense: 'Expenses', restock: 'Restock', debt_repayment: 'Repayments' } as const;
const ICON = { sale: '💰', expense: '💸', restock: '📦', debt_repayment: '🤝' } as const;

interface Row {
  id: string; tx_type: keyof typeof TYPES; description: string; category: string; total_amount_ngn: string; amount_paid_ngn: string;
  balance_due_ngn: string; payment_method: string | null; transaction_date: string; receipt_pdf_url: string | null; source_channel?: string | null; tab_id?: string | null; customers: { name: string } | null;
}

export default async function Ledger({ searchParams }: { searchParams: Promise<{ tab?: string; q?: string; type?: string; page?: string; filter?: string }> }) {
  const { business: b } = await requireSession();
  const sp = await searchParams;
  const debtorsTab = sp.tab === 'debtors';
  const customersTab = sp.tab === 'customers';
  const stockTab = sp.tab === 'stock';
  const page = Math.max(1, Number.parseInt(sp.page ?? '1', 10) || 1);
  const type = sp.type && sp.type in TYPES ? sp.type : null;
  // Allow-list: this string is interpolated into a PostgREST filter, so only letters/digits/space/.'- survive.
  const q = (sp.q ?? '').replace(/[^\p{L}\p{N} .'-]/gu, '').trim().slice(0, 40);
  const month = new Date(Date.now() + 3600_000).toISOString().slice(0, 7);
  const qs = (o: Record<string, string | null>) => {
    const p = new URLSearchParams(); for (const [k, v] of Object.entries({ tab: sp.tab ?? null, q: q || null, type, ...o })) if (v) p.set(k, v);
    return `/ledger?${p}`;
  };

  return (
    <main className="space-y-3 p-3">
      <div className="flex rounded-full bg-mist p-0.5 text-[13px] font-medium">
        <Link href="/ledger" className={`flex-1 rounded-full py-2 text-center ${!debtorsTab && !customersTab && !stockTab ? 'bg-white shadow-sm' : 'text-slate-500'}`}>Transactions</Link>
        <Link href="/ledger?tab=debtors" className={`flex-1 rounded-full py-2 text-center ${debtorsTab ? 'bg-white shadow-sm' : 'text-slate-500'}`}>Who owes me</Link>
        <Link href="/ledger?tab=customers" className={`flex-1 rounded-full py-2 text-center ${customersTab ? 'bg-white shadow-sm' : 'text-slate-500'}`}>Customers</Link>
        <Link href="/ledger?tab=stock" className={`flex-1 rounded-full py-2 text-center ${stockTab ? 'bg-white shadow-sm' : 'text-slate-500'}`}>Stock</Link>
      </div>
      <Link href="/invoices" className="flex items-center justify-center rounded-xl border border-royal py-3 text-sm font-semibold text-royal">📄 Invoices</Link>
      <a href={`/api/export?month=${month}`} className="flex items-center justify-center gap-2 rounded-xl bg-royal py-3 text-sm font-semibold text-white">
        <FileText size={16} /> Download this month’s statement (PDF)
      </a>
      {stockTab ? await Stock(b.id) : customersTab ? await Customers(b.id, b.name, { q, filter: asFilter(sp.filter) }) : debtorsTab ? await Debtors(b.id, b.name) : await Transactions(b.id, { q, type, page, qs })}
    </main>
  );
}

async function Transactions(bid: string, o: { q: string; type: string | null; page: number; qs: (x: Record<string, string | null>) => string }) {
  let query = db.from('transactions')
    .select('id, tx_type, description, category, total_amount_ngn, amount_paid_ngn, balance_due_ngn, payment_method, transaction_date, receipt_pdf_url, source_channel, quantity, tab_id, customers(name)', { count: 'exact' })
    .eq('business_id', bid).eq('status', 'confirmed').order('transaction_date', { ascending: false }).range((o.page - 1) * PAGE, o.page * PAGE - 1);
  if (o.type) query = query.eq('tx_type', o.type);
  if (o.q) {
    const { data: cs } = await db.from('customers').select('id').eq('business_id', bid).ilike('name', `%${o.q}%`).limit(20);
    const ids = (cs ?? []).map((c) => c.id as string);
    query = query.or([`description.ilike.%${o.q}%`, `category.ilike.%${o.q}%`, ids.length ? `customer_id.in.(${ids.join(',')})` : null].filter(Boolean).join(','));
  }
  const { data, count } = await query;
  const rows = (data ?? []) as unknown as Row[];
  const pages = Math.max(1, Math.ceil((count ?? 0) / PAGE));

  return (
    <>
      <form action="/ledger" className="relative">
        <Search size={16} className="absolute left-3.5 top-3.5 text-slate-400" />
        <input name="q" defaultValue={o.q} placeholder="Search item, category or customer" className="w-full rounded-xl border border-slate-200 py-3 pl-10 pr-3 text-base outline-none focus:border-accent" />
        {o.type && <input type="hidden" name="type" value={o.type} />}
      </form>
      <div className="no-scrollbar flex gap-2 overflow-x-auto text-sm">
        {([['All', null], ...Object.entries(TYPES).map(([key, label]) => [label, key])] as [string, string | null][]).map(([label, t]) => (
          <Link key={label} href={o.qs({ type: t, page: null })} className={`shrink-0 rounded-full border px-4 py-2.5 ${o.type === t ? 'border-royal bg-royal text-white' : 'border-slate-200 text-slate-600'}`}>{label}</Link>
        ))}
      </div>

      {rows.length === 0 ? <p className="py-10 text-center text-sm text-slate-400">No confirmed records{o.q || o.type ? ' match your filter' : ' yet'}.</p> : (
        <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-100">
          {rows.map((r) => {
            const out = r.tx_type === 'expense' || r.tx_type === 'restock';
            const due = Number(r.balance_due_ngn);
            return (
              <li key={r.id}>
                <details className="group">
                  <summary className="flex cursor-pointer list-none items-center gap-3 p-3 [&::-webkit-details-marker]:hidden">
                    <span className="text-xl" aria-hidden>{ICON[r.tx_type]}</span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[15px] font-medium">{r.description}</p>
                      <p className="truncate text-xs text-slate-500">{watDate(r.transaction_date)}{r.customers?.name ? ` · ${r.customers.name}` : ''}{r.payment_method ? ` · ${r.payment_method}` : ''}{r.source_channel ? ` · ${r.source_channel === 'web_form' ? 'via app' : 'via WhatsApp'}` : ''}</p>
                      {r.tx_type === 'sale' && due > 0 && <p className="text-xs font-medium text-alert">Owes {ngn(due)}</p>}
                    </div>
                    <div className="text-right">
                      <p className={`font-semibold ${out ? 'text-alert' : 'text-profit'}`}>{out ? '−' : '+'}{ngn(Number(r.total_amount_ngn))}</p>
                      <ChevronDown size={14} className="ml-auto mt-0.5 text-slate-400 transition-transform group-open:rotate-180" aria-hidden />
                    </div>
                  </summary>
                  <div className="space-y-2 bg-mist/60 px-3 pb-3 pt-2 text-sm">
                    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                      <dt className="text-slate-500">What</dt><dd className="break-words">{r.description}</dd>
                      <dt className="text-slate-500">Type</dt><dd>{TYPES[r.tx_type]}{r.category ? ` · ${r.category}` : ''}</dd>
                      <dt className="text-slate-500">Date</dt><dd>{watDate(r.transaction_date)}</dd>
                      {r.customers?.name && <><dt className="text-slate-500">Customer</dt><dd>{r.customers.name}</dd></>}
                      <dt className="text-slate-500">Total</dt><dd>{ngn(Number(r.total_amount_ngn))}</dd>
                      {r.tx_type === 'sale' && <><dt className="text-slate-500">Paid</dt><dd>{ngn(Number(r.amount_paid_ngn))}{r.payment_method ? ` (${r.payment_method})` : ''}</dd></>}
                      {r.tx_type === 'sale' && due > 0 && <><dt className="text-slate-500">Still owed</dt><dd className="font-medium text-alert">{ngn(due)}</dd></>}
                    </dl>
                    <div className="flex flex-wrap gap-2 pt-1">
                      {(r.tx_type === 'sale' || r.tx_type === 'debt_repayment') && <ReceiptActions id={r.id} bot={botNumber()} />}
                      {r.tx_type === 'sale' && due > 0 && (
                        <a href={waLink(botNumber(), 'CHASE')} target="_blank" rel="noopener" className="inline-flex items-center rounded-full bg-[#25D366] px-3 py-1.5 text-xs font-semibold text-white">Get payment reminders</a>
                      )}
                      <a href={waLink(botNumber(), `Fix this record: ${r.description} on ${watDate(r.transaction_date)}`)} target="_blank" rel="noopener" className="inline-flex items-center rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600">Something wrong? Tell me</a>
                      {(r.tx_type === 'sale' || r.tx_type === 'expense') && !r.tab_id && <Link href={`/entry?edit=${r.id}`} className="inline-flex items-center rounded-full border border-royal bg-white px-3 py-1.5 text-xs font-semibold text-royal">✏️ Edit this entry</Link>}
                      <RemoveEntry id={r.id} amount={ngn(Number(r.total_amount_ngn))} />
                    </div>
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
      )}
      {pages > 1 && (
        <div className="flex items-center justify-between pt-1 text-sm">
          {o.page > 1 ? <Link href={o.qs({ page: String(o.page - 1) })} className="rounded-lg border border-slate-200 px-4 py-2">← Newer</Link> : <span />}
          <span className="text-slate-400">Page {o.page} of {pages}</span>
          {o.page < pages ? <Link href={o.qs({ page: String(o.page + 1) })} className="rounded-lg border border-slate-200 px-4 py-2">Older →</Link> : <span />}
        </div>
      )}
    </>
  );
}

async function Debtors(bid: string, bizName: string) {
  const { data } = await db.from('customers').select('id, name, phone_number, outstanding_debt_ngn, debt_since')
    .eq('business_id', bid).gt('outstanding_debt_ngn', 0).order('outstanding_debt_ngn', { ascending: false }).limit(100);
  const list = data ?? [];
  const total = list.reduce((a, d) => a + Number(d.outstanding_debt_ngn), 0);
  if (!list.length) return <p className="py-10 text-center text-slate-500">🎉 Nobody owes you money.</p>;

  return (
    <>
      <p className="text-sm text-slate-500">{list.length} customer{list.length > 1 ? 's' : ''} owe you <b className="text-alert">{ngn(total)}</b></p>
      <ul className="space-y-2">
        {list.map((d) => {
          const days = d.debt_since ? Math.floor((Date.now() - new Date(d.debt_since as string).getTime()) / 86_400_000) : null;
          const first = String(d.name).split(' ')[0];
          const msg = `Hello ${first}, hope you're doing well 🙏. A gentle reminder of your outstanding balance of ${ngn(Number(d.outstanding_debt_ngn))} with ${bizName}. Kindly send it whenever you can and share the confirmation here. Thank you!`;
          return (
            <li key={d.id as string} className="flex items-center gap-3 rounded-2xl border border-slate-100 p-3">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{d.name as string}</p>
                <p className="text-xs text-slate-500">{days !== null ? `owing ${days} day${days === 1 ? '' : 's'}` : 'balance'}</p>
              </div>
              <p className="font-bold text-alert">{ngn(Number(d.outstanding_debt_ngn))}</p>
              <a href={waLink(waNumber(d.phone_number as string | null), msg)} target="_blank" rel="noopener" aria-label={`Send WhatsApp reminder to ${d.name}`}
                className="grid h-10 w-10 place-items-center rounded-full bg-[#25D366] text-white"><MessageCircle size={18} /></a>
            </li>
          );
        })}
      </ul>
      <p className="text-center text-xs text-slate-400">Customer with no saved number? WhatsApp lets you pick the contact.</p>
    </>
  );
}

async function Customers(bid: string, bizName: string, o: { q: string; filter: CustomerFilter }) {
  const [cs, tx] = await Promise.all([
    db.from('customers').select('id, name, phone_number, total_spent_ngn, outstanding_debt_ngn').eq('business_id', bid).order('total_spent_ngn', { ascending: false }).limit(1000),
    db.from('transactions').select('customer_id, transaction_date').eq('business_id', bid).eq('tx_type', 'sale').eq('status', 'confirmed').not('customer_id', 'is', null).order('transaction_date', { ascending: false }).limit(10000),
  ]);
  const last = new Map<string, string>();
  for (const t of tx.data ?? []) if (!last.has(t.customer_id as string)) last.set(t.customer_id as string, t.transaction_date as string);
  const all = customerRows((cs.data ?? []).map((c) => ({
    id: c.id as string, name: c.name as string, phone_number: (c.phone_number as string | null) ?? null,
    total_spent_ngn: Number(c.total_spent_ngn), outstanding_debt_ngn: Number(c.outstanding_debt_ngn),
  })), last);
  const n = countOf(all);
  const list = pick(all, o.filter, o.q);
  const bot = botNumber();
  const href = (filter: CustomerFilter) => `/ledger?${new URLSearchParams({ tab: 'customers', ...(filter !== 'all' ? { filter } : {}), ...(o.q ? { q: o.q } : {}) })}`;

  if (!all.length) {
    return (
      <div className="space-y-3 py-8 text-center">
        <p className="text-slate-500">No customers on your list yet. Add them here, or just name the buyer when you record a sale.</p>
        <Link href="/import" className="inline-block rounded-xl bg-royal px-4 py-2.5 text-sm font-semibold text-white">＋ Add customers</Link>
      </div>
    );
  }
  const chips: [CustomerFilter, string, number][] = [['all', 'Everyone', n.all], ['owing', 'Owing you', n.owing], ['quiet', 'Gone quiet', n.quiet]];
  return (
    <>
      <form action="/ledger" className="relative">
        <Search size={16} className="absolute left-3.5 top-3.5 text-slate-400" />
        <input name="q" defaultValue={o.q} placeholder="Search name or phone number" className="w-full rounded-xl border border-slate-200 py-3 pl-10 pr-3 text-base outline-none focus:border-accent" />
        <input type="hidden" name="tab" value="customers" />
        {o.filter !== 'all' && <input type="hidden" name="filter" value={o.filter} />}
      </form>
      <div className="no-scrollbar flex gap-2 overflow-x-auto text-sm">
        {chips.map(([f, label, count]) => (
          <Link key={f} href={href(f)} className={`shrink-0 rounded-full border px-4 py-2.5 ${o.filter === f ? 'border-royal bg-royal text-white' : 'border-slate-200 text-slate-600'}`}>{label} · {count}</Link>
        ))}
      </div>
      {o.filter === 'quiet' && n.quiet > 0 && <a href={waLink(bot, 'WIN BACK')} target="_blank" rel="noopener" className="flex items-center justify-center rounded-xl bg-[#25D366] py-3 text-sm font-semibold text-white">Get win-back messages for all {n.quiet} on WhatsApp</a>}
      {o.filter === 'owing' && n.owing > 0 && <a href={waLink(bot, 'CHASE')} target="_blank" rel="noopener" className="flex items-center justify-center rounded-xl bg-[#25D366] py-3 text-sm font-semibold text-white">Get payment reminders for all {n.owing} on WhatsApp</a>}

      {list.length === 0 ? <p className="py-10 text-center text-sm text-slate-400">{o.q ? 'Nobody matches that search.' : o.filter === 'owing' ? 'Nobody owes you. 🎉' : o.filter === 'quiet' ? 'Nobody has gone quiet. 🎉' : 'No customers yet.'}</p> : (
        <ul className="space-y-2">
          {list.map((c) => {
            const first = c.name.split(' ')[0];
            const msg = c.owing
              ? `Hello ${first}, this is ${bizName}. A small reminder about your balance of ${ngn(c.outstanding_debt_ngn)}. Please send it when you can, or tell me the day you will. Thank you 🙏`
              : c.quiet ? `Hello ${first}, it's been a while! 🙏 We miss you at ${bizName}. Come see what's new, or just reply to this message.`
              : `Hello ${first}, thank you for shopping with ${bizName}! 🙏 We really appreciate you.`;
            const link = waNumber(c.phone_number);
            return (
              <li key={c.id} className="flex items-center gap-3 rounded-2xl border border-slate-100 p-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{c.name}{c.quiet && <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">QUIET {c.daysSince}d</span>}</p>
                  <p className="text-xs text-slate-500">{ngn(c.total_spent_ngn)} spent · {c.daysSince === null ? 'no purchase yet' : c.daysSince < 1 ? 'bought today' : `last bought ${c.daysSince} day${c.daysSince === 1 ? '' : 's'} ago`}{c.owing && <> · <span className="text-alert">owes {ngn(c.outstanding_debt_ngn)}</span></>}</p>
                  {!link && <a href={waLink(bot, `${c.name}'s number is `)} target="_blank" rel="noopener" className="text-xs font-semibold text-royal underline">Add phone number</a>}
                </div>
                <a href={waLink(link, msg)} target="_blank" rel="noopener" aria-label={`Message ${c.name} on WhatsApp`} className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#25D366] text-white"><MessageCircle size={18} /></a>
              </li>
            );
          })}
        </ul>
      )}
      <Link href="/import" className="flex items-center justify-center rounded-xl bg-royal py-3 text-sm font-semibold text-white">＋ Add customers</Link>
      <a href="/api/customers/export" className="flex items-center justify-center gap-2 rounded-xl border border-slate-200 py-3 text-sm font-semibold text-royal"><Download size={16} /> Download all customers (CSV)</a>
      <p className="text-center text-xs text-slate-400">The green button opens WhatsApp with a message ready. Many customers to add? Type them in a list or upload an Excel or CSV file.</p>
    </>
  );
}

const STATE_BADGE = {
  out: ['OUT OF STOCK', 'bg-red-100 text-red-800'],
  low: ['RUNNING LOW', 'bg-amber-100 text-amber-800'],
  slow: ['NOT MOVING', 'bg-slate-200 text-slate-700'],
} as const;

async function Stock(bid: string) {
  const { data } = await db.from('products').select('id, name, sku_code, cost_price_ngn, selling_price_ngn, stock_qty, last_sold_at')
    .eq('business_id', bid).order('name').limit(500);
  const bot = botNumber();
  const rows: StockRow[] = (data ?? []).map((p) => ({
    id: p.id as string, name: p.name as string, sku_code: p.sku_code as string, cost_price_ngn: Number(p.cost_price_ngn),
    selling_price_ngn: Number(p.selling_price_ngn), stock_qty: Number(p.stock_qty), last_sold_at: (p.last_sold_at as string | null) ?? null,
  }));
  if (!rows.length) {
    return (
      <div className="space-y-3 py-8 text-center">
        <p className="text-slate-500">No products yet. Add them here, or upload your price list (Excel or CSV) and I’ll set up your stock in one go.</p>
        <Link href="/import?tab=products" className="inline-block rounded-xl bg-royal px-4 py-2.5 text-sm font-semibold text-white">＋ Add products</Link>
      </div>
    );
  }
  const sum = stockSummary(rows);
  const list = sortStock(rows);
  return (
    <>
      <div className="rounded-2xl bg-mist p-4">
        <p className="text-xs text-slate-500">Money sitting in your stock (at cost)</p>
        <p className="text-2xl font-bold">{ngn(sum.tied)}</p>
        <p className="mt-1 text-xs text-slate-600">
          {sum.out > 0 && <b className="text-alert">{sum.out} out of stock · </b>}
          {sum.low > 0 && <b className="text-amber-700">{sum.low} running low · </b>}
          {sum.slow > 0 ? <><b>{ngn(sum.slowValue)}</b> not moving for 3+ weeks</> : 'nothing stuck'}
        </p>
      </div>
      <Link href="/import?tab=products" className="flex items-center justify-center rounded-xl bg-royal py-2.5 text-sm font-semibold text-white">＋ Add or update products</Link>
      {sum.slow > 0 && <a href={waLink(bot, 'PROMO')} target="_blank" rel="noopener" className="flex items-center justify-center rounded-xl bg-[#25D366] py-2.5 text-sm font-semibold text-white">Turn stuck stock into cash on WhatsApp</a>}
      <ul className="space-y-2">
        {list.map((p) => {
          const st = stockState(p);
          const m = marginPct(p);
          const badge = st === 'ok' ? null : STATE_BADGE[st];
          return (
            <li key={p.id} className="flex items-center gap-3 rounded-2xl border border-slate-100 p-3">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{p.name}{badge && <span className={`ml-2 rounded-full px-2 py-0.5 text-[10px] font-semibold ${badge[1]}`}>{badge[0]}</span>}</p>
                <p className="text-xs text-slate-500">
                  {p.stock_qty} left · sells {ngn(p.selling_price_ngn)} · cost {ngn(p.cost_price_ngn)}
                  {m !== null && (m < 0 ? <> · <span className="text-alert">losing {Math.abs(m)}% per item</span></> : <> · {m}% profit</>)}
                </p>
              </div>
              {(st === 'out' || st === 'low') && (
                <a href={waLink(bot, `I restocked ${p.name}: `)} target="_blank" rel="noopener" aria-label={`Record restock of ${p.name} on WhatsApp`} className="rounded-full bg-royal px-3 py-2 text-xs font-semibold text-white">Restock</a>
              )}
            </li>
          );
        })}
      </ul>
      <p className="text-center text-xs text-slate-400">To change many prices or counts at once, send your updated Excel or CSV on WhatsApp.</p>
    </>
  );
}
