import Link from 'next/link';
import CopyButton from '@/components/CopyButton';
import { requireSession } from '@/lib/auth';
import { ngn } from '@/lib/format';
import { botNumber } from '@/lib/whatsapp';
import { HOLD_DAYS, REFERRAL, rewardFor } from '@/lib/referral';
import { loadReferralCard, REFERRED_ICON, REFERRED_WORD } from '@/lib/referredShops';
import { referralLink, SHARE_KINDS, SHARE_LABEL, shareText } from '@/lib/shareText';

export const metadata = { title: 'Refer and earn' };
export const dynamic = 'force-dynamic';

export default async function Referrals() {
  const { business: b } = await requireSession();
  const bot = botNumber();
  const data = await loadReferralCard(b.id, Number(b.referral_wallet_ngn ?? 0));
  const link = referralLink(bot, b.referral_code);
  return (
    <main className="space-y-4 p-4">
      <header>
        <h1 className="text-2xl font-extrabold">Refer and earn</h1>
        <p className="text-sm text-slate-500">When a shop you bring subscribes, you earn cash on its first payment: {Math.round(REFERRAL.REWARD_PCT.monthly * 100)}% if it pays monthly (Starter {ngn(rewardFor(10000, 'monthly'))}, Growth {ngn(rewardFor(25000, 'monthly'))}) or {Math.round(REFERRAL.REWARD_PCT.annual * 100)}% if it pays yearly. A reward waits {HOLD_DAYS.monthly} days ({HOLD_DAYS.annual} if yearly) in case of a refund, then it is yours.</p>
      </header>

      <section className="grid grid-cols-2 gap-3 md:grid-cols-4" aria-label="Your referrals">
        {[['Shops you brought', String(data.brought)], ['Of those, paid', String(data.paid)], ['Earned so far', ngn(data.earned)], ['Ready to withdraw', ngn(data.wallet)]].map(([l, v]) => (
          <div key={l} className="rounded-2xl border border-slate-100 p-3 shadow-sm"><p className="text-xs text-slate-500">{l}</p><p className="text-xl font-extrabold">{v}</p></div>
        ))}
      </section>
      <p className="text-sm"><Link href="/settings#referral" className="font-semibold text-royal underline">Wallet and cash out →</Link></p>

      <section className="space-y-3" aria-label="Messages to share">
        <h2 className="font-semibold">Post it on your status or send it to a friend</h2>
        {SHARE_KINDS.map((k) => {
          const text = shareText(k, link);
          return (
            <div key={k} className="rounded-2xl border border-slate-100 p-4 shadow-sm">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">{SHARE_LABEL[k]}</p>
              <p className="mt-2 whitespace-pre-line text-sm">{text}</p>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <a href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener" className="rounded-xl bg-accent py-2.5 text-center text-sm font-semibold text-white">Share on WhatsApp</a>
                <CopyButton text={text} />
              </div>
            </div>
          );
        })}
        <p className="text-xs text-slate-500">Tip: tap Copy, open WhatsApp, go to Status, add a text status and paste it. Your code <b>{b.referral_code}</b> is already inside the link.</p>
      </section>

      <section className="rounded-2xl border border-slate-100 p-4 shadow-sm" aria-label="Shops you brought">
        <h2 className="font-semibold">Shops you brought</h2>
        {data.shops.length === 0 ? <p className="mt-2 text-sm text-slate-500">No one yet. Post your message above and they will show here as soon as they join.</p> : (
          <ul className="mt-2 divide-y divide-slate-100 text-sm">
            {data.shops.map((s, i) => <li key={`${s.name}-${i}`} className="flex justify-between gap-3 py-2"><span className="font-medium">{s.name}</span><span className="text-slate-500">{REFERRED_ICON[s.status]} {REFERRED_WORD[s.status]}</span></li>)}
          </ul>
        )}
        <p className="mt-2 text-xs text-slate-400">Joined = signed up. Using it = recording sales. Paid = subscribed. You only see the name and this status, never their sales or what they paid.</p>
      </section>
    </main>
  );
}
