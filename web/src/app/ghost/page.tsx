import type { Metadata } from 'next';
import { VslPlayer } from '@/components/VslPlayer';
import { waLink } from '@/lib/format';
import { LEGAL, REG_ID } from '@/lib/legal';
import { SITE_PRICES as P } from '@/lib/pricing';
import { startMessage } from '@/lib/ghost';
import { botNumber } from '@/lib/whatsapp';

export const metadata: Metadata = {
  title: { absolute: 'Ghost money: where did your money go? · Unbarmore' },
  description: 'A 50-second video: what Unbarmore does for a shop, inside WhatsApp. 14 days free, no card.',
  openGraph: { title: 'Ghost money 👻 Where did your money go?', description: 'Unbarmore counts it with you, inside WhatsApp.', images: ['/assets/ghost-money-cover.jpg'] },
};

/** The Ghost Money video page: the outreach follow-up and the answer after someone picks 1, 2 or 3 link here. One video, one button. */
export default async function Ghost({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const { c } = await searchParams;
  const go = waLink(botNumber(), startMessage(c));
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col items-center gap-5 px-5 py-8 text-center">
      <p className="text-sm font-bold uppercase tracking-wider text-royal">Unbarmore</p>
      <h1 className="text-2xl font-extrabold leading-tight">Where did your money go? 👻</h1>
      <div className="w-[270px] overflow-hidden rounded-[30px] border-[8px] border-slate-900 bg-slate-900 shadow-2xl">
        <VslPlayer src="/assets/ghost-money.mp4" poster="/assets/ghost-money-cover.jpg" label="Ghost money: a 50-second video of what Unbarmore does for a shop" />
      </div>
      <a href={go} className="w-full rounded-2xl bg-profit py-4 text-lg font-bold text-white shadow-lg">💬 Start free on WhatsApp</a>
      <p className="text-sm text-slate-600">{P.trialDays} days free · No card · Nothing to download. Send one sale and see your money for today.</p>
      <p className="mt-6 text-xs text-slate-400">{LEGAL.company}{REG_ID ? ` · ${REG_ID}` : ''}</p>
    </main>
  );
}
