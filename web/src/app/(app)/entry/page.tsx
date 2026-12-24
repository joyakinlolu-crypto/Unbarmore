import Link from 'next/link';
import { isPlaceholderName } from '@/lib/placeholderName';
import EntryForm from '@/components/EntryForm';
import { editStart, type SavedRow } from '@/lib/entryRules';
import { requireSession } from '@/lib/auth';
import { botConfigured } from '@/lib/botApi';
import { db } from '@/lib/supabase';
import { botNumber } from '@/lib/whatsapp';

export const metadata = { title: 'New entry' };
export const dynamic = 'force-dynamic';

export default async function NewEntry({ searchParams }: { searchParams: Promise<{ edit?: string; type?: string }> }) {
  const { business: b, readOnly } = await requireSession();
  const sp = await searchParams;
  const wanted = sp.edit;
  // Keyed below by what was tapped: going from "Record a sale" to "Record an expense" reuses this page, and without a fresh form it would stay on Sale.
  const start = sp.type === 'expense' || sp.type === 'customer_paid' ? sp.type : 'sale';      // the + sheet and the Home tiles open the form on what was tapped
  // Correcting a saved entry: only a sale or an expense of this shop that is still saved. The bot checks everything again when it is saved.
  let edit = null, editProblem: string | null = null;
  if (wanted) {
    const { data: row } = /^[0-9a-f-]{36}$/i.test(wanted) ? await db.from('transactions').select('id, batch_id, tx_type, description, category, quantity, total_amount_ngn, amount_paid_ngn, payment_method, transaction_date, status, tab_id, customers(name)').eq('id', wanted).eq('business_id', b.id).maybeSingle() : { data: null };
    const r = row as (SavedRow & { status: string; tab_id: string | null; batch_id: string }) | null;
    edit = r && r.status === 'confirmed' && !r.tab_id ? editStart(r) : null;
    if (!edit) editProblem = 'That entry can not be corrected here. It may be removed already, from a room bill, or a customer payment. Remove it and enter the right one.';
    // Saved together with others: the others stay exactly as they are, but only sales and expenses can be carried over (the bot decides again when it is saved).
    if (edit && r) {
      const { data: sib } = await db.from('transactions').select('id, tx_type, tab_id').eq('business_id', b.id).eq('batch_id', r.batch_id).eq('status', 'confirmed').limit(50);
      const others = ((sib ?? []) as { id: string; tx_type: string; tab_id: string | null }[]).filter((x) => x.id !== r.id);
      if (others.some((x) => x.tab_id || (x.tx_type !== 'sale' && x.tx_type !== 'expense'))) { edit = null; editProblem = `That entry was saved together with ${others.some((x) => x.tx_type === 'restock') ? 'stock you bought' : others.some((x) => x.tx_type === 'debt_repayment') ? 'a customer payment' : 'an entry that can not be repeated'}, so it can not be corrected on its own. Remove them and enter the right ones.`; }
      else if (edit) edit = { ...edit, together: others.length };
    }
  }
  const { data } = await db.from('customers').select('name, outstanding_debt_ngn').eq('business_id', b.id).order('name').limit(500);
  const rows = (data ?? []) as { name: string; outstanding_debt_ngn: string | number }[];
  const owing = rows.filter((c) => Number(c.outstanding_debt_ngn) > 0 && !isPlaceholderName(c.name)).sort((a, c) => Number(c.outstanding_debt_ngn) - Number(a.outstanding_debt_ngn)).map((c) => ({ name: c.name, owes: Number(c.outstanding_debt_ngn) }));
  return (
    <main className="space-y-4 p-4">
      <header>
        <h1 className="text-2xl font-extrabold">{wanted ? 'Correct an entry' : 'New entry'}</h1>
        <p className="text-sm text-slate-500">Record a sale, an expense or a customer who paid. Busy? You can still just <a className="font-semibold text-accent underline" href={`https://wa.me/${botNumber()}?text=${encodeURIComponent('Hi')}`} target="_blank" rel="noopener">send it on WhatsApp</a>. It lands in the same place.</p>
      </header>
      {editProblem ? <p className="space-y-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{editProblem} <Link href="/ledger" className="font-semibold underline">Back to my money</Link></p>
        : readOnly ? <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Read-only admin view: nothing can be recorded here.</p>
        : !botConfigured() ? <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Recording in the app is not switched on yet. Please send your entries on WhatsApp for now.</p>
        : <EntryForm key={`${start}:${wanted ?? ''}`} customers={rows.map((c) => c.name)} owing={owing} bot={botNumber()} edit={edit ?? undefined} start={start} />}
    </main>
  );
}
