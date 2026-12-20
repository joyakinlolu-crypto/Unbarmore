import Link from 'next/link';
import EntryForm from '@/components/EntryForm';
import { editStart, type SavedRow } from '@/lib/entryRules';
import { requireSession } from '@/lib/auth';
import { botConfigured } from '@/lib/botApi';
import { db } from '@/lib/supabase';
import { botNumber } from '@/lib/whatsapp';

export const metadata = { title: 'New entry' };
export const dynamic = 'force-dynamic';

export default async function NewEntry({ searchParams }: { searchParams: Promise<{ edit?: string }> }) {
  const { business: b, readOnly } = await requireSession();
  const wanted = (await searchParams).edit;
  // Correcting a saved entry: only a sale or an expense of this shop that is still saved. The bot checks everything again when it is saved.
  let edit = null, editProblem: string | null = null;
  if (wanted) {
    const { data: row } = /^[0-9a-f-]{36}$/i.test(wanted) ? await db.from('transactions').select('id, tx_type, description, category, quantity, total_amount_ngn, amount_paid_ngn, payment_method, transaction_date, status, tab_id, customers(name)').eq('id', wanted).eq('business_id', b.id).maybeSingle() : { data: null };
    const r = row as (SavedRow & { status: string; tab_id: string | null }) | null;
    edit = r && r.status === 'confirmed' && !r.tab_id ? editStart(r) : null;
    if (!edit) editProblem = 'That entry can not be corrected here. It may be removed already, from a room bill, or a customer payment. Remove it and enter the right one.';
  }
  const { data } = await db.from('customers').select('name, outstanding_debt_ngn').eq('business_id', b.id).order('name').limit(500);
  const rows = (data ?? []) as { name: string; outstanding_debt_ngn: string | number }[];
  const owing = rows.filter((c) => Number(c.outstanding_debt_ngn) > 0).sort((a, c) => Number(c.outstanding_debt_ngn) - Number(a.outstanding_debt_ngn)).map((c) => ({ name: c.name, owes: Number(c.outstanding_debt_ngn) }));
  return (
    <main className="space-y-4 p-4">
      <header>
        <h1 className="text-2xl font-extrabold">{wanted ? 'Correct an entry' : 'New entry'}</h1>
        <p className="text-sm text-slate-500">Record a sale, an expense or a customer who paid. Busy? You can still just <a className="font-semibold text-accent underline" href={`https://wa.me/${botNumber()}?text=${encodeURIComponent('Hi')}`} target="_blank" rel="noopener">send it on WhatsApp</a>. It lands in the same place.</p>
      </header>
      {editProblem ? <p className="space-y-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{editProblem} <Link href="/ledger" className="font-semibold underline">Back to my money</Link></p>
        : readOnly ? <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Read-only admin view: nothing can be recorded here.</p>
        : !botConfigured() ? <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Recording in the app is not switched on yet. Please send your entries on WhatsApp for now.</p>
        : <EntryForm customers={rows.map((c) => c.name)} owing={owing} bot={botNumber()} edit={edit ?? undefined} />}
    </main>
  );
}
