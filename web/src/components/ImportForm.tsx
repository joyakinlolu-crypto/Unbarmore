'use client';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { FILE_OK, MAX_FILE_BYTES, parseCustomerLines, parseProductLines } from '@/lib/importRules';

type Kind = 'customers' | 'products';
interface Preview { kind: Kind; total: number; fresh: number; existing: number; changes: number; skipped: number; warnings: string[]; sample: string[]; rows: unknown[] }
interface Saved { message: string; undo_token: string | null; kind: Kind }
const newId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40).padEnd(8, 'x');

const COPY: Record<Kind, { title: string; hint: string; placeholder: string; empty: string }> = {
  customers: { title: 'Customers', hint: 'One customer per line, with a phone number if you have it.', placeholder: 'Femi Ade 08031234567\nMama Tunde 0805 123 4567\nKalu Obi', empty: 'Type or paste at least one customer.' },
  products: { title: 'Products', hint: 'One product per line: name, selling price, cost price, how many in stock. Give at least one number.', placeholder: 'Honey 500ml, 5000, 3000, 12\nLace, 15k, 10k, 40\nBraiding, 15000', empty: 'Type or paste at least one product.' },
};

export default function ImportForm({ initial = 'customers' }: { initial?: Kind }) {
  const [kind, setKind] = useState<Kind>(initial);
  const [text, setText] = useState('');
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

  return (
    <section className="space-y-4">
      <div className="flex gap-2" role="tablist" aria-label="What do you want to add?">
        {(['customers', 'products'] as Kind[]).map((k) => <button key={k} role="tab" aria-selected={kind === k} onClick={() => { setKind(k); setText(''); setError(null); setUnread([]); }} className={chip(kind === k)}>{COPY[k].title}</button>)}
      </div>
      <label className="block text-sm font-semibold">{COPY[kind].hint}
        <textarea value={text} onChange={(e) => { setText(e.target.value); setError(null); }} rows={7} placeholder={COPY[kind].placeholder} className="mt-2 w-full rounded-xl border border-slate-200 px-4 py-3 text-base font-normal outline-none focus:border-accent focus:ring-2 focus:ring-accent/20" />
      </label>
      {error && <p className="rounded-xl bg-red-50 p-3 text-sm text-alert" role="alert">{error}{unread.length > 0 && <> For example: “{unread[0]}”.</>}</p>}
      <button onClick={check} disabled={busy || !text.trim()} className="w-full rounded-xl bg-accent py-3.5 text-base font-bold text-white disabled:opacity-50">{busy ? 'Checking…' : 'Check my list'}</button>
      <div className="relative py-1 text-center text-xs uppercase tracking-wide text-slate-400"><span className="bg-[var(--bg,#f8fafc)] px-2">or</span></div>
      <div className="rounded-2xl border border-dashed border-slate-300 p-4 text-center">
        <p className="text-sm font-semibold">Already have a list in Excel or Google Sheets?</p>
        <p className="mt-1 text-xs text-slate-500">Upload it as CSV or .xlsx. Customers: a Name column (and Phone). Products: Product, Price, Cost, Quantity. Up to 2 MB. I check it before anything is saved.</p>
        <label className="mt-3 inline-block cursor-pointer rounded-xl border border-royal px-5 py-2.5 text-sm font-bold text-royal">
          Choose a file
          <input ref={fileRef} type="file" accept=".csv,.xlsx,.txt,text/csv" className="sr-only" onChange={(e) => void pickFile(e.target.files?.[0])} disabled={busy} />
        </label>
      </div>
    </section>
  );
}
