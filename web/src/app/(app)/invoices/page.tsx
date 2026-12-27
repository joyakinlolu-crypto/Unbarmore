import InvoicesBoard from '@/components/InvoicesBoard';
import { requireSession } from '@/lib/auth';
import { botConfigured } from '@/lib/botApi';

export const metadata = { title: 'Invoices' };
export const dynamic = 'force-dynamic';

export default async function Invoices() {
  const { readOnly, business } = await requireSession();
  return (
    <main className="space-y-4 p-4">
      <header><h1 className="text-2xl font-extrabold">Invoices</h1><p className="text-sm text-slate-500">Tell a customer what it will cost, with your logo and bank details. When they pay, tap Paid and it becomes your sale.</p></header>
      {readOnly ? <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Read-only admin view: nothing can be changed here.</p>
        : !botConfigured() ? <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Invoices in the app are not switched on yet. Please use WhatsApp for now.</p>
        : <>{!business.pay_details && (
            <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">🏦 Your invoices do not show where to pay yet. <a href="/settings#bank" className="font-semibold underline">Add your bank details</a> so customers can pay straight from the invoice.</p>
          )}<InvoicesBoard /></>}
    </main>
  );
}
