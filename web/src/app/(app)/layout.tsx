import { isPaidTier } from '@/lib/tiers';
import AutoRefresh from '@/components/AutoRefresh';
import InstallBanner from '@/components/InstallBanner';
import Nav from '@/components/Nav';
import { MessageCircle } from 'lucide-react';
import { greeting } from '@/lib/format';
import { requireSession } from '@/lib/auth';
import { botNumber } from '@/lib/whatsapp';
import { exitViewAs } from '@/app/admin/(console)/actions';

const TIER: Record<string, { label: string; cls: string }> = {
  trial: { label: 'Free trial', cls: 'bg-amber-100 text-amber-800' },
  free_limited: { label: 'Free plan', cls: 'bg-slate-100 text-slate-600' },
  lite: { label: 'Lite', cls: 'bg-sky-100 text-royal' },
  starter_5k: { label: 'Starter', cls: 'bg-blue-100 text-royal' },
  growth_15k: { label: 'Growth', cls: 'bg-emerald-100 text-profit' },
};

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await requireSession();
  const { business } = session;
  const t = TIER[business.subscription_tier]!;
  // Days left on a trial or a short paid plan, so nobody is surprised when it ends. Paid plans get a 3-day grace after the date.
  const endIso = business.subscription_tier === 'trial' ? business.trial_ends_at : isPaidTier(business.subscription_tier) ? new Date(new Date(business.subscription_expires_at).getTime() + 3 * 86_400_000).toISOString() : null;
  const daysLeft = endIso ? Math.ceil((new Date(endIso).getTime() - Date.now()) / 86_400_000) : null;
  const showLeft = daysLeft !== null && daysLeft >= 0 && daysLeft <= 14;
  const wa = `https://wa.me/${botNumber()}?text=${encodeURIComponent('Hi')}`;
  return (
    <div className="mx-auto min-h-dvh max-w-2xl pb-28">
      {session.viewingAs && (
        <form action={exitViewAs.bind(null, business.id)} className="sticky top-0 z-30 flex items-center justify-between gap-3 bg-amber-400 px-4 py-2 text-sm font-semibold text-amber-950">
          <span>👁 Admin view: this is {business.name} as its owner sees it. Read-only.</span>
          <button className="rounded-lg bg-amber-950 px-3 py-1 text-xs text-white">Exit</button>
        </form>
      )}
      <header className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-100 bg-white/95 px-4 py-2.5 pt-[max(env(safe-area-inset-top),0.625rem)] backdrop-blur">
        <span className="flex min-w-0 items-center gap-2.5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="Unbarmore" width={34} height={34} className="h-[34px] w-[34px] shrink-0 rounded-lg" />
          <span className="min-w-0">
            <span className="block truncate text-[15px] font-bold leading-tight text-ink">{business.name}</span>
            <span className="block text-xs text-slate-500">{greeting()}</span>
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <a href="/plans" aria-label="See plans" className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${t.cls}`}>{t.label}{showLeft ? ` · ${daysLeft === 0 ? 'ends today' : `${daysLeft}d left`}` : ''}</a>
          <a href={wa} target="_blank" rel="noopener" aria-label="Log on WhatsApp" title="Log on WhatsApp" className="grid h-9 w-9 place-items-center rounded-full bg-emerald-50 text-emerald-600"><MessageCircle size={19} aria-hidden /></a>
        </span>
      </header>
      <InstallBanner />
      <AutoRefresh />
      {children}
      <Nav waLink={wa} readOnly={!!session.readOnly} />
    </div>
  );
}
