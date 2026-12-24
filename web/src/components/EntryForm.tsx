'use client';
import Link from 'next/link';
import ReceiptActions from '@/components/ReceiptActions';
import { useMemo, useRef, useState } from 'react';
import { buildEntry, CATEGORIES, entryProblem, naira, paidNow as paidNowOf, whole, type EditStart, type FormState, type Kind, type Method, type Paid } from '@/lib/entryRules';

export interface OwingCustomer { name: string; owes: number }
const newId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40).padEnd(8, 'x');
const lagosToday = () => new Date(Date.now() + 3_600_000).toISOString().slice(0, 10);
const lagosDaysAgo = (n: number) => new Date(Date.now() + 3_600_000 - n * 86_400_000).toISOString().slice(0, 10);

interface Saved { saved: { id?: string; type?: string; description: string; total_ngn: number; paid_ngn: number; owed_ngn: number }[]; notes: string[]; message: string }

/** `staff`: a staff member's form. No list of customers or what they owe, no other day, and only the kinds they may record (the WhatsApp side checks it again). */
/** `edit`: the owner is correcting a saved sale or expense. The form starts with what was saved; saving puts the corrected version in and takes the old one out. */
export default function EntryForm({ customers, owing, bot, staff = false, kinds, edit, start }: { customers: string[]; owing: OwingCustomer[]; bot?: string | null; staff?: boolean; kinds?: Kind[]; start?: Kind; edit?: EditStart }) {
  const [kind, setKind] = useState<Kind>(edit?.kind ?? (start && (!kinds || kinds.includes(start)) ? start : 'sale'));
  const [item, setItem] = useState(edit?.item ?? ''); const [qty, setQty] = useState(edit?.qty ?? '1'); const [amount, setAmount] = useState(edit?.amount ?? '');
  const [paid, setPaid] = useState<Paid>(edit?.paid ?? 'full'); const [paidAmt, setPaidAmt] = useState(edit?.paidAmt ?? '');
  const [method, setMethod] = useState<Method>(edit?.method ?? 'cash'); const [customer, setCustomer] = useState(edit?.customer ?? '');
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>(edit?.category ?? 'Other'); const [note, setNote] = useState(edit?.note ?? '');
  const [debtor, setDebtor] = useState(owing[0]?.name ?? ''); const [date, setDate] = useState(edit?.date ?? lagosToday());
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const [repeat, setRepeat] = useState<string | null>(null); const [done, setDone] = useState<Saved | null>(null);
  // One id per attempt: a double tap or a retry on a bad connection saves ONCE. A fresh id only after a save, or after an edit.
  const requestId = useRef(newId());
  const edited = () => { requestId.current = newId(); setError(null); setRepeat(null); };

  const state: FormState = { kind, item, qty, amount, paid, paidAmt, method, customer, category, note, debtor, date, today: lagosToday() };
  const total = whole(amount), paidNow = paidNowOf(state);
  const owedBy = owing.find((o) => o.name === debtor);
  const problem = useMemo(() => entryProblem(state, owing), [kind, item, qty, amount, paid, paidAmt, customer, debtor, owing]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save(allowRepeat = false) {
    if (problem) { setError(problem); return; }
    setBusy(true); setError(null);
    try {
      const r = await fetch('/api/entries', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ request_id: requestId.current, allow_repeat: allowRepeat, entry: buildEntry(state), ...(edit ? { replace_transaction_id: edit.id } : {}) }) });
      const j = (await r.json().catch(() => ({}))) as Partial<Saved> & { ok?: boolean; code?: string; message?: string; repeat?: string };
      if (r.ok && j.ok) { setDone({ saved: j.saved ?? [], notes: j.notes ?? [], message: j.message ?? 'Saved ✅' }); }
      else if (j.code === 'repeat') { setRepeat(j.repeat ?? 'This looks like an entry you already saved.'); }
      else setError(j.message ?? 'We could not save that. Nothing was recorded. Please try again.');
    } catch { setError('No connection. Nothing was recorded. Please check your data and try again.'); }
    setBusy(false);
  }
  function again() { setDone(null); setItem(''); setQty('1'); setAmount(''); setPaid('full'); setPaidAmt(''); setCustomer(''); setNote(''); setDate(lagosToday()); requestId.current = newId(); }

  const field = 'mt-1 w-full rounded-xl border border-slate-200 px-4 py-3 text-base outline-none focus:border-accent focus:ring-2 focus:ring-accent/20';
  const chip = (on: boolean) => `flex-1 rounded-xl border px-3 py-2.5 text-center text-sm font-semibold ${on ? 'border-royal bg-royal text-white' : 'border-slate-200 text-slate-600'}`;

  if (done) return (
    <section className="space-y-4 rounded-3xl border border-emerald-200 bg-emerald-50 p-5" role="status">
      <p className="text-lg font-extrabold text-profit">{done.message}</p>
      <ul className="space-y-1 text-sm">{done.saved.map((s) => <li key={s.description}>• {s.description}: <b>{naira(s.total_ngn)}</b>{s.owed_ngn > 0 ? ` (${naira(s.paid_ngn)} paid, ${naira(s.owed_ngn)} still owed)` : ''}</li>)}</ul>
      {done.notes.map((n) => <p key={n} className="text-sm text-profit">🎯 {n}</p>)}
      {done.saved.filter((s) => s.id && (s.type === 'sale' || s.type === 'debt_repayment')).slice(0, 1).map((s) => <ReceiptActions key={s.id} id={s.id!} bot={bot} />)}
      <div className={`grid gap-2 ${staff ? '' : 'grid-cols-2'}`}>
        {edit ? <Link href="/entry" className="rounded-xl bg-accent py-3 text-center font-bold text-white">Add a new entry</Link> : <button onClick={again} className="rounded-xl bg-accent py-3 font-bold text-white">Add another</button>}
        {!staff && <Link href="/ledger" className="rounded-xl border border-accent py-3 text-center font-bold text-accent">See my money</Link>}
      </div>
    </section>
  );

  return (
    <form onSubmit={(e) => { e.preventDefault(); void save(false); }} onChange={edited} className="space-y-4">
      {edit && <p className="rounded-xl bg-blue-50 p-3 text-sm text-royal">✏️ <b>Correcting a saved entry.</b> Change what is wrong and save. The corrected version replaces the old one, and your sales, stock and balances are put right.{edit.together ? ` It was saved together with ${edit.together} other ${edit.together === 1 ? 'entry' : 'entries'}. ${edit.together === 1 ? 'That one stays' : 'Those stay'} exactly as ${edit.together === 1 ? 'it is' : 'they are'}.` : ''}</p>}
      <div className="flex gap-2" role="tablist" aria-label="What happened">
        {([['sale', 'Sale'], ['expense', 'Expense'], ['customer_paid', 'Customer paid']] as const).filter(([k]) => (!kinds || kinds.includes(k)) && (!edit || k === edit.kind)).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={kind === k} onClick={() => { setKind(k); edited(); }} className={chip(kind === k)}>{l}</button>
        ))}
      </div>

      {kind === 'sale' && (<>
        <label className="block text-sm font-medium">What did you sell?<input value={item} onChange={(e) => setItem(e.target.value)} maxLength={80} placeholder="e.g. Lace" className={field} /></label>
        <div className="grid grid-cols-3 gap-3">
          <label className="block text-sm font-medium">How many<input value={qty} onChange={(e) => setQty(e.target.value)} inputMode="decimal" className={field} /></label>
          <label className="col-span-2 block text-sm font-medium">Total price (₦)<input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="numeric" placeholder="50,000" className={field} /></label>
        </div>
        <div><p className="text-sm font-medium">Did the customer pay?</p>
          <div className="mt-1 flex gap-2">{([['full', 'Paid in full'], ['part', 'Paid part'], ['none', 'Not paid yet']] as const).map(([k, l]) => <button key={k} type="button" onClick={() => { setPaid(k); edited(); }} className={chip(paid === k)}>{l}</button>)}</div>
        </div>
        {paid === 'part' && <label className="block text-sm font-medium">Paid now (₦)<input value={paidAmt} onChange={(e) => setPaidAmt(e.target.value)} inputMode="numeric" className={field} /></label>}
        {paid !== 'full' && (
          <label className="block text-sm font-medium">Customer who owes the balance<input value={customer} onChange={(e) => setCustomer(e.target.value)} list="customer-names" maxLength={60} placeholder="Name" className={field} /></label>
        )}
        {paid === 'full' && <label className="block text-sm font-medium">Customer name <span className="font-normal text-slate-400">(optional, helps you bring them back later)</span><input value={customer} onChange={(e) => setCustomer(e.target.value)} list="customer-names" maxLength={60} className={field} /></label>}
      </>)}

      {kind === 'expense' && (<>
        <label className="block text-sm font-medium">What was it for?
          <select value={category} onChange={(e) => setCategory(e.target.value as (typeof CATEGORIES)[number])} className={field}>{CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></label>
        <label className="block text-sm font-medium">Note <span className="font-normal text-slate-400">(optional)</span><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={80} className={field} /></label>
        <label className="block text-sm font-medium">Amount (₦)<input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="numeric" placeholder="12,000" className={field} /></label>
      </>)}

      {kind === 'customer_paid' && (<>
        {staff ? (<>
          <label className="block text-sm font-medium">Who paid?<input value={debtor} onChange={(e) => setDebtor(e.target.value)} maxLength={60} placeholder="Customer name" className={field} /></label>
          <label className="block text-sm font-medium">How much did they pay (₦)?<input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="numeric" className={field} /></label>
        </>) : owing.length === 0 ? <p className="rounded-xl bg-mist p-4 text-sm text-slate-600">Nobody owes you right now, so there is no payment to record.</p> : (<>
          <label className="block text-sm font-medium">Who paid?
            <select value={debtor} onChange={(e) => setDebtor(e.target.value)} className={field}>{owing.map((o) => <option key={o.name} value={o.name}>{o.name} · owes {naira(o.owes)}</option>)}</select></label>
          <label className="block text-sm font-medium">How much did they pay (₦)?<input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="numeric" placeholder={owedBy ? String(owedBy.owes) : ''} className={field} /></label>
        </>)}
      </>)}

      {(kind !== 'sale' || paid !== 'none') && (kind !== 'customer_paid' || staff || owing.length > 0) && (
        <div><p className="text-sm font-medium">How was it paid?</p>
          <div className="mt-1 flex gap-2">{([['cash', 'Cash'], ['transfer', 'Transfer'], ['pos', 'POS']] as const).map(([k, l]) => <button key={k} type="button" onClick={() => { setMethod(k); edited(); }} className={chip(method === k)}>{l}</button>)}</div>
        </div>
      )}

      {!staff && <details className="text-sm"><summary className="cursor-pointer text-slate-500">Today. Tap to choose another day</summary>
        <input type="date" value={date} min={lagosDaysAgo(90)} max={lagosToday()} onChange={(e) => setDate(e.target.value || lagosToday())} className={field} /></details>}
      <datalist id="customer-names">{customers.map((c) => <option key={c} value={c} />)}</datalist>

      {repeat && (
        <div className="space-y-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900" role="alert">
          <p className="whitespace-pre-line">{repeat.replace(/[*_]/g, '')}</p>
          <div className="grid grid-cols-2 gap-2"><button type="button" disabled={busy} onClick={() => void save(true)} className="rounded-xl bg-amber-500 py-2.5 font-bold text-white disabled:opacity-50">Save anyway</button>
            <button type="button" onClick={() => { setRepeat(null); requestId.current = newId(); }} className="rounded-xl border border-amber-500 py-2.5 font-bold text-amber-800">Cancel</button></div>
        </div>
      )}
      {error && <p className="rounded-xl bg-rose-50 p-3 text-sm text-alert" role="alert">{error}</p>}
      <button disabled={busy || (kind === 'customer_paid' && !staff && owing.length === 0)} className="w-full rounded-xl bg-accent py-3.5 text-base font-bold text-white disabled:opacity-40">
        {busy ? 'Saving…' : `${edit ? 'Save correction' : 'Save'}${total ? ` ${naira(total)}` : ''}`}
      </button>
      <p className="text-center text-xs text-slate-400">The same books as WhatsApp. Whatever you send on WhatsApp also shows here.</p>
    </form>
  );
}
