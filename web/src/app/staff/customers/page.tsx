import Link from 'next/link';
import { requireStaffSession } from '@/lib/auth';
import { db } from '@/lib/supabase';

export const metadata = { title: 'Customers' };
export const dynamic = 'force-dynamic';

/**
 * The NAMES of the shop's customers, and nothing else: no spend, no phone number, no balance. Only when the owner has switched it on (STAFF CUSTOMERS ON).
 * The switch is read from the signed-in session's own business, and when it is off no customer is even read from the database.
 */
export default async function StaffCustomers({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const s = await requireStaffSession();
  const on = s.business.staff_can_see_customer_names === true;
  const q = String((await searchParams).q ?? '').trim().slice(0, 40);
  let names: string[] = [];
  if (on) {
    let query = db.from('customers').select('name').eq('business_id', s.business_id).order('name').limit(500);
    if (q) query = query.ilike('name', `%${q.replace(/[%_,()]/g, ' ')}%`);
    names = ((await query).data ?? []).map((c) => String((c as { name: string }).name));
  }
  return (
    <main className="space-y-4 p-4">
      <Link href="/staff" className="text-sm font-semibold text-royal">← My page</Link>
      <header><h1 className="text-2xl font-extrabold">Customers</h1><p className="text-sm text-slate-500">Names only, so you can write them right when you record a sale.</p></header>
      {!on ? <p className="rounded-xl bg-amber-50 p-4 text-sm text-amber-900">The owner has not allowed staff to see the customer list. You can still type the buyer&apos;s name when you record a sale.</p> : (<>
        <form className="flex gap-2" role="search"><input name="q" defaultValue={q} placeholder="Search a name" className="w-full rounded-xl border border-slate-200 px-4 py-3 text-base outline-none focus:border-accent" /><button className="rounded-xl bg-royal px-5 font-semibold text-white">Search</button></form>
        {names.length === 0 ? <p className="rounded-xl bg-mist p-4 text-center text-sm text-slate-500">{q ? 'No customer matches that.' : 'No customers on the list yet.'}</p> : (
          <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-100">{names.map((n) => <li key={n} className="p-3 font-medium">{n}</li>)}</ul>
        )}
      </>)}
    </main>
  );
}
