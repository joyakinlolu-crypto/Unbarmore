'use client';
import { useActionState } from 'react';
import { savePayDetails, type SaveResult } from './actions';

/** Where customers pay: printed as "Pay to" on every invoice. */
export default function PayDetailsForm({ current }: { current: string }) {
  const [res, action, pending] = useActionState<SaveResult | null, FormData>(savePayDetails, null);
  return (
    <form action={action} id="bank" className="space-y-3">
      <label className="block text-sm font-medium">Bank details for invoices
        <span className="block text-xs font-normal text-slate-500">Bank, 10-digit account number and account name. It prints as <b>Pay to</b> on every invoice.</span>
        <input name="pay" defaultValue={current} placeholder="GTBank 0123456789 Ada Fabrics" maxLength={160} className="mt-1 w-full rounded-xl border border-slate-200 px-4 py-3 text-base outline-none focus:border-accent" />
      </label>
      {!current && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Your invoices do not show where to pay yet. Customers then have to ask you, and some never do.</p>}
      <button disabled={pending} className="w-full rounded-xl border border-royal py-3 font-semibold text-royal disabled:opacity-50">{pending ? 'Saving…' : 'Save bank details'}</button>
      {res && <p role="status" className={`text-sm ${res.ok ? 'text-profit' : 'text-alert'}`}>{res.message}</p>}
    </form>
  );
}
