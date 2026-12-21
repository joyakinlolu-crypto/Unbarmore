'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { naira, whole } from '@/lib/entryRules';
import { billOf } from '@/lib/invoiceMoney';

interface Inv { id: string; label: string; customer: string | null; phone: string | null; address: string | null; email: string | null; subtotal: number; discount: number; vatPercent: number; vat: number; total: number; delivery: number; status: string; paidMethod: string | null; validUntil: string | null; daysLeft: number | null; plan: { no: number; amount: number; due: string; label: string }[] | null; lines: { item: string; detail: string | null; qty: number; unit: number }[] }
interface Answer { ok?: boolean; code?: string; message?: string; invoices?: Inv[]; url?: string; filename?: string; canExtend?: boolean }
type Method = 'cash' | 'transfer' | 'pos';
interface Line { item: string; detail: string; qty: string; unit: string }
interface Part { amount: string; days: string; label: string }
const day = (ymd: string) => new Date(`${ymd.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const blank = (): Line => ({ item: '', detail: '', qty: '1', unit: '' });
const newId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40).padEnd(8, 'x');
const field = 'mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-base outline-none focus:border-accent focus:ring-2 focus:ring-accent/20';
const chip = (on: boolean) => `flex-1 rounded-xl border px-3 py-2 text-center text-sm font-semibold ${on ? 'border-royal bg-royal text-white' : 'border-slate-200 text-slate-600'}`;
const when = (d: number | null) => (d === null ? 'no expiry' : d < -1 ? `expired ${-d} days ago` : d === -1 ? 'expired yesterday' : d === 0 ? 'expires today' : d === 1 ? 'expires tomorrow' : `${d} days left`);

/** Invoices: make one, open or send its PDF, mark it paid (it becomes sales), give it more time, cancel it. The bot does the work with the same rules as WhatsApp. */
export default function InvoicesBoard() {
  const [list, setList] = useState<Inv[] | null>(null);
  const [canExtend, setCanExtend] = useState(false);
  const [off, setOff] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; good: boolean; url?: string; filename?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(false);
  const [panel, setPanel] = useState<{ id: string; what: 'paid' | 'extend' | 'cancel' } | null>(null);
  const [f, setF] = useState({ customer: '', phone: '', address: '', email: '', delivery: '', days: '3', note: '', discount: '', discountIn: 'naira' as 'naira' | 'percent', vat: false, vatRate: '7.5' });
  const [lines, setLines] = useState<Line[]>([blank()]);
  const [method, setMethod] = useState<Method>('transfer');
  const [part, setPartPaid] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [parts, setParts] = useState<Part[] | null>(null);       // null = the customer pays all at once
  const rid = useRef(newId()); const have = useRef(false); const open = useRef(false);
  open.current = form || panel !== null;

  const call = useCallback(async (body: Record<string, unknown>): Promise<Answer> => {
    const r = await fetch('/api/invoices', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return (await r.json().catch(() => ({}))) as Answer;
  }, []);
  const load = useCallback(async () => {
    try {
      const j = await call({ action: 'list' });
      if (j.ok && j.invoices) { have.current = true; setList(j.invoices); setCanExtend(!!j.canExtend); setOff(null); }
      else if (!have.current) setOff(j.message ?? 'We could not load your invoices. Please try again.');
    } catch { /* keep what is shown */ }
  }, [call]);
  useEffect(() => { void load(); const t = setInterval(() => { if (document.visibilityState === 'visible' && !open.current) void load(); }, 30_000); return () => clearInterval(t); }, [load]);

  async function act(body: Record<string, unknown>, after?: () => void) {
    setBusy(true); setNote(null);
    try {
      const j = await call(body);
      rid.current = newId();                       // a fresh id after every answer: only a lost connection reuses the same one
      if (j.ok) { if (j.invoices) setList(j.invoices); setNote({ text: j.message || 'Done ✅', good: true, url: j.url, filename: j.filename }); setPanel(null); after?.(); }
      else setNote({ text: j.message ?? 'We could not do that. Please check your invoices and try again.', good: false });
    } catch { setNote({ text: 'No connection. Please check your invoices before trying again, in case it went through.', good: false }); }
    setBusy(false);
  }

  const valid = lines.filter((l) => l.item.trim() && Number(l.qty) > 0 && whole(l.unit) > 0);
  const calc = billOf(valid.map((l) => ({ qty: Number(l.qty), unit: whole(l.unit) })), whole(f.delivery), f.discountIn === 'percent' ? Math.round((valid.reduce((a, l) => a + Math.round(Number(l.qty) * whole(l.unit)), 0) * Math.min(100, Number(f.discount) || 0)) / 100) : whole(f.discount), f.vat ? Number(f.vatRate) || 0 : 0);
  // The payment plan: every part but the last has its own amount; the last part is whatever is left, so the parts always add up to the total.
  const planAmounts = parts ? parts.map((p, i) => (i === parts.length - 1 ? calc.total - parts.slice(0, -1).reduce((a, q) => a + whole(q.amount), 0) : whole(p.amount))) : [];
  const planDays = parts ? parts.map((p) => Number(p.days) || 0) : [];
  const planProblem = !parts ? null
    : planAmounts.slice(0, -1).some((a) => a <= 0) ? 'Give every part before the last one an amount.'
    : planAmounts[planAmounts.length - 1]! <= 0 ? 'The parts add up to the whole invoice already. Make the earlier parts smaller, so something is left for the last part.'
    : planDays.some((d, i) => i > 0 && d < planDays[i - 1]!) ? 'Put the dates in order: each part is due on or after the one before.' : null;
  const ready = f.customer.trim().length >= 2 && valid.length > 0 && !calc.discountTooBig && !planProblem && calc.total > 0;
  const preset = (kind: 'half' | 'thirds') => setParts(kind === 'half' ? [{ amount: String(Math.round(calc.total / 2)), days: '0', label: 'Deposit' }, { amount: '', days: '14', label: '' }] : [{ amount: String(Math.round(calc.total * 0.4)), days: '0', label: 'Deposit' }, { amount: String(Math.round(calc.total * 0.3)), days: '14', label: '' }, { amount: '', days: '30', label: '' }]);
  const setPart = (i: number, k: keyof Part, v: string) => setParts((ps) => ps && ps.map((p, n) => (n === i ? { ...p, [k]: v } : p)));
  const create = () => act({
    action: 'create', request_id: rid.current, customer: f.customer.trim(), phone: f.phone || undefined, address: f.address || undefined, email: f.email || undefined, delivery: whole(f.delivery) || undefined,
    discount: calc.discount || undefined, vat_percent: f.vat && Number(f.vatRate) > 0 ? Number(f.vatRate) : undefined, valid_days: canExtend ? Number(f.days) || undefined : undefined, note: f.note || undefined,
    lines: valid.map((l) => ({ item: l.item.trim(), detail: l.detail.trim() || undefined, qty: Number(l.qty), unit: whole(l.unit) })),
    plan: parts ? parts.map((p, i) => ({ ...(i < parts.length - 1 ? { amount: planAmounts[i] } : {}), days: planDays[i], label: p.label.trim() || undefined })) : undefined,
  }, () => { setParts(null); setForm(false); setF({ customer: '', phone: '', address: '', email: '', delivery: '', days: '3', note: '', discount: '', discountIn: 'naira', vat: false, vatRate: '7.5' }); setLines([blank()]); });
  const setLine = (i: number, k: keyof Line, v: string) => setLines((ls) => ls.map((l, n) => (n === i ? { ...l, [k]: v } : l)));

  if (off) return <p className="rounded-xl bg-amber-50 p-4 text-sm text-amber-900">{off}</p>;
  if (!list) return <p className="py-10 text-center text-sm text-slate-400">Loading invoices…</p>;
  const openOnes = list.filter((i) => i.status === 'open'), others = list.filter((i) => i.status !== 'open');
  const waiting = openOnes.reduce((a, i) => a + i.total, 0);

  const card = (i: Inv) => {
    const here = panel?.id === i.id ? panel.what : null;
    return (
      <section key={i.id} className="space-y-3 rounded-3xl border border-slate-200 bg-white p-4" aria-label={i.label}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0"><h3 className="text-lg font-extrabold">{i.label}</h3><p className="truncate text-sm text-slate-500">{i.customer ?? 'No name'}{i.status === 'open' ? ` · ${when(i.daysLeft)}` : ''}</p></div>
          <div className="text-right"><p className="text-lg font-extrabold">{naira(i.total)}</p><p className={`text-xs font-semibold ${i.status === 'paid' ? 'text-profit' : i.status === 'cancelled' ? 'text-slate-400' : 'text-amber-700'}`}>{i.status === 'paid' ? `Paid${i.paidMethod ? ` (${i.paidMethod})` : ''}` : i.status === 'cancelled' ? 'Cancelled' : 'Waiting for payment'}</p></div>
        </div>
        <details className="text-sm"><summary className="cursor-pointer text-slate-500">What is on it ({i.lines.length})</summary>
          <ul className="mt-2 space-y-1">{i.lines.map((l, n) => <li key={n} className="flex justify-between gap-3"><span>{l.qty > 1 ? `${l.qty} × ` : ''}{l.item}{l.detail ? ` (${l.detail})` : ''}</span><b>{naira(Math.round(l.qty * l.unit))}</b></li>)}
            {i.discount > 0 && <li className="flex justify-between gap-3 text-alert"><span>Discount</span><b>-{naira(i.discount)}</b></li>}
            {i.delivery > 0 && <li className="flex justify-between gap-3"><span>Delivery</span><b>{naira(i.delivery)}</b></li>}
            {i.vat > 0 && <li className="flex justify-between gap-3"><span>VAT ({i.vatPercent}%)</span><b>{naira(i.vat)}</b></li>}</ul>
          {(i.address || i.email) && <p className="mt-2 text-xs text-slate-500">{[i.address, i.email].filter(Boolean).join(' · ')}</p>}</details>
        {i.plan && <p className="rounded-xl bg-mist p-2 text-xs text-slate-600"><b>Pays in parts:</b> {i.plan.map((p) => `${p.label} ${naira(p.amount)} (${p.due === i.plan![0]!.due && p.no === 1 ? 'on issue' : `by ${day(p.due)}`})`).join(' · ')}</p>}
        <div className="grid grid-cols-2 gap-2">
          <button disabled={busy} onClick={() => void act({ action: 'pdf', id: i.id, deliver: 'app' })} className="rounded-xl border border-royal py-2.5 text-sm font-bold text-royal disabled:opacity-50">Open PDF</button>
          <button disabled={busy} onClick={() => void act({ action: 'pdf', id: i.id, deliver: 'whatsapp' })} className="rounded-xl border border-royal py-2.5 text-sm font-bold text-royal disabled:opacity-50">Send to my WhatsApp</button>
        </div>
        {i.status === 'open' && !here && (
          <div className="grid grid-cols-3 gap-2">
            <button onClick={() => { setPanel({ id: i.id, what: 'paid' }); setNote(null); setPartPaid(''); setMethod('transfer'); }} className="rounded-xl bg-royal py-2.5 text-sm font-bold text-white">✅ Paid</button>
            <button onClick={() => { setPanel({ id: i.id, what: 'extend' }); setNote(null); }} className="rounded-xl border border-slate-300 py-2.5 text-sm font-bold text-slate-600">⏳ More time</button>
            <button onClick={() => { setPanel({ id: i.id, what: 'cancel' }); setNote(null); }} className="rounded-xl border border-slate-300 py-2.5 text-sm font-bold text-slate-600">✖ Cancel</button>
          </div>
        )}
        {here === 'paid' && (
          <div className="space-y-3 rounded-2xl bg-mist p-3">
            <p className="text-sm font-semibold">How did {i.customer ?? 'the customer'} pay?</p>
            <div className="flex gap-2">{(['cash', 'transfer', 'pos'] as const).map((m) => <button key={m} type="button" onClick={() => setMethod(m)} className={chip(method === m)}>{m === 'pos' ? 'POS' : m[0]!.toUpperCase() + m.slice(1)}</button>)}</div>
            {i.plan && <button type="button" onClick={() => setPartPaid(String(i.plan![0]!.amount))} className="w-full rounded-xl border border-royal py-2 text-sm font-bold text-royal">The first part, {naira(i.plan[0]!.amount)}, was paid</button>}
            <label className="block text-sm font-medium">Amount received (₦) <span className="font-normal text-slate-400">(leave empty if they paid all {naira(i.total)})</span><input value={part} onChange={(e) => setPartPaid(e.target.value)} inputMode="numeric" placeholder={String(i.total)} className={field} /></label>
            <p className="text-xs text-slate-500">This records the invoice as sales. A part-payment needs the customer&apos;s name on the invoice, and what is left becomes what they owe you.</p>
            <div className="grid grid-cols-2 gap-2"><button onClick={() => setPanel(null)} className="rounded-xl border border-slate-300 py-2.5 font-bold text-slate-600">Back</button>
              <button disabled={busy || (!!part && (whole(part) <= 0 || whole(part) > i.total))} onClick={() => void act({ action: 'paid', id: i.id, method, amount: part ? whole(part) : undefined })} className="rounded-xl bg-accent py-2.5 font-bold text-white disabled:opacity-50">{busy ? 'Saving…' : 'Mark paid'}</button></div>
          </div>
        )}
        {here === 'extend' && (
          <div className="space-y-3 rounded-2xl bg-mist p-3">
            {canExtend ? (<>
              <p className="text-sm font-semibold">Hold the price for how many more days?</p>
              <div className="flex gap-2">{[3, 7, 14].map((d) => <button key={d} disabled={busy} onClick={() => void act({ action: 'extend', id: i.id, days: d })} className="flex-1 rounded-xl border border-royal py-2.5 font-bold text-royal disabled:opacity-50">{d} days</button>)}</div>
            </>) : <p className="text-sm">Invoices on the free plan have no expiry, so there is nothing to extend. Starter adds a validity period and expiry reminders.</p>}
            <button onClick={() => setPanel(null)} className="w-full text-sm font-semibold text-slate-500">Back</button>
          </div>
        )}
        {here === 'cancel' && (
          <div className="space-y-2 rounded-2xl bg-rose-50 p-3">
            <p className="text-sm text-alert">Cancel {i.label}? Nothing is recorded in your sales, and it can not be marked paid afterwards.</p>
            <div className="grid grid-cols-2 gap-2"><button onClick={() => setPanel(null)} className="rounded-xl border border-slate-300 py-2.5 font-bold text-slate-600">Keep it</button><button disabled={busy} onClick={() => void act({ action: 'cancel', id: i.id })} className="rounded-xl bg-alert py-2.5 font-bold text-white disabled:opacity-50">Yes, cancel</button></div>
          </div>
        )}
      </section>
    );
  };

  return (
    <div className="space-y-4">
      {note && (
        <div role="status" className={`space-y-2 rounded-xl p-3 text-sm ${note.good ? 'bg-emerald-50 text-profit' : 'bg-rose-50 text-alert'}`}>
          <p>{note.text}</p>
          {note.url && <a href={note.url} target="_blank" rel="noopener" className="inline-block rounded-full bg-royal px-4 py-1.5 text-xs font-bold text-white">Open {note.filename ?? 'the PDF'}</a>}
        </div>
      )}
      {form ? (
        <form onSubmit={(e) => { e.preventDefault(); void create(); }} className="space-y-3 rounded-3xl border border-slate-200 bg-white p-4">
          <h2 className="text-lg font-extrabold">New invoice</h2>
          <label className="block text-sm font-medium">Customer name<input value={f.customer} onChange={(e) => setF({ ...f, customer: e.target.value })} maxLength={60} required className={field} /></label>
          <label className="block text-sm font-medium">Customer address <span className="font-normal text-slate-400">(optional)</span><textarea value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} maxLength={200} rows={2} placeholder="12 Bode Thomas Street, Surulere, Lagos" className={field} /></label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-sm font-medium">Phone <span className="font-normal text-slate-400">(optional)</span><input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} inputMode="tel" className={field} /></label>
            <label className="block text-sm font-medium">Email <span className="font-normal text-slate-400">(optional)</span><input value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} type="email" maxLength={120} className={field} /></label>
          </div>
          <div className="space-y-3">
            {lines.map((l, i) => (
              <div key={i} className="space-y-2 rounded-2xl bg-mist p-3">
                <label className="block text-sm font-medium">Item {i + 1}<input value={l.item} onChange={(e) => setLine(i, 'item', e.target.value)} maxLength={60} placeholder="Lace" className={field} /></label>
                <div className="grid grid-cols-3 gap-2">
                  <label className="block text-sm font-medium">How many<input value={l.qty} onChange={(e) => setLine(i, 'qty', e.target.value)} inputMode="decimal" className={field} /></label>
                  <label className="col-span-2 block text-sm font-medium">Price of ONE (₦)<input value={l.unit} onChange={(e) => setLine(i, 'unit', e.target.value)} inputMode="numeric" placeholder="50,000" className={field} /></label>
                </div>
                <label className="block text-sm font-medium">Description <span className="font-normal text-slate-400">(optional)</span><input value={l.detail} onChange={(e) => setLine(i, 'detail', e.target.value)} maxLength={60} placeholder="Anything you want the customer to know about it" className={field} /></label>
                {lines.length > 1 && <button type="button" onClick={() => setLines((ls) => ls.filter((_x, n) => n !== i))} className="text-xs font-semibold text-slate-400 underline">Remove this item</button>}
              </div>
            ))}
            {lines.length < 15 && <button type="button" onClick={() => setLines((ls) => [...ls, blank()])} className="w-full rounded-xl border border-dashed border-slate-300 py-2.5 text-sm font-bold text-royal">＋ Add another item</button>}
          </div>
          <div className="space-y-2 rounded-2xl bg-mist p-3">
            <p className="text-sm font-medium">Discount <span className="font-normal text-slate-400">(optional)</span></p>
            <div className="flex gap-2">
              <input value={f.discount} onChange={(e) => setF({ ...f, discount: e.target.value })} inputMode="numeric" placeholder={f.discountIn === 'percent' ? '10' : '5,000'} aria-label="Discount" className={`${field} mt-0`} />
              <div className="flex w-32 shrink-0 gap-1">{(['naira', 'percent'] as const).map((k) => <button key={k} type="button" onClick={() => setF({ ...f, discountIn: k })} className={chip(f.discountIn === k)}>{k === 'naira' ? '₦' : '%'}</button>)}</div>
            </div>
            {calc.discountTooBig && <p className="text-xs text-alert">The discount can not be as much as the items.</p>}
          </div>
          <label className="block text-sm font-medium">Delivery (₦) <span className="font-normal text-slate-400">(optional)</span><input value={f.delivery} onChange={(e) => setF({ ...f, delivery: e.target.value })} inputMode="numeric" className={field} /></label>
          <div className="space-y-2 rounded-2xl bg-mist p-3">
            <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={f.vat} onChange={(e) => setF({ ...f, vat: e.target.checked })} className="h-4 w-4" /> Charge VAT on this invoice</label>
            {f.vat && <label className="block text-sm font-medium">VAT rate (%)<input value={f.vatRate} onChange={(e) => setF({ ...f, vatRate: e.target.value.replace(/[^0-9.]/g, '') })} inputMode="decimal" className={field} /></label>}
            {f.vat && <p className="text-xs text-slate-500">VAT is worked out on the items after the discount, plus delivery.</p>}
          </div>
          <label className="block text-sm font-medium">{canExtend ? 'Valid for (days)' : <>Valid for (days) <span aria-hidden>🔒</span></>}
            <input value={canExtend ? f.days : ''} onChange={(e) => setF({ ...f, days: e.target.value.replace(/\D/g, '') })} inputMode="numeric" disabled={!canExtend} placeholder={canExtend ? '' : 'Starter and Growth only'} className={`${field} ${canExtend ? '' : 'cursor-not-allowed bg-slate-100 text-slate-400'}`} />
            {!canExtend && <span className="mt-1 block text-xs font-normal text-slate-500">How long the price holds is on Starter and Growth. <a href="/plans" className="font-semibold text-royal underline">See plans</a></span>}
          </label>
          <div className="space-y-2 rounded-2xl bg-mist p-3">
            <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={!!parts} onChange={(e) => (e.target.checked ? preset('half') : setParts(null))} className="h-4 w-4" /> Let the customer pay in parts</label>
            {parts && (<>
              <div className="flex gap-2"><button type="button" onClick={() => preset('half')} className={chip(parts.length === 2)}>Half now, half later</button><button type="button" onClick={() => preset('thirds')} className={chip(parts.length === 3)}>40% · 30% · 30%</button></div>
              {parts.map((p, i) => {
                const last = i === parts.length - 1;
                return (
                  <div key={i} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2 rounded-xl bg-white p-2">
                    <label className="text-xs font-medium">{i === 0 ? 'First part' : last ? 'The rest' : `Part ${i + 1}`} (₦)
                      {last ? <p className="mt-1 rounded-lg bg-slate-50 px-2 py-2.5 text-[15px] font-bold">{naira(Math.max(0, planAmounts[i] ?? 0))}</p> : <input value={p.amount} onChange={(e) => setPart(i, 'amount', e.target.value)} inputMode="numeric" className={`${field} mt-1`} />}
                    </label>
                    <label className="text-xs font-medium">Due in (days)<input value={p.days} onChange={(e) => setPart(i, 'days', e.target.value.replace(/\D/g, '').slice(0, 3))} inputMode="numeric" placeholder={i === 0 ? '0 = today' : ''} className={`${field} mt-1`} /></label>
                    {parts.length > 2 ? <button type="button" aria-label={`Remove part ${i + 1}`} onClick={() => setParts((ps) => (ps ? ps.filter((_x, n) => n !== i) : ps))} className="pb-3 text-slate-400">✕</button> : <span />}
                  </div>
                );
              })}
              {parts.length < 6 && <button type="button" onClick={() => setParts((ps) => { if (!ps) return ps; const mid = (Number(ps[ps.length - 2]?.days) || 0) + 14, last = ps[ps.length - 1]!; return [...ps.slice(0, -1), { amount: '', days: String(mid), label: '' }, { ...last, days: String(Math.max(Number(last.days) || 0, mid + 14)) }]; })} className="w-full rounded-xl border border-dashed border-slate-300 py-2 text-sm font-bold text-royal">＋ Add a part</button>}
              {planProblem ? <p className="text-xs text-alert">{planProblem}</p> : <p className="text-xs text-slate-500">The parts add up to the total of {naira(calc.total)}. The last part is always what is left. The plan is printed on the invoice.</p>}
              {!f.customer.trim() && <p className="text-xs text-slate-500">The customer&apos;s name is needed, so I can follow what they still owe.</p>}
            </>)}
          </div>
          <label className="block text-sm font-medium">Note <span className="font-normal text-slate-400">(optional)</span><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={160} className={field} /></label>
          <div className="space-y-1 rounded-2xl border border-slate-200 p-3 text-sm">
            <p className="flex justify-between"><span>Items</span><b>{naira(calc.subtotal)}</b></p>
            {calc.discount > 0 && <p className="flex justify-between text-alert"><span>Discount</span><b>-{naira(calc.discount)}</b></p>}
            {calc.delivery > 0 && <p className="flex justify-between"><span>Delivery</span><b>{naira(calc.delivery)}</b></p>}
            {calc.vat > 0 && <p className="flex justify-between"><span>VAT ({calc.vatPercent}%)</span><b>{naira(calc.vat)}</b></p>}
            <p className="flex justify-between border-t border-slate-100 pt-1 text-base font-extrabold"><span>Total</span><span>{naira(calc.total)}</span></p>
          </div>
          <p className="text-xs text-slate-500">An invoice is a promise, not a sale. Nothing is counted until you mark it paid. A payment plan (half now, half later) can be set on WhatsApp.</p>
          <div className="grid grid-cols-2 gap-2"><button type="button" onClick={() => setForm(false)} className="rounded-xl border border-slate-300 py-3 font-bold text-slate-600">Cancel</button><button disabled={busy || !ready} className="rounded-xl bg-accent py-3 font-bold text-white disabled:opacity-50">{busy ? 'Making…' : 'Make invoice'}</button></div>
        </form>
      ) : <button onClick={() => { setForm(true); setNote(null); }} className="w-full rounded-xl bg-accent py-3.5 text-base font-bold text-white">＋ New invoice</button>}

      {openOnes.length > 0 && <p className="text-sm text-slate-600"><b>{openOnes.length}</b> waiting for payment · <b>{naira(waiting)}</b></p>}
      {openOnes.length === 0 && !form && <p className="rounded-xl bg-mist p-4 text-center text-sm text-slate-500">No invoices waiting for payment.</p>}
      {openOnes.map(card)}
      {others.length > 0 && <button onClick={() => setShowAll((v) => !v)} className="w-full rounded-xl border border-slate-200 py-2.5 text-sm font-semibold text-slate-600">{showAll ? 'Hide' : 'Show'} paid and cancelled ({others.length})</button>}
      {showAll && others.map(card)}
    </div>
  );
}
