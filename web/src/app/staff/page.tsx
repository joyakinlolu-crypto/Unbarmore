import Link from 'next/link';
import EntryForm from '@/components/EntryForm';
import ReceiptActions from '@/components/ReceiptActions';
import AutoRefresh from '@/components/AutoRefresh';
import { requireStaffSession } from '@/lib/auth';
import { botConfigured } from '@/lib/botApi';
import { ngn, watDayStart } from '@/lib/format';
import { db } from '@/lib/supabase';
import { botNumber } from '@/lib/whatsapp';

export const metadata = { title: 'My page' };
export const dynamic = 'force-dynamic';

const LABEL: Record<string, string> = { sale: 'Sale', debt_repayment: 'Customer paid', expense: 'Expense', restock: 'Restock' };

/**
 * A staff member's page. It shows ONLY the entries this person recorded today (never the shop's totals, profit, debts or customers), and a form that records a sale or a
 * customer payment (and an expense, when the owner has allowed staff to). The WhatsApp side applies the real permissions again on every save.
 */
export default async function StaffHome() {
  const s = await requireStaffSession();
  const { data: me } = await db.from('business_users').select('full_name').eq('id', s.sub).eq('business_id', s.business_id).maybeSingle();
  const { data } = await db.from('transactions').select('id, tx_type, description, total_amount_ngn, amount_paid_ngn, created_at, customers(name)')
    .eq('business_id', s.business_id).eq('logged_by_user_id', s.sub).eq('status', 'confirmed').gte('transaction_date', watDayStart().toISOString())
    .order('created_at', { ascending: false }).limit(40);
  const mine = (data ?? []) as unknown as { id: string; tx_type: string; description: string; total_amount_ngn: string | number; amount_paid_ngn: string | number; created_at: string; customers: { name: string } | null }[];
  const canExpense = s.business.staff_can_record_expenses_and_restock === true;
  // Customer names for the sale form's suggestions: only when the owner allowed it, and only the names.
  const namesOn = s.business.staff_can_see_customer_names === true;
  const names = namesOn ? (((await db.from('customers').select('name').eq('business_id', s.business_id).order('name').limit(500)).data ?? []) as { name: string }[]).map((c) => c.name) : [];
  const first = String(me?.full_name ?? '').split(' ')[0];
  return (
    <main className="space-y-5 p-4">
      <AutoRefresh />
      <header>
        <h1 className="text-2xl font-extrabold">{first ? `Hi ${first} 👋` : 'Hi 👋'}</h1>
        <p className="text-sm text-slate-500">Record a sale or a payment. The owner is told about every entry you save.</p>
      </header>
      <div className="grid grid-cols-2 gap-2">
        <Link href="/staff/products" className="rounded-2xl border border-royal bg-white p-4 text-center font-bold text-royal">📦 Products</Link>
        <Link href="/staff/customers" className="rounded-2xl border border-royal bg-white p-4 text-center font-bold text-royal">👥 Customers</Link>
      </div>
      {s.business.tabs_enabled === true && <Link href="/staff/rooms" className="flex items-center justify-between rounded-2xl border border-royal bg-white p-4 font-bold text-royal"><span>🛏️ Room bills</span><span>Open →</span></Link>}
      {!botConfigured()
        ? <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Recording in the app is not switched on yet. Please send your entries on WhatsApp for now.</p>
        : <EntryForm staff customers={namesOn ? names : []} owing={[]} bot={botNumber()} kinds={canExpense ? ['sale', 'customer_paid', 'expense'] : ['sale', 'customer_paid']} />}
      <section aria-label="What I recorded today">
        <h2 className="mb-2 text-lg font-bold">What I recorded today</h2>
        {mine.length === 0 ? <p className="rounded-xl bg-mist p-4 text-sm text-slate-500">Nothing yet today.</p> : (
          <ul className="space-y-2">
            {mine.map((t) => (
              <li key={t.id} className="rounded-2xl border border-slate-200 bg-white p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0"><p className="truncate text-sm font-semibold">{t.description}</p><p className="text-xs text-slate-500">{LABEL[t.tx_type] ?? t.tx_type}{t.customers?.name ? ` · ${t.customers.name}` : ''}</p></div>
                  <b className="shrink-0 text-sm">{ngn(Number(t.total_amount_ngn))}</b>
                </div>
                {(t.tx_type === 'sale' || t.tx_type === 'debt_repayment') && <div className="mt-2"><ReceiptActions id={t.id} bot={botNumber()} /></div>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
