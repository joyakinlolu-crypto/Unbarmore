'use client';
import { useActionState, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { removeEntry, type RemoveResult } from '@/app/(app)/ledger/actions';

/** Remove an older entry, in two steps (a tap cannot remove anything by accident). */
export default function RemoveEntry({ id, amount }: { id: string; amount: string }) {
  const [asking, setAsking] = useState(false);
  const [res, action, pending] = useActionState<RemoveResult | null, FormData>(removeEntry, null);
  if (res?.ok) return <p role="status" className="w-full text-xs font-medium text-profit">{res.message}</p>;
  if (!asking) {
    return (
      <button type="button" onClick={() => setAsking(true)} className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-alert">
        <Trash2 size={12} aria-hidden /> Remove this entry
      </button>
    );
  }
  return (
    <form action={action} className="w-full space-y-2 rounded-xl border border-alert/30 bg-white p-3">
      <input type="hidden" name="id" value={id} />
      <p className="text-sm font-medium">Remove {amount}?</p>
      <p className="text-xs text-slate-500">Your sales, stock and customer balances are corrected. Anything saved in the same message is removed too. It stays in your records as removed. Money already received for a sale stays as its own entry.</p>
      <div className="flex gap-2">
        <button disabled={pending} className="rounded-full bg-alert px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">{pending ? 'Removing…' : 'Yes, remove'}</button>
        <button type="button" onClick={() => setAsking(false)} className="rounded-full border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600">Keep it</button>
      </div>
      {res && !res.ok && <p role="alert" className="text-xs text-alert">{res.message}</p>}
    </form>
  );
}
