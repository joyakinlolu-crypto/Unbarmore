import Link from 'next/link';
import { Gift, Share2 } from 'lucide-react';
import { ngn } from '@/lib/format';

/** The "Refer and earn" card on the Overview: always visible, short, with one big Share button. The full page has all the share messages and the list of shops brought. */
export default function ReferCard({ brought, paid, earned, shareUrl }: { brought: number; paid: number; earned: number; shareUrl: string }) {
  return (
    <section className="rounded-3xl bg-gradient-to-br from-royal to-accent p-4 text-white" aria-label="Refer and earn">
      <h2 className="flex items-center gap-2 font-semibold"><Gift size={18} /> Earn cash: bring a shop owner</h2>
      {brought > 0 ? (
        <p className="mt-1 text-sm text-blue-100">You have brought <b className="text-white">{brought} {brought === 1 ? 'shop' : 'shops'}</b>: <b className="text-white">{paid}</b> paid. Earned so far: <b className="text-white">{ngn(earned)}</b>.</p>
      ) : (
        <p className="mt-1 text-sm text-blue-100">Post your link on your WhatsApp status. When a shop you bring subscribes, you earn up to 30% of its first payment, in cash.</p>
      )}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <a href={shareUrl} target="_blank" rel="noopener" className="flex items-center justify-center gap-2 rounded-xl bg-white py-3 text-sm font-semibold text-royal"><Share2 size={16} /> Share on WhatsApp</a>
        <Link href="/referrals" className="flex items-center justify-center rounded-xl bg-white/15 py-3 text-sm font-semibold">{brought > 0 ? 'See who joined' : 'More ways to share'}</Link>
      </div>
    </section>
  );
}
