'use client';
import { useCallback, useEffect, useState } from 'react';
import { Smartphone } from 'lucide-react';

interface Row { id: string; device_label: string | null; created_at: string; last_seen_at: string; current: boolean }
const when = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/** Every device that is logged in, with a button to log any of them out. */
export default function DevicesCard() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [err, setErr] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { const r = await fetch('/api/sessions', { cache: 'no-store' }); if (!r.ok) throw new Error(); setRows(((await r.json()) as { sessions: Row[] }).sessions); setErr(false); }
    catch { setErr(true); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function end(id: string, self: boolean) {
    setBusy(id);
    try { await fetch(`/api/sessions/${id}`, { method: 'DELETE' }); } finally { setBusy(null); }
    if (self) window.location.href = '/login'; else await load();
  }
  async function endOthers(all: boolean) {
    setBusy('all');
    try { await fetch('/api/sessions/revoke-all', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ includeThisDevice: all }) }); } finally { setBusy(null); }
    if (all) window.location.href = '/login'; else await load();
  }

  if (err) return <p className="text-sm text-slate-500">Could not load your devices right now. Try again in a moment.</p>;
  if (!rows) return <p className="text-sm text-slate-400">Loading…</p>;
  return (
    <div>
      {rows.length === 0 && <p className="text-sm text-slate-500">This device was logged in before device tracking started. It is not listed, but “Log out everywhere” still ends it.</p>}
      <ul className="divide-y divide-slate-100">
        {rows.map((r) => (
          <li key={r.id} className="flex items-center gap-3 py-2.5">
            <Smartphone size={18} className="shrink-0 text-slate-400" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{r.device_label || 'Unknown device'}{r.current && <span className="ml-2 rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-profit">This device</span>}</p>
              <p className="text-xs text-slate-400">Logged in {when(r.created_at)} · last used {when(r.last_seen_at)}</p>
            </div>
            {!r.current && <button disabled={busy === r.id} onClick={() => end(r.id, false)} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 disabled:opacity-40">Log out</button>}
          </li>
        ))}
      </ul>
      <div className="mt-3 grid gap-2">
        {rows.length > 1 && <button disabled={busy === 'all'} onClick={() => endOthers(false)} className="rounded-xl border border-slate-200 py-2.5 text-sm font-medium text-slate-600 disabled:opacity-40">Log out all my other devices</button>}
        <button disabled={busy === 'all'} onClick={() => { if (confirm('Log out of every device, including this one?')) void endOthers(true); }} className="rounded-xl border border-rose-200 py-2.5 text-sm font-medium text-alert disabled:opacity-40">Log out everywhere</button>
      </div>
    </div>
  );
}
