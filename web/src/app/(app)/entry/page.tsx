import EntryForm from '@/components/EntryForm';
import { requireSession } from '@/lib/auth';
import { botConfigured } from '@/lib/botApi';
import { db } from '@/lib/supabase';
import { botNumber } from '@/lib/whatsapp';

export const metadata = { title: 'New entry' };
export const dynamic = 'force-dynamic';

export default async function NewEntry() {
  const { business: b, readOnly } = await requireSession();
  const { data } = await db.from('customers').select('name, outstanding_debt_ngn').eq('business_id', b.id).order('name').limit(500);
  const rows = (data ?? []) as { name: string; outstanding_debt_ngn: string | number }[];
  const owing = rows.filter((c) => Number(c.outstanding_debt_ngn) > 0).sort((a, c) => Number(c.outstanding_debt_ngn) - Number(a.outstanding_debt_ngn)).map((c) => ({ name: c.name, owes: Number(c.outstanding_debt_ngn) }));
  return (
    <main className="space-y-4 p-4">
      <header>
        <h1 className="text-2xl font-extrabold">New entry</h1>
        <p className="text-sm text-slate-500">Record a sale, an expense or a customer who paid. Busy? You can still just <a className="font-semibold text-accent underline" href={`https://wa.me/${botNumber()}?text=${encodeURIComponent('Hi')}`} target="_blank" rel="noopener">send it on WhatsApp</a>. It lands in the same place.</p>
      </header>
      {readOnly ? <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Read-only admin view: nothing can be recorded here.</p>
        : !botConfigured() ? <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Recording in the app is not switched on yet. Please send your entries on WhatsApp for now.</p>
        : <EntryForm customers={rows.map((c) => c.name)} owing={owing} bot={botNumber()} />}
    </main>
  );
}
