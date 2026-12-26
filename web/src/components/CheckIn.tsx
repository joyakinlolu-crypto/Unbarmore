'use client';
import { useState, useTransition } from 'react';
import { handoffNote } from '@/lib/checkIn';
import { waLink } from '@/lib/format';
import { noteCheckIn, sendCheckIn } from '@/app/admin/(console)/actions';

/**
 * Message a shop owner. The message is chosen for what the shop has done, and can be changed. "Send to my prospecting line" asks the bot to deliver it to that
 * line (a web link can not choose which WhatsApp line opens); "Open on this phone" is the plain link. Every way of messaging is remembered (so the shop moves to
 * "Messaged, waiting" and nobody messages it twice by mistake), including "I already messaged them" for a message sent outside the admin.
 */
export default function CheckIn({ id, phone, initial, compact = false, label = '💬 Message' }: { id: string; phone: string | null; initial: string; compact?: boolean; label?: string }) {
  const [open, setOpen] = useState(!compact);
  const [text, setText] = useState(initial);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, start] = useTransition();
  if (!open) return <button type="button" onClick={() => setOpen(true)} className="rounded-lg bg-[#25D366] px-3 py-1.5 text-xs font-bold text-white">{label}</button>;
  return (
    <div className="w-full basis-full space-y-2 text-left" data-checkin={id}>
      <label className="block text-xs font-semibold text-slate-500" htmlFor={`ci-${id}`}>Message (you can change it)</label>
      <textarea id={`ci-${id}`} value={text} onChange={(e) => setText(e.target.value)} rows={5} maxLength={700} className="w-full rounded-xl border border-slate-300 p-3 text-sm" />
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy || text.trim().length < 10}
          onClick={() => start(async () => { const r = await sendCheckIn(id, text); setNote({ ok: r.ok, text: handoffNote(r) }); })}
          className="rounded-xl bg-[#25D366] px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{busy ? 'Sending…' : '📲 Send to my prospecting line'}</button>
        {phone && <a href={waLink(phone, text)} target="_blank" rel="noopener" onClick={() => { void noteCheckIn(id, 'opened'); setNote({ ok: true, text: 'Opened on this phone. It is marked as messaged.' }); }}
          className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold">Open on this phone</a>}
        <button type="button" disabled={busy}
          onClick={() => start(async () => { const r = await noteCheckIn(id, 'marked'); setNote({ ok: r.ok, text: r.ok ? 'Marked as messaged. It moves to "Messaged, waiting" for 7 days.' : 'That did not save. Try again.' }); })}
          className="rounded-xl px-3 py-2 text-sm font-semibold text-slate-600 underline">✅ I already messaged them</button>
        {compact && <button type="button" onClick={() => setOpen(false)} className="px-2 text-sm text-slate-500">Close</button>}
      </div>
      {note && <p role="status" className={`rounded-xl p-3 text-sm ${note.ok ? 'bg-emerald-50 text-emerald-900' : 'bg-amber-50 text-amber-900'}`}>{note.text}</p>}
    </div>
  );
}
