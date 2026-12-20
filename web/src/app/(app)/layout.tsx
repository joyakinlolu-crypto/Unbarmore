import { isPaidTier } from '@/lib/tiers';
import { MessageCircle } from 'lucide-react';
import AutoRefresh from '@/components/AutoRefresh';
import InstallBanner from '@/components/InstallBanner';
import Nav from '@/components/Nav';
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
  return (
    <div className="mx-auto min-h-dvh max-w-2xl pb-28">
      {session.viewingAs && (
        <form action={exitViewAs.bind(null, business.id)} className="sticky top-0 z-30 flex items-center justify-between gap-3 bg-amber-400 px-4 py-2 text-sm font-semibold text-amber-950">
          <span>👁 Admin view: this is {business.name} as its owner sees it. Read-only.</span>
          <button className="rounded-lg bg-amber-950 px-3 py-1 text-xs text-white">Exit</button>
        </form>
      )}
      <header className="sticky top-0 z-10 flex items-center justify-between bg-royal px-4 py-3 pt-[max(env(safe-area-inset-top),0.75rem)] text-white">
        <span className="flex min-w-0 items-center gap-2.5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="Unbarmore" width={32} height={32} className="h-8 w-8 shrink-0 rounded-lg" />
          <span className="truncate font-semibold">{business.name}</span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <a href={`https://wa.me/${botNumber()}?text=${encodeURIComponent('HELP')}`} target="_blank" rel="noopener"
            className="rounded-full bg-white/15 px-3 py-0.5 text-xs font-semibold text-white" aria-label="Get help on WhatsApp">Help</a>
          <a href="/plans" aria-label="See plans" className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${t.cls}`}>{t.label}{showLeft ? ` · ${daysLeft === 0 ? 'ends today' : `${daysLeft}d left`}` : ''}</a>
        </span>
      </header>
      <InstallBanner />
      <AutoRefresh />
      {children}
      {!session.readOnly && <a href="/entry" aria-label="Record a new entry in the app" className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] right-[7.5rem] z-20 flex h-14 items-center gap-1.5 rounded-full bg-accent px-5 text-sm font-bold text-white shadow-lg shadow-blue-900/20">＋ Entry</a>}
      <a href={`https://wa.me/${botNumber()}?text=${encodeURIComponent('Hi')}`} target="_blank" rel="noopener" aria-label="Log a sale or expense on WhatsApp"
        className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] right-4 z-20 flex h-14 items-center gap-2 rounded-full bg-[#25D366] px-5 text-sm font-bold text-white shadow-lg shadow-emerald-900/25 active:scale-95">
        <MessageCircle size={20} aria-hidden /> Log
      </a>
      <Nav />
    </div>
  );
}
