import Link from 'next/link';
import { requireStaffSession } from '@/lib/auth';
import { ngn } from '@/lib/format';
import { db } from '@/lib/supabase';

export const metadata = { title: 'Products' };
export const dynamic = 'force-dynamic';

/**
 * What a staff member needs to answer a customer: the name, the selling price and how many are in stock. Never what an item cost, its margin or its profit:
 * those columns are not even read here.
 */
export default async function StaffProducts({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const s = await requireStaffSession();
  const q = String((await searchParams).q ?? '').trim().slice(0, 40);
  let query = db.from('products').select('name, selling_price_ngn, stock_qty').eq('business_id', s.business_id).order('name').limit(500);
  if (q) query = query.ilike('name', `%${q.replace(/[%_,()]/g, ' ')}%`);
  const { data } = await query;
  const rows = ((data ?? []) as { name: string; selling_price_ngn: string | number; stock_qty: string | number }[]).map((p) => ({ name: p.name, price: Number(p.selling_price_ngn), stock: Number(p.stock_qty) }));
  return (
    <main className="space-y-4 p-4">
      <Link href="/staff" className="text-sm font-semibold text-royal">← My page</Link>
      <header><h1 className="text-2xl font-extrabold">Products</h1><p className="text-sm text-slate-500">The price to tell customers, and how many are left.</p></header>
      <form className="flex gap-2" role="search"><input name="q" defaultValue={q} placeholder="Search a product" className="w-full rounded-xl border border-slate-200 px-4 py-3 text-base outline-none focus:border-accent" /><button className="rounded-xl bg-royal px-5 font-semibold text-white">Search</button></form>
      {rows.length === 0 ? <p className="rounded-xl bg-mist p-4 text-center text-sm text-slate-500">{q ? 'No product matches that.' : 'No products on the list yet.'}</p> : (
        <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-100">
          {rows.map((p) => (
            <li key={p.name} className="flex items-center justify-between gap-3 p-3">
              <div className="min-w-0"><p className="truncate font-medium">{p.name}</p><p className={`text-xs ${p.stock <= 0 ? 'font-semibold text-alert' : p.stock <= 2 ? 'font-semibold text-amber-700' : 'text-slate-500'}`}>{p.stock <= 0 ? 'Out of stock' : `${p.stock} in stock${p.stock <= 2 ? ' · running low' : ''}`}</p></div>
              <b className="shrink-0">{p.price > 0 ? ngn(p.price) : 'No price yet'}</b>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
