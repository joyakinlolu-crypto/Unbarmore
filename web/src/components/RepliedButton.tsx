'use client';
import { useState, useTransition } from 'react';
import { noteCheckIn } from '@/app/admin/(console)/actions';

/** "They replied": a reply reaches the founder's phone, not the admin, so one tap notes it here. */
export default function RepliedButton({ id }: { id: string }) {
  const [done, setDone] = useState(false);
  const [busy, start] = useTransition();
  if (done) return <span className="font-semibold text-emerald-700">💬 replied today</span>;
  return <button type="button" disabled={busy} onClick={() => start(async () => { const r = await noteCheckIn(id, 'replied'); if (r.ok) setDone(true); })}
    className="rounded-lg border border-emerald-300 px-2 py-0.5 font-semibold text-emerald-700 disabled:opacity-50">They replied</button>;
}
