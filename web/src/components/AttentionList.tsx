import Link from 'next/link';
import CheckIn from '@/components/CheckIn';
import RepliedButton from '@/components/RepliedButton';
import { checkInState, daysAgo } from '@/lib/adminMetrics';

export type Item = { id: string; name: string; note: string; message?: string; phone?: string | null; lastMessagedAt?: string | null; timesMessaged?: number; repliedAt?: string | null };
/**
 * One list of shops that need you. Shops messaged in the last 7 days move to "Messaged, waiting" (no Message button), so nobody is messaged twice by mistake.
 * After 7 days with no change they come back up, marked "messaged 9 days ago", with "Message again".
 */
export default function AttentionList({ title, empty, items }: { title: string; empty: string; items: Item[] }) {
  const toDo = items.filter((s) => checkInState(s.lastMessagedAt ?? null) !== 'waiting');
  const waiting = items.filter((s) => checkInState(s.lastMessagedAt ?? null) === 'waiting');
  return (
    <section className="rounded-2xl bg-white p-4 shadow-sm">
      <h3 className="font-semibold">{title} {toDo.length > 0 && <span className="ml-1 inline-block whitespace-nowrap rounded-full bg-red-50 px-2 py-0.5 text-xs font-bold text-red-700">{toDo.length} to message</span>}</h3>
      {items.length === 0 ? <p className="mt-2 text-sm text-slate-400">{empty}</p> : toDo.length === 0 ? <p className="mt-2 text-sm text-emerald-700">✅ Everyone here has been messaged.</p> : (
        <ul className="mt-2 divide-y divide-slate-100 text-sm">{toDo.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2.5">
            <span><Link href={`/admin/shops/${s.id}`} className="font-medium text-royal hover:underline">{s.name}</Link>
              {s.lastMessagedAt && <span className="block text-xs text-amber-700">Messaged {daysAgo(s.lastMessagedAt)}, no change yet</span>}</span>
            <span className="ml-auto text-right text-slate-500">{s.note}</span>
            {s.message && <CheckIn id={s.id} phone={s.phone ?? null} initial={s.message} compact label={s.lastMessagedAt ? '💬 Message again' : '💬 Message'} />}
          </li>
        ))}</ul>
      )}
      {waiting.length > 0 && (
        <details className="mt-2 rounded-xl bg-slate-50 p-3 text-sm">
          <summary className="cursor-pointer font-semibold text-slate-600">⏳ Messaged, waiting ({waiting.length})</summary>
          <ul className="mt-2 space-y-1.5">{waiting.map((s) => (
            <li key={s.id} className="flex justify-between gap-3"><Link href={`/admin/shops/${s.id}`} className="text-royal hover:underline">{s.name}</Link>
              <span className="flex items-center gap-2 text-right text-xs text-slate-500">{s.repliedAt ? <span className="font-semibold text-emerald-700">💬 replied {daysAgo(s.repliedAt)}</span> : <>messaged {daysAgo(s.lastMessagedAt!)}{(s.timesMessaged ?? 0) > 1 ? ` · ${s.timesMessaged} times` : ''} <RepliedButton id={s.id} /></>}</span></li>
          ))}</ul>
          <p className="mt-2 text-xs text-slate-400">They come back up after 7 days if nothing changes. If they start recording, they leave this list by themselves.</p>
        </details>
      )}
    </section>
  );
}

