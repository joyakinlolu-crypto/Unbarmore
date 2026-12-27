'use client';
import { useState, useTransition } from 'react';
import { giveReward } from '@/app/admin/(console)/actions';

const NOTE: Record<string, string> = {
  already_given: 'This one was already given. It will not show again.',
  not_paying: 'They are not on a paid plan any more, so there is no month to add.',
  unavailable: 'The bot could not be reached. Try again in a minute.',
};
/** One tap: give the reward. The bot adds it and thanks the owner (now, or held until they next write in). */
export default function GiveReward({ id, milestone, amountNgn }: { id: string; milestone: string; amountNgn?: number }) {
  const [done, setDone] = useState<string | null>(null);
  const [busy, start] = useTransition();
  if (done) return <span role="status" className="text-xs font-semibold text-emerald-700">{done}</span>;
  return (
    <button type="button" disabled={busy} className="rounded-lg bg-royal px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50"
      onClick={() => start(async () => { const r = await giveReward(id, milestone, amountNgn); setDone(r.ok ? `✅ Given: ${r.given}. ${r.note === 'sent' ? 'They were thanked on WhatsApp.' : 'The thank-you goes when they next write in.'}` : NOTE[r.reason] ?? 'That did not work. Try again.'); })}>
      {busy ? 'Giving…' : '🎁 Give reward'}
    </button>
  );
}
