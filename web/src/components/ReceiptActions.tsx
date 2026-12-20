'use client';
import { useState } from 'react';
import { Printer, Send, Receipt } from 'lucide-react';

interface Answer { ok?: boolean; code?: string; message?: string; url?: string; filename?: string; sent?: boolean }

/**
 * A customer receipt for one entry. Tap "Receipt" to make it (the same receipt WhatsApp makes), then open it to print or save, or send it to your own WhatsApp to forward.
 * Open it on a phone or a laptop; on a laptop with a printer, the file opens in a new tab and Print works as for any PDF.
 */
export default function ReceiptActions({ id, bot }: { id: string; bot?: string | null }) {
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState<'make' | 'send' | null>(null);
  const [note, setNote] = useState<{ text: string; good: boolean; window?: boolean } | null>(null);

  async function call(deliver: 'app' | 'whatsapp'): Promise<Answer> {
    try {
      const r = await fetch('/api/receipts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ transaction_id: id, deliver }) });
      return (await r.json().catch(() => ({}))) as Answer;
    } catch { return { ok: false, message: 'No connection. Please check your data and try again.' }; }
  }
  async function make() {
    setBusy('make'); setNote(null);
    const a = await call('app');
    if (a.ok && a.url) setUrl(a.url); else setNote({ text: a.message ?? 'We could not make that receipt. Please try again.', good: false });
    setBusy(null);
  }
  async function send() {
    setBusy('send'); setNote(null);
    const a = await call('whatsapp');
    setNote({ text: a.message ?? 'We could not send it. Please try again.', good: !!a.ok, window: a.code === 'window' });
    setBusy(null);
  }

  const pill = 'inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-accent disabled:opacity-50';
  return (
    <div className="w-full space-y-1.5">
      {!url ? (
        <button type="button" onClick={make} disabled={busy !== null} className={pill}><Receipt size={12} aria-hidden />{busy === 'make' ? 'Making receipt…' : 'Receipt'}</button>
      ) : (
        <div className="flex flex-wrap gap-2">
          <a href={url} target="_blank" rel="noopener" className={pill}><Printer size={12} aria-hidden />Open / print receipt</a>
          <button type="button" onClick={send} disabled={busy !== null} className={pill}><Send size={12} aria-hidden />{busy === 'send' ? 'Sending…' : 'Send to my WhatsApp'}</button>
        </div>
      )}
      {note && (
        <p className={`text-xs ${note.good ? 'text-profit' : 'text-alert'}`} role={note.good ? 'status' : 'alert'}>
          {note.text}{note.window && bot ? <> <a className="font-semibold underline" href={`https://wa.me/${bot}?text=Hi`} target="_blank" rel="noopener">Open WhatsApp</a></> : null}
        </p>
      )}
    </div>
  );
}
