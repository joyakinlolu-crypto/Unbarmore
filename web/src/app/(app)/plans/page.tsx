import { CheckCircle2 } from 'lucide-react';
import PlanPicker, { type PlanView } from '@/components/PlanPicker';
import StopRenewing from '@/components/StopRenewing';
import { requireSession } from '@/lib/auth';
import { availability } from '@/lib/billing';
import { LITE_FEATURES, LITE_NOT_INCLUDED, liteOnSale, SITE_PRICES as P } from '@/lib/pricing';
import { isPaidTier, PAID_LABEL } from '@/lib/tiers';
import { botNumber } from '@/lib/whatsapp';

export const metadata = { title: 'Plans' };
export const dynamic = 'force-dynamic';

const RANK = { lite: 1, starter_5k: 2, growth_15k: 3 } as const;

export default async function Plans({ searchParams }: { searchParams: Promise<{ paid?: string }> }) {
  const { business: b, readOnly, role } = await requireSession();
  const renewsByCard = isPaidTier(b.subscription_tier) && !!(b as unknown as { paystack_subscription_code?: string | null }).paystack_subscription_code;
  const endLabel = new Date(b.subscription_expires_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Lagos' });
  const { paid } = await searchParams;
  const avail = availability();
  const mine = isPaidTier(b.subscription_tier) ? RANK[b.subscription_tier] : 0;
  const state = (t: keyof typeof RANK): PlanView['state'] => (RANK[t] === mine ? 'current' : RANK[t] < mine ? 'lower' : 'choose');
  const plans: PlanView[] = [
    ...(liteOnSale() ? [{
      tier: 'lite' as const, name: 'Lite', monthly: P.lite.monthly, annual: P.lite.annual, state: state('lite'), canMonthly: avail.lite.monthly, canAnnual: avail.lite.annual,
      bullets: [...LITE_FEATURES.map((f) => f.title), 'Voice notes in your language'], note: LITE_NOT_INCLUDED,
    }] : []),
    {
      tier: 'starter_5k', name: 'Starter', recommended: true, monthly: P.starter.monthly, annual: P.starter.annual, state: state('starter_5k'), canMonthly: avail.starter_5k.monthly, canAnnual: avail.starter_5k.annual,
      bullets: ['Unlimited sales and expense logging', 'Voice notes in your language', `${P.starter.videos} sales videos a month, no watermark`, 'Debt reminders, receipts, flyers, Sunday report', 'Your own brand colour on receipts, invoices and flyers'],
    },
    {
      tier: 'growth_15k', name: 'Growth', monthly: P.growth.monthly, annual: P.growth.annual, state: state('growth_15k'), canMonthly: avail.growth_15k.monthly, canAnnual: avail.growth_15k.annual,
      bullets: ['Everything in Starter', `${P.growth.videos} videos a month`, 'Up to 10 staff numbers, with sale alerts to you', 'Live Google Sheets sync'],
    },
  ];
  return (
    <main className="space-y-4 p-4">
      <header>
        <h1 className="text-2xl font-extrabold">Plans</h1>
        <p className="text-sm text-slate-500">You are on <b className="text-ink">{isPaidTier(b.subscription_tier) ? PAID_LABEL[b.subscription_tier] : b.subscription_tier === 'trial' ? 'the free trial' : 'the free plan'}</b>. Pick a plan and pay here. No WhatsApp needed.</p>
      </header>
      {paid === '1' && (
        <p className="flex items-start gap-2 rounded-2xl bg-emerald-50 p-4 text-sm text-profit" role="status">
          <CheckCircle2 size={18} className="mt-0.5 shrink-0" aria-hidden /> <span><b>Thank you.</b> Your payment is being confirmed. Your plan switches on within a minute: refresh this page, or open Settings to see it.</span>
        </p>
      )}
      {renewsByCard && !readOnly && role === 'owner' && <StopRenewing plan={PAID_LABEL[b.subscription_tier as keyof typeof PAID_LABEL]} end={endLabel} />}
      {readOnly ? <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Read-only admin view: nothing can be paid here.</p> : <PlanPicker plans={plans} bot={botNumber()} />}
    </main>
  );
}
