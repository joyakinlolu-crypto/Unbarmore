'use client';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { customersFromTable, FILE_OK, MAX_FILE_BYTES, parseCustomerLines, parseProductLines, productsFromTable, type TableCustomer, type TableProduct } from '@/lib/importRules';

type Kind = 'customers' | 'products';
interface Preview { kind: Kind; total: number; fresh: number; existing: number; changes: number; skipped: number; warnings: string[]; sample: string[]; rows: unknown[] }
interface Saved { message: string; undo_token: string | null; kind: Kind }
const newId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40).padEnd(8, 'x');

const COPY: Record<Kind, { title: string; hint: string; placeholder: string; empty: string }> = {
  customers: { title: 'Customers', hint: 'One customer per line, with a phone number if you have it.', placeholder: 'Femi Ade 08031234567\nMama Tunde 0805 123 4567\nKalu Obi', empty: 'Type or paste at least one customer.' },
  products: { title: 'Products', hint: 'One product per line, with commas between: name, selling price, cost price, how many in stock. For example: Honey 500ml, 12000, 5500, 20', placeholder: 'Honey 500ml, 12000, 5500, 20\nLace, 15k, 10k, 40\nBraiding, 15000', empty: 'Type or paste at least one product.' },
};

/** `prefill`: products already on the list that have no cost price yet, with the cost column left for the owner to fill in. */
export default function ImportForm({ initial = 'customers', prefill = [] }: { initial?: Kind; prefill?: TableProduct[] }) {
  const [kind, setKind] = useState<Kind>(initial);
  const [text, setText] = useState('');
  const blankP = (): TableProduct => ({ name: '', price: '', cost: '', qty: '' }), blankC = (): TableCustomer => ({ name: '', phone: '' });
  const [pRows, setPRows] = useState<TableProduct[]>(() => (prefill.length ? [...prefill, blankP(), blankP()] : Array.from({ length: 5 }, blankP)));
  const [cRows, setCRows] = useState<TableCustomer[]>(() => Array.from({ length: 5 }, blankC));
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null); const [saved, setSaved] = useState<Saved | null>(null);
  const [unread, setUnread] = useState<string[]>([]); const [undone, setUndone] = useState<string | null>(null);
  const requestId = useRef(newId()); const fileRef = useRef<HTMLInputElement>(null);
  const reset = () => { setPreview(null); setSaved(null); setError(null); setUnread([]); setUndone(null); requestId.current = newId(); };

  async function post(body: Record<string, unknown>) {
    const r = await fetch('/api/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { ok: r.ok, j: (await r.json().catch(() => ({}))) as Record<string, any> };
  }
  const fail = (j: Record<string, any>) => setError(String(j.message ?? 'We could not do that. Nothing was saved. Please try again.'));

  async function check() {
    setError(null); setUnread([]);
    const parsed = kind === 'customers' ? parseCustomerLines(text) : parseProductLines(text);
    if (!parsed.rows.length) { setError(parsed.unread.length ? `I could not read ${parsed.unread.length === 1 ? 'that line' : 'those lines'}. ${kind === 'products' ? 'Each line needs a product name and at least one number.' : 'Each line needs a name.'}` : COPY[kind].empty); setUnread(parsed.unread.slice(0, 5)); return; }
    setBusy(true);
    try {
      const { ok, j } = await post({ action: 'preview', kind, rows: parsed.rows });
      if (ok && j.ok) { setPreview({ ...(j as Preview), skipped: parsed.unread.length, warnings: [...(j.warnings ?? []), ...(parsed.tooMany ? ['Only the first 500 lines were read. Add the rest afterwards.'] : [])] }); setUnread(parsed.unread.slice(0, 5)); requestId.current = newId(); }
      else fail(j);
    } catch { setError('No connection. Nothing was saved. Please check your data and try again.'); }
    setBusy(false);
  }

  /** Check what was typed into the table. Rows are read exactly as typed: no guessing which number is the price and which is the cost. */
  async function checkTable() {
    setError(null); setUnread([]);
    // "Add my cost prices": a row the owner left untouched (no cost typed, nothing changed) is not sent again.
    const typed = prefill.length ? pRows.filter((r) => r.cost.trim() || !prefill.some((q) => q.name === r.name && q.price === r.price && q.qty === r.qty)) : pRows;
    const t = kind === 'products' ? productsFromTable(typed) : customersFromTable(cRows);
    if (t.problems.length) { setError(t.problems.slice(0, 3).join(' ') + (t.problems.length > 3 ? ` (and ${t.problems.length - 3} more)` : '')); return; }
    if (!t.rows.length) { setError(kind === 'products' ? 'Type at least one product in the table.' : 'Type at least one customer in the table.'); return; }
    setBusy(true);
    try {
      const { ok, j } = await post({ action: 'preview', kind, rows: t.rows });
      if (ok && j.ok) { setPreview({ ...(j as Preview), skipped: 0, warnings: j.warnings ?? [] }); requestId.current = newId(); } else fail(j);
    } catch { setError('No connection. Nothing was saved. Please check your data and try again.'); }
    setBusy(false);
  }

  async function pickFile(f: File | undefined) {
    if (!f) return;
    setError(null); setUnread([]);
    if (!FILE_OK.test(f.name)) { setError('Please choose a CSV or Excel (.xlsx) file. In Excel or Google Sheets: File, then Download, then CSV.'); return; }
    if (f.size > MAX_FILE_BYTES) { setError('That file is too big (the limit is 2 MB). Split it and add the parts one by one.'); return; }
    setBusy(true);
    try {
      const bytes = new Uint8Array(await f.arrayBuffer()); let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      const { ok, j } = await post({ action: 'preview_file', filename: f.name, data_base64: btoa(bin) });
      if (ok && j.ok) { setKind(j.kind); setPreview(j as Preview); requestId.current = newId(); } else fail(j);
    } catch { setError('No connection. Nothing was saved. Please check your data and try again.'); }
    if (fileRef.current) fileRef.current.value = '';
    setBusy(false);
  }

  async function save() {
    if (!preview) return;
    setBusy(true); setError(null);
    try {
      const { ok, j } = await post({ action: 'commit', kind: preview.kind, rows: preview.rows, request_id: requestId.current });
      if (ok && j.ok) { setSaved({ message: String(j.message ?? 'Saved ✅'), undo_token: j.undo_token ?? null, kind: preview.kind }); setPreview(null); setText(''); }
      else fail(j);
    } catch { setError('No connection. Please check your data. If you are not sure it saved, look at your list before trying again.'); }
    setBusy(false);
  }

  async function undo() {
    if (!saved?.undo_token) return;
    setBusy(true); setError(null);
    try {
      const { ok, j } = await post({ action: 'undo', undo_token: saved.undo_token });
      if (ok && j.ok) { setUndone(String(j.message ?? 'Done.')); setSaved(null); } else fail(j);
    } catch { setError('No connection. Please try again.'); }
    setBusy(false);
  }

  const chip = (on: boolean) => `flex-1 rounded-xl border px-3 py-2.5 text-center text-sm font-semibold ${on ? 'border-royal bg-royal text-white' : 'border-slate-200 text-slate-600'}`;
  const listHref = saved?.kind === 'products' || preview?.kind === 'products' ? '/ledger?tab=stock' : '/ledger?tab=customers';

  if (saved) return (
    <section className="space-y-4 rounded-3xl border border-emerald-200 bg-emerald-50 p-5" role="status">
      <p className="text-lg font-extrabold text-profit">{saved.message}</p>
      <p className="text-sm text-slate-600">This only sets your list and your numbers. It is not counted as a sale or a purchase, and nobody was messaged.</p>
      {error && <p className="rounded-xl bg-red-50 p-3 text-sm text-alert" role="alert">{error}</p>}
      <div className="grid grid-cols-2 gap-2">
        <Link href={listHref} className="rounded-xl bg-accent py-3 text-center font-bold text-white">See my list</Link>
        <button onClick={() => { reset(); }} className="rounded-xl border border-accent py-3 font-bold text-accent">Add more</button>
      </div>
      {saved.undo_token && <button onClick={undo} disabled={busy} className="w-full rounded-xl border border-slate-300 py-2.5 text-sm font-semibold text-slate-600 disabled:opacity-50">↩️ Undo (works for 10 minutes)</button>}
    </section>
  );

  if (undone) return (
    <section className="space-y-3 rounded-3xl border border-slate-200 bg-white p-5" role="status">
      <p className="font-bold">{undone}</p>
      <button onClick={reset} className="w-full rounded-xl bg-accent py-3 font-bold text-white">Add again</button>
    </section>
  );

  if (preview) return (
    <section className="space-y-4 rounded-3xl border border-slate-200 bg-white p-5">
      <h2 className="text-lg font-extrabold">Check before saving</h2>
      <p className="text-sm">
        {preview.kind === 'customers' ? 'Customers' : 'Products'}: <b>{preview.fresh} new</b>
        {preview.existing > 0 && <> · <b>{preview.existing}</b> already on your list{preview.changes > 0 ? <> (<b>{preview.changes}</b> would change)</> : ' (nothing would change)'}</>}
      </p>
      <ul className="space-y-1 rounded-xl bg-slate-50 p-3 text-sm text-slate-700">{preview.sample.map((s) => <li key={s}>• {s}</li>)}{preview.total > preview.sample.length && <li className="text-slate-400">…and {preview.total - preview.sample.length} more</li>}</ul>
      {preview.warnings.map((w) => <p key={w} className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">⚠️ {w}</p>)}
      {(preview.skipped > 0 || unread.length > 0) && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">⚠️ {preview.skipped || unread.length} line{(preview.skipped || unread.length) === 1 ? ' was' : 's were'} left out because I could not read {(preview.skipped || unread.length) === 1 ? 'it' : 'them'}.{unread.length > 0 && <> For example: “{unread[0]}”.</>}</p>}
      {error && <p className="rounded-xl bg-red-50 p-3 text-sm text-alert" role="alert">{error}</p>}
      <div className="grid grid-cols-2 gap-2">
        <button onClick={() => setPreview(null)} disabled={busy} className="rounded-xl border border-slate-300 py-3 font-bold text-slate-600 disabled:opacity-50">Go back</button>
        <button onClick={save} disabled={busy} className="rounded-xl bg-accent py-3 font-bold text-white disabled:opacity-50">{busy ? 'Saving…' : preview.fresh && !preview.changes ? `Add ${preview.fresh}` : 'Save'}</button>
      </div>
    </section>
  );

  const cell = 'w-full min-w-0 rounded-lg border border-slate-200 px-1.5 py-2.5 text-[15px] outline-none focus:border-accent focus:ring-2 focus:ring-accent/20';
  const setP = (i: number, k: keyof TableProduct, v: string) => setPRows((rs) => rs.map((r, n) => (n === i ? { ...r, [k]: v } : r)));
  const setC = (i: number, k: keyof TableCustomer, v: string) => setCRows((rs) => rs.map((r, n) => (n === i ? { ...r, [k]: v } : r)));
  const numeric = (v: string) => v.replace(/[^0-9.,kKmM₦]/g, '');
  const rowCount = kind === 'products' ? pRows.length : cRows.length;
  return (
    <section className="space-y-4">
      <div className="flex gap-2" role="tablist" aria-label="What do you want to add?">
        {(['customers', 'products'] as Kind[]).map((k) => <button key={k} role="tab" aria-selected={kind === k} onClick={() => { setKind(k); setError(null); setUnread([]); }} className={chip(kind === k)}>{COPY[k].title}</button>)}
      </div>

      {kind === 'products' ? (
        <div className="space-y-2">
          <p className="text-sm font-semibold">{prefill.length ? 'These products have no cost price yet. Type what each one costs you in the Cost price column.' : 'Type each product on its own row. Fill in what you know.'}</p>
          <div className="overflow-x-auto rounded-2xl border border-slate-200">
            <table className="w-full table-fixed border-collapse text-left text-sm">
              <thead><tr className="bg-slate-50 text-xs text-slate-600"><th className="w-[32%] p-1.5 font-semibold">Product</th><th className="w-[24%] p-1.5 font-semibold">Selling price ₦</th><th className="w-[24%] p-1.5 font-semibold">Cost price ₦</th><th className="w-[14%] p-1.5 font-semibold">In stock</th><th className="w-[6%] p-0"><span className="sr-only">Remove</span></th></tr></thead>
              <tbody>
                {pRows.map((r, i) => (
                  <tr key={i} className="border-t border-slate-100 align-top">
                    <td className="p-1"><input aria-label={`Product ${i + 1}`} value={r.name} onChange={(e) => setP(i, 'name', e.target.value)} maxLength={80} placeholder={i === 0 ? 'Honey 500ml' : ''} className={cell} /></td>
                    <td className="p-1"><input aria-label={`Selling price ${i + 1}`} value={r.price} onChange={(e) => setP(i, 'price', numeric(e.target.value))} inputMode="decimal" placeholder={i === 0 ? '12,000' : ''} className={cell} /></td>
                    <td className="p-1"><input aria-label={`Cost price ${i + 1}`} value={r.cost} onChange={(e) => setP(i, 'cost', numeric(e.target.value))} inputMode="decimal" placeholder={i === 0 ? '5,500' : ''} className={cell} /></td>
                    <td className="p-1"><input aria-label={`In stock ${i + 1}`} value={r.qty} onChange={(e) => setP(i, 'qty', e.target.value.replace(/[^0-9.,]/g, ''))} inputMode="decimal" placeholder={i === 0 ? '20' : ''} className={cell} /></td>
                    <td className="p-1 text-center">{pRows.length > 1 && <button type="button" aria-label={`Remove row ${i + 1}`} onClick={() => setPRows((rs) => rs.filter((_x, n) => n !== i))} className="px-1 py-2 text-slate-400">✕</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-slate-500"><b>Selling price</b> is what the customer pays. <b>Cost price</b> is what one costs you to make or buy: with it I can show your real profit. <b>In stock</b> is how many you have now.</p>
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-sm font-semibold">Type each customer on its own row.</p>
          <div className="overflow-x-auto rounded-2xl border border-slate-200">
            <table className="w-full table-fixed border-collapse text-left text-sm">
              <thead><tr className="bg-slate-50 text-xs text-slate-600"><th className="w-[50%] p-1.5 font-semibold">Customer name</th><th className="w-[42%] p-1.5 font-semibold">Phone (optional)</th><th className="w-[8%] p-0"><span className="sr-only">Remove</span></th></tr></thead>
              <tbody>
                {cRows.map((r, i) => (
                  <tr key={i} className="border-t border-slate-100 align-top">
                    <td className="p-1"><input aria-label={`Customer ${i + 1}`} value={r.name} onChange={(e) => setC(i, 'name', e.target.value)} maxLength={80} placeholder={i === 0 ? 'Femi Ade' : ''} className={cell} /></td>
                    <td className="p-1"><input aria-label={`Phone ${i + 1}`} value={r.phone} onChange={(e) => setC(i, 'phone', e.target.value.replace(/[^0-9+\s-]/g, ''))} inputMode="tel" placeholder={i === 0 ? '0803 123 4567' : ''} className={cell} /></td>
                    <td className="p-1 text-center">{cRows.length > 1 && <button type="button" aria-label={`Remove row ${i + 1}`} onClick={() => setCRows((rs) => rs.filter((_x, n) => n !== i))} className="px-1 py-2 text-slate-400">✕</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {rowCount < 100 && <button type="button" onClick={() => (kind === 'products' ? setPRows((rs) => [...rs, ...Array.from({ length: 3 }, blankP)]) : setCRows((rs) => [...rs, ...Array.from({ length: 3 }, blankC)]))} className="w-full rounded-xl border border-dashed border-slate-300 py-2.5 text-sm font-bold text-royal">＋ Add more rows</button>}
      {error && !preview && <p className="rounded-xl bg-red-50 p-3 text-sm text-alert" role="alert">{error}</p>}
      <button onClick={checkTable} disabled={busy} className="w-full rounded-xl bg-accent py-3.5 text-base font-bold text-white disabled:opacity-50">{busy ? 'Checking…' : 'Check my list'}</button>

      <details className="rounded-2xl border border-slate-200 p-3">
        <summary className="cursor-pointer text-sm font-semibold text-royal">Have a long list? Paste it, or upload a file</summary>
        <div className="mt-3 space-y-3">
          <label className="block text-sm font-semibold">{COPY[kind].hint}
            <textarea value={text} onChange={(e) => { setText(e.target.value); setError(null); }} rows={6} placeholder={COPY[kind].placeholder} className="mt-2 w-full rounded-xl border border-slate-200 px-4 py-3 text-base font-normal outline-none focus:border-accent focus:ring-2 focus:ring-accent/20" />
          </label>
          <button onClick={check} disabled={busy || !text.trim()} className="w-full rounded-xl border border-royal py-3 font-bold text-royal disabled:opacity-50">{busy ? 'Checking…' : 'Check the pasted list'}</button>
          <div className="rounded-2xl border border-dashed border-slate-300 p-4 text-center">
            <p className="text-sm font-semibold">Already have a list in Excel or Google Sheets?</p>
            <p className="mt-1 text-xs text-slate-500">Upload it as CSV or .xlsx. Customers: a Name column (and Phone). Products: Product, Price, Cost, Quantity. Up to 2 MB. I check it before anything is saved.</p>
            <label className="mt-3 inline-block cursor-pointer rounded-xl border border-royal px-5 py-2.5 text-sm font-bold text-royal">
              Choose a file
              <input ref={fileRef} type="file" accept=".csv,.xlsx,.txt,text/csv" className="sr-only" onChange={(e) => void pickFile(e.target.files?.[0])} disabled={busy} />
            </label>
          </div>
        </div>
      </details>
    </section>
  );
}
