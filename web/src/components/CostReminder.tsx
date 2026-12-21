import Link from 'next/link';
import { ngn } from '@/lib/format';

/**
 * "Tell me what your goods cost you." Without a cost price there is no real profit, only a guess, so this is shown wherever a profit is shown and some sales have no cost.
 * One tap to the place where the costs are added (the product list), and the WhatsApp way in a line.
 */
export default function CostReminder({ value }: { value: number }) {
  return (
    <section role="note" className="rounded-3xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
      <h2 className="font-semibold">💡 Add what your goods cost you</h2>
      <p className="mt-1">{ngn(value)} of your sales has no cost price, so your profit is only a guess. Tell me what each item cost you to make or buy, and you will see your real profit.</p>
      <p className="mt-1 text-xs text-amber-900/80">On WhatsApp, just say: <i>lace costs me 15k</i>.</p>
      <Link href="/import?tab=products&costs=1" className="mt-3 inline-block rounded-xl bg-amber-500 px-4 py-2.5 font-bold text-white">Add my cost prices</Link>
    </section>
  );
}
