'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { naira, whole } from '@/lib/entryRules';

interface Tab { id: string; label: string; guest: string | null; until: string | null; charged: number; held: number; balance: number; refund: number; items: { id: string; item: string; qty: number; amount: number; section: string; canRemove: boolean }[]; payments: { id: string; amount: number; method: string; canRemove: boolean }[] }
interface Rows { s: string; sold: number; got: number }
interface Board { tabs: Tab[]; canCancel: boolean; sections: { today: Rows[]; month: Rows[] } | null }
type Method = 'cash' | 'transfer' | 'pos';
const newId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40).padEnd(8, 'x');
const field = 'mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-base outline-none focus:border-accent focus:ring-2 focus:ring-accent/20';
const chip = (on: boolean) => `flex-1 rounded-xl border px-3 py-2 text-center text-sm font-semibold ${on ? 'border-royal bg-royal text-white' : 'border-slate-200 text-slate-600'}`;

/** The room bills: who is in, what they have been charged, what they have paid, and the buttons to add food, take a deposit, check out. Same rules as WhatsApp (the bot does the work). */
export default function RoomsBoard() {
  const [board, setBoard] = useState<Board | null>(null);
  const [off, setOff] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; good: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<{ id: string; what: 'charge' | 'deposit' | 'checkout' | 'cancel' } | 'open' | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);        // the charge being taken off (asked once before it is)
  const [f, setF] = useState<Record<string, string>>({});
  const [pay, setPay] = useState<Method>('cash');
  const rid = useRef(newId());
  const have = useRef(false);
  const set = (k: string, v: string) => setF((x) => ({ ...x, [k]: v }));

  const call = useCallback(async (body: Record<string, unknown>) => {
    const r = await fetch('/api/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, j: (await r.json().catch(() => ({}))) as { ok?: boolean; code?: string; message?: string; board?: Board } };
  }, []);

  const load = useCallback(async () => {
    try {
      const { j } = await call({ action: 'board' });
      if (j.ok && j.board) { have.current = true; setBoard(j.board); setOff(null); }
      else if (j.code === 'not_on') setOff('Room bills are not switched on for your account yet.');
      else if (!have.current) setOff(j.message ?? 'We could not load the rooms. Please try again.');
    } catch { /* keep what is shown */ }
  }, [call]);

  const open = useRef(false); open.current = panel !== null;      // never refresh the page under someone who is typing
  useEffect(() => { void load(); const t = setInterval(() => { if (document.visibilityState === 'visible' && !open.current) void load(); }, 25_000); return () => clearInterval(t); }, [load]);

  async function act(body: Record<string, unknown>, after?: () => void) {
    setBusy(true); setNote(null);
    try {
      const { j } = await call({ ...body, request_id: rid.current });
      rid.current = newId();                       // a fresh id after every answer: only a lost connection reuses the same one
      if (j.ok) { if (j.board) setBoard(j.board); setNote({ text: j.message || 'Done ✅', good: true }); setPanel(null); setF({}); after?.(); }
      else setNote({ text: j.message ?? 'We could not do that. Please check the board and try again.', good: false });
    } catch { setNote({ text: 'No connection. Please check the board before trying again, in case it went through.', good: false }); }
    setBusy(false);
  }

  if (off) return <p className="rounded-xl bg-amber-50 p-4 text-sm text-amber-900">{off}</p>;
  if (!board) return <p className="py-10 text-center text-sm text-slate-400">Loading rooms…</p>;

  // a plain function, not a component: a component defined here would be rebuilt (and lose the tapped button) on every keystroke
  const methodPick = (value: Method, on: (m: Method) => void) => (
    <div className="mt-2 flex gap-2">{(['cash', 'transfer', 'pos'] as const).map((m) => <button key={m} type="button" onClick={() => on(m)} className={chip(value === m)}>{m === 'pos' ? 'POS' : m[0]!.toUpperCase() + m.slice(1)}</button>)}</div>
  );

  return (
    <div className="space-y-4">
      {note && <p role="status" className={`rounded-xl p-3 text-sm ${note.good ? 'bg-emerald-50 text-profit' : 'bg-rose-50 text-alert'}`}>{note.text}</p>}

      {panel === 'open' ? (
        <form onSubmit={(e) => { e.preventDefault(); void act({ action: 'open', label: f.label, guest: f.guest, phone: f.phone, nights: f.nights ? Number(f.nights) : undefined, rate: whole(f.rate ?? '') || undefined, deposit: whole(f.deposit ?? '') || undefined, method: f.deposit ? pay : undefined }); }} className="space-y-3 rounded-3xl border border-slate-200 bg-white p-4">
          <h2 className="text-lg font-extrabold">Open a room</h2>
          <label className="block text-sm font-medium">Room<input value={f.label ?? ''} onChange={(e) => set('label', e.target.value)} placeholder="Room 4" maxLength={20} className={field} required /></label>
          <label className="block text-sm font-medium">Guest name<input value={f.guest ?? ''} onChange={(e) => set('guest', e.target.value)} placeholder="Mr Okon" maxLength={60} className={field} /></label>
          <label className="block text-sm font-medium">Guest phone <span className="font-normal text-slate-400">(optional)</span><input value={f.phone ?? ''} onChange={(e) => set('phone', e.target.value)} inputMode="tel" placeholder="0803 123 4567" className={field} /></label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-sm font-medium">Nights<input value={f.nights ?? ''} onChange={(e) => set('nights', e.target.value.replace(/\D/g, ''))} inputMode="numeric" className={field} /></label>
            <label className="block text-sm font-medium">Per night (₦)<input value={f.rate ?? ''} onChange={(e) => set('rate', e.target.value)} inputMode="numeric" placeholder="30,000" className={field} /></label>
          </div>
          <label className="block text-sm font-medium">Deposit paid (₦) <span className="font-normal text-slate-400">(optional)</span><input value={f.deposit ?? ''} onChange={(e) => set('deposit', e.target.value)} inputMode="numeric" placeholder="50,000" className={field} /></label>
          {f.deposit && <div><p className="text-sm font-medium">How was the deposit paid?</p>{methodPick(pay, setPay)}</div>}
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => { setPanel(null); setF({}); }} className="rounded-xl border border-slate-300 py-3 font-bold text-slate-600">Cancel</button>
            <button disabled={busy} className="rounded-xl bg-accent py-3 font-bold text-white disabled:opacity-50">{busy ? 'Opening…' : 'Open room'}</button>
          </div>
        </form>
      ) : <button onClick={() => { setPanel('open'); setNote(null); setF({}); }} className="w-full rounded-xl bg-accent py-3.5 text-base font-bold text-white">＋ Open a room</button>}

      {board.tabs.length === 0 && <p className="rounded-xl bg-mist p-4 text-center text-sm text-slate-500">No rooms open right now.</p>}
      {board.tabs.map((t) => {
        const here = panel && panel !== 'open' && panel.id === t.id ? panel.what : null;
        return (
          <section key={t.id} className="space-y-3 rounded-3xl border border-slate-200 bg-white p-4" aria-label={t.label}>
            <div className="flex items-start justify-between gap-3">
              <div><h2 className="text-lg font-extrabold">{t.label}</h2><p className="text-sm text-slate-500">{t.guest ?? 'No guest name yet'}{t.until ? ` · until ${t.until}` : ''}</p></div>
              <div className="text-right"><p className="text-xs text-slate-500">Still to pay</p><p className={`text-lg font-extrabold ${t.balance > 0 ? 'text-alert' : 'text-profit'}`}>{naira(t.balance)}</p></div>
            </div>
            <p className="text-sm text-slate-600">Charged <b>{naira(t.charged)}</b> · deposit held <b>{naira(t.held)}</b>{t.refund > 0 ? <> · <b className="text-amber-700">hand back {naira(t.refund)}</b></> : ''}</p>
            {t.payments.length > 0 && (
              <details className="text-sm"><summary className="cursor-pointer text-slate-500">Deposits taken ({t.payments.length})</summary>
                <ul className="mt-2 space-y-1.5">{t.payments.map((p) => (
                  <li key={p.id}>
                    <div className="flex items-center justify-between gap-3"><span className="capitalize">{p.method === 'pos' ? 'POS' : p.method}</span>
                      <span className="flex shrink-0 items-center gap-2"><b>{naira(p.amount)}</b>{p.canRemove && removing !== p.id && <button type="button" aria-label={`Remove deposit of ${p.amount}`} onClick={() => setRemoving(p.id)} className="px-1 text-slate-400">✕</button>}</span></div>
                    {removing === p.id && (
                      <div className="mt-1 flex items-center justify-between gap-2 rounded-xl bg-rose-50 p-2 text-xs text-alert">
                        <span>Take the deposit of {naira(p.amount)} off the bill?</span>
                        <span className="flex gap-1.5"><button type="button" onClick={() => setRemoving(null)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-600">Keep</button><button type="button" disabled={busy} onClick={() => void act({ action: 'remove', what: 'deposit', label: t.label, item_id: p.id }, () => setRemoving(null))} className="rounded-lg bg-alert px-2.5 py-1 font-semibold text-white disabled:opacity-50">Remove</button></span>
                      </div>
                    )}
                  </li>
                ))}</ul></details>
            )}
            <details className="text-sm"><summary className="cursor-pointer text-slate-500">What was charged ({t.items.length})</summary>
              <ul className="mt-2 space-y-1.5">{t.items.map((i) => (
                <li key={i.id}>
                  <div className="flex items-center justify-between gap-3"><span>{i.qty > 1 ? `${i.qty} × ` : ''}{i.item} <span className="text-slate-400">({i.section})</span></span>
                    <span className="flex shrink-0 items-center gap-2"><b>{naira(i.amount)}</b>{i.canRemove && removing !== i.id && <button type="button" aria-label={`Remove ${i.item}`} onClick={() => setRemoving(i.id)} className="px-1 text-slate-400">✕</button>}</span></div>
                  {removing === i.id && (
                    <div className="mt-1 flex items-center justify-between gap-2 rounded-xl bg-rose-50 p-2 text-xs text-alert">
                      <span>Take {i.item} ({naira(i.amount)}) off the bill?</span>
                      <span className="flex gap-1.5"><button type="button" onClick={() => setRemoving(null)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-600">Keep</button><button type="button" disabled={busy} onClick={() => void act({ action: 'remove', label: t.label, item_id: i.id }, () => setRemoving(null))} className="rounded-lg bg-alert px-2.5 py-1 font-semibold text-white disabled:opacity-50">Remove</button></span>
                    </div>
                  )}
                </li>
              ))}</ul></details>

            {!here && (
              <div className="grid grid-cols-3 gap-2">
                <button onClick={() => { setPanel({ id: t.id, what: 'charge' }); setNote(null); setF({}); }} className="rounded-xl border border-royal py-2.5 text-sm font-bold text-royal">＋ Food / drink</button>
                <button onClick={() => { setPanel({ id: t.id, what: 'deposit' }); setNote(null); setF({}); }} className="rounded-xl border border-royal py-2.5 text-sm font-bold text-royal">＋ Deposit</button>
                <button onClick={() => { setPanel({ id: t.id, what: 'checkout' }); setNote(null); setF({}); setPay('cash'); }} className="rounded-xl bg-royal py-2.5 text-sm font-bold text-white">Check out</button>
              </div>
            )}

            {here === 'charge' && (
              <form onSubmit={(e) => { e.preventDefault(); void act({ action: 'charge', label: t.label, item: f.item, qty: Number(f.qty || 1), amount: whole(f.amount ?? '') }); }} className="space-y-3">
                <label className="block text-sm font-medium">What did they order?<input value={f.item ?? ''} onChange={(e) => set('item', e.target.value)} placeholder="Jollof rice" maxLength={80} className={field} required /></label>
                <div className="grid grid-cols-3 gap-3">
                  <label className="block text-sm font-medium">How many<input value={f.qty ?? '1'} onChange={(e) => set('qty', e.target.value)} inputMode="decimal" className={field} /></label>
                  <label className="col-span-2 block text-sm font-medium">Total price (₦)<input value={f.amount ?? ''} onChange={(e) => set('amount', e.target.value)} inputMode="numeric" placeholder="6,000" className={field} required /></label>
                </div>
                <div className="grid grid-cols-2 gap-2"><button type="button" onClick={() => setPanel(null)} className="rounded-xl border border-slate-300 py-2.5 font-bold text-slate-600">Back</button><button disabled={busy || !whole(f.amount ?? '')} className="rounded-xl bg-accent py-2.5 font-bold text-white disabled:opacity-50">{busy ? 'Adding…' : 'Add to bill'}</button></div>
              </form>
            )}

            {here === 'deposit' && (
              <form onSubmit={(e) => { e.preventDefault(); void act({ action: 'deposit', label: t.label, amount: whole(f.amount ?? ''), method: pay }); }} className="space-y-3">
                <label className="block text-sm font-medium">Deposit received (₦)<input value={f.amount ?? ''} onChange={(e) => set('amount', e.target.value)} inputMode="numeric" placeholder="20,000" className={field} required /></label>
                {methodPick(pay, setPay)}
                <div className="grid grid-cols-2 gap-2"><button type="button" onClick={() => setPanel(null)} className="rounded-xl border border-slate-300 py-2.5 font-bold text-slate-600">Back</button><button disabled={busy || !whole(f.amount ?? '')} className="rounded-xl bg-accent py-2.5 font-bold text-white disabled:opacity-50">{busy ? 'Saving…' : 'Save deposit'}</button></div>
              </form>
            )}

            {here === 'checkout' && (
              <div className="space-y-3 rounded-2xl bg-mist p-3">
                <p className="text-sm font-semibold">Check out {t.guest ?? t.label}. Charged {naira(t.charged)}, deposit {naira(t.held)}.</p>
                {t.balance > 0 ? (<>
                  <p className="text-sm">{naira(t.balance)} is still to pay. How does the guest pay it now?</p>
                  {methodPick(pay, setPay)}
                  <label className="block text-sm font-medium">Paid now (₦) <span className="font-normal text-slate-400">(leave empty if they pay all of it)</span><input value={f.paid ?? ''} onChange={(e) => set('paid', e.target.value)} inputMode="numeric" placeholder={String(t.balance)} className={field} /></label>
                  <div className="grid grid-cols-2 gap-2">
                    <button disabled={busy || (!!f.paid && (whole(f.paid) <= 0 || whole(f.paid) > t.balance))} onClick={() => void act({ action: 'checkout', label: t.label, pay, paid_amount: f.paid ? whole(f.paid) : undefined })} className="rounded-xl bg-accent py-2.5 font-bold text-white disabled:opacity-50">{busy ? 'Checking out…' : 'Check out'}</button>
                    <button disabled={busy} onClick={() => void act({ action: 'checkout', label: t.label, pay: 'owes' })} className="rounded-xl border border-royal py-2.5 font-bold text-royal disabled:opacity-50">Pays later</button>
                  </div>
                  <p className="text-xs text-slate-500">“Pays later” records the {naira(t.balance)} as money the guest owes you. It needs the guest&apos;s name on the bill.</p>
                </>) : (
                  <button disabled={busy} onClick={() => void act({ action: 'checkout', label: t.label })} className="w-full rounded-xl bg-accent py-2.5 font-bold text-white disabled:opacity-50">{busy ? 'Checking out…' : t.refund > 0 ? `Check out (hand back ${naira(t.refund)})` : 'Check out'}</button>
                )}
                <button type="button" onClick={() => setPanel(null)} className="w-full text-sm font-semibold text-slate-500">Back</button>
              </div>
            )}

            {here === 'cancel' && (
              <div className="space-y-2 rounded-2xl bg-rose-50 p-3">
                <p className="text-sm text-alert">Cancel {t.label}? Nothing is recorded in your sales. {t.held > 0 ? `A deposit of ${naira(t.held)} was held: returning or keeping it is your decision.` : ''}</p>
                <div className="grid grid-cols-2 gap-2"><button onClick={() => setPanel(null)} className="rounded-xl border border-slate-300 py-2.5 font-bold text-slate-600">Keep it</button><button disabled={busy} onClick={() => void act({ action: 'cancel', label: t.label })} className="rounded-xl bg-alert py-2.5 font-bold text-white disabled:opacity-50">Yes, cancel</button></div>
              </div>
            )}
            {!here && board.canCancel && <button onClick={() => { setPanel({ id: t.id, what: 'cancel' }); setNote(null); }} className="text-xs font-semibold text-slate-400 underline">Cancel this bill</button>}
          </section>
        );
      })}

      {board.sections && (
        <section className="space-y-3 rounded-3xl border border-slate-200 bg-white p-4" aria-label="Money by section">
          <h2 className="text-lg font-extrabold">Money by section</h2>
          {([['Today', board.sections.today], ['This month', board.sections.month]] as const).map(([title, rows]) => (
            <div key={title}><p className="text-xs font-semibold uppercase tracking-wide text-slate-400">{title}</p>
              {rows.length === 0 ? <p className="text-sm text-slate-500">Nothing checked out yet.</p> : <ul className="mt-1 space-y-1 text-sm">{rows.map((r) => <li key={r.s} className="flex justify-between"><span>{r.s}</span><span>sold <b>{naira(r.sold)}</b> · received <b>{naira(r.got)}</b></span></li>)}</ul>}</div>
          ))}
        </section>
      )}
    </div>
  );
}
