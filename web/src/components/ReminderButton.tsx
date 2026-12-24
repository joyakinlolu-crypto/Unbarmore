'use client';
import { useState } from 'react';
import { MessageCircle } from 'lucide-react';
import { reminderDraft, type ReminderLang } from '@/lib/debtReminders';
import { ngn, waLink } from '@/lib/format';
import { isPlaceholderName } from '@/lib/placeholderName';

const LANGS: [ReminderLang, string][] = [['english', 'English'], ['pidgin', 'Pidgin'], ['yoruba', 'Yoruba']];

/**
 * The green WhatsApp button next to someone who owes money. It does not send anything: it opens a small editor with the reminder already written (firmer for an older debt,
 * and offering part-payment on a big one), in English, Pidgin or Yoruba. The owner can change any word, then "Open WhatsApp" opens the chat with exactly that text typed in.
 * WhatsApp lets them edit once more before they press send.
 */
export default function ReminderButton({ name, amountNgn, days, business, phone, size = 40, label }: { name: string; amountNgn: number; days: number; business: string; phone: string | null; size?: number; label?: string }) {
  const [open, setOpen] = useState(false);
  const [lang, setLang] = useState<ReminderLang>('english');
  const draft = (l: ReminderLang) => reminderDraft({ customer: name, amountNgn, business, days, lang: l });
  const [text, setText] = useState(() => draft('english').text);
  const d = draft(lang);
  const pick = (l: ReminderLang) => { setLang(l); setText(draft(l).text); };   // a new language starts from that language's wording
  const close = () => { setOpen(false); setLang('english'); setText(draft('english').text); };
  if (isPlaceholderName(name)) return null;   // money on an entry with no customer name: there is nobody to remind

  return (
    <>
      {label
        ? <button type="button" onClick={() => setOpen(true)} aria-label={`Write a reminder to ${name}`} className="inline-flex min-h-10 shrink-0 items-center rounded-full bg-[#25D366] px-4 text-xs font-semibold text-white">{label}</button>
        : <button type="button" onClick={() => setOpen(true)} aria-label={`Write a reminder to ${name}`} style={{ width: size, height: size }} className="grid shrink-0 place-items-center rounded-full bg-[#25D366] text-white"><MessageCircle size={18} /></button>}
      {open && (
        <div role="dialog" aria-modal="true" aria-label={`Reminder to ${name}`} className="fixed inset-0 z-50 flex items-end bg-black/40 sm:items-center sm:justify-center" onClick={close}>
          <div className="w-full max-w-md space-y-3 rounded-t-3xl bg-white p-4 sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
            <div>
              <h3 className="font-bold">Reminder to {name}</h3>
              <p className="text-xs text-slate-500">{d.label} · {ngn(amountNgn)} · {days < 1 ? 'owed since today' : `${days} day${days === 1 ? '' : 's'}`}{d.offersPart ? ' · offers part-payment' : ''}</p>
            </div>
            <div className="grid grid-cols-3 gap-2" role="group" aria-label="Language">
              {LANGS.map(([l, label]) => <button key={l} type="button" aria-pressed={lang === l} onClick={() => pick(l)} className={`rounded-xl px-2 py-2 text-sm font-semibold ${lang === l ? 'bg-royal text-white' : 'border border-slate-200 text-slate-600'}`}>{label}</button>)}
            </div>
            <label className="block text-sm"><span className="sr-only">Message</span>
              <textarea value={text} onChange={(e) => setText(e.target.value)} rows={7} className="w-full rounded-xl border border-slate-200 p-3 text-sm" />
            </label>
            <p className="text-xs text-slate-500">Change anything you like. Nothing is sent until you press send in WhatsApp.</p>
            {!phone && <p className="rounded-xl bg-amber-50 p-2 text-xs text-amber-900">No number is saved for {name}, so WhatsApp will ask you to pick the contact.</p>}
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={close} className="rounded-xl border border-slate-200 py-3 text-sm font-semibold text-slate-600">Cancel</button>
              <a href={waLink(phone, text)} target="_blank" rel="noopener" onClick={() => setOpen(false)} className="rounded-xl bg-[#25D366] py-3 text-center text-sm font-semibold text-white">Open WhatsApp</a>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
