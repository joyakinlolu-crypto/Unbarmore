import ImportForm from '@/components/ImportForm';
import { requireSession } from '@/lib/auth';
import { botConfigured } from '@/lib/botApi';
import { db } from '@/lib/supabase';
import { botNumber } from '@/lib/whatsapp';

export const metadata = { title: 'Add customers & products' };
export const dynamic = 'force-dynamic';

export default async function Import({ searchParams }: { searchParams: Promise<{ tab?: string; costs?: string }> }) {
  const { readOnly, business } = await requireSession();
  const sp = await searchParams;
  // "Add my cost prices": the products that have none yet, listed with their price and stock, so the owner only types the cost column.
  const wantCosts = sp.costs === '1' && !readOnly;
  const missing = wantCosts ? (((await db.from('products').select('name, selling_price_ngn, stock_qty, cost_price_ngn').eq('business_id', business.id).lte('cost_price_ngn', 0).order('name').limit(60)).data ?? []) as { name: string; selling_price_ngn: string | number; stock_qty: string | number }[]) : [];
  const prefill = missing.map((p) => ({ name: p.name, price: Number(p.selling_price_ngn) > 0 ? String(Number(p.selling_price_ngn)) : '', cost: '', qty: Number(p.stock_qty) > 0 ? String(Number(p.stock_qty)) : '' }));
  return (
    <main className="space-y-4 p-4">
      <header>
        <h1 className="text-2xl font-extrabold">Add customers & products</h1>
        <p className="text-sm text-slate-500">Type your list, or upload the one you already have. I show you what I read before anything is saved. Have a notebook instead? <a className="font-semibold text-accent underline" href={`https://wa.me/${botNumber()}?text=${encodeURIComponent('IMPORT PHOTO')}`} target="_blank" rel="noopener">Send a photo of the page on WhatsApp</a>.</p>
      </header>
      {readOnly ? <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Read-only admin view: nothing can be added here.</p>
        : !botConfigured() ? <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Adding in the app is not switched on yet. Please send your list on WhatsApp for now.</p>
        : <ImportForm initial={sp.tab === 'products' || wantCosts ? 'products' : 'customers'} prefill={prefill} />}
    </main>
  );
}
