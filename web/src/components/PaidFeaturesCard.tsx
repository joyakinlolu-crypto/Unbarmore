import { Lock } from 'lucide-react';
import { waLink } from '@/lib/format';
import { LITE_FEATURES, LITE_NOT_INCLUDED, liteOnSale, PAID_FEATURES, SHARED_WITH_LITE, SITE_PRICES } from '@/lib/pricing';

const naira = (n: number) => '₦' + n.toLocaleString('en-NG');

/** For shops without a paid plan: everything a plan adds, each with a lock and the plan that has it. Honest: the free plan's own limits are named, nothing is exaggerated. */
export default function PaidFeaturesCard({ bot, onTrial }: { bot: string | null; onTrial: boolean }) {
  const lite = liteOnSale();
  // With Lite on sale, Starter is "everything in Lite, plus": the lines Lite already has are not listed twice.
  const group = (plan: 'Lite' | 'Starter' | 'Growth') => plan === 'Lite' ? [...LITE_FEATURES] : PAID_FEATURES.filter((f) => f.plan === plan && !(lite && plan === 'Starter' && SHARED_WITH_LITE.includes(f.title)));
  const plans = lite ? (['Lite', 'Starter', 'Growth'] as const) : (['Starter', 'Growth'] as const);
  const heading = (plan: 'Lite' | 'Starter' | 'Growth') => plan === 'Lite' ? `Lite · ${naira(SITE_PRICES.lite.monthly)} a month`
    : plan === 'Starter' ? (lite ? `Starter (recommended, everything in Lite, plus) · ${naira(SITE_PRICES.starter.monthly)} a month` : `Starter · ${naira(SITE_PRICES.starter.monthly)} a month`)
    : `Growth (everything in Starter, plus) · ${naira(SITE_PRICES.growth.monthly)} a month`;
  return (
    <section className="rounded-3xl border border-slate-100 p-5 shadow-sm" aria-labelledby="unlock-h">
      <h2 id="unlock-h" className="mb-1 flex items-center gap-2 font-semibold"><Lock size={16} aria-hidden /> What a paid plan unlocks</h2>
      <p className="mb-3 text-sm text-slate-500">{onTrial ? 'Some of these are in your free trial. Keep them all after it ends with a plan.' : 'These are not on the free plan. Tap to see the plans in WhatsApp.'}</p>
      {plans.map((plan) => (
        <div key={plan} className="mb-3">
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">{heading(plan)}</p>
          <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-100">
            {group(plan).map((f) => (
              <li key={f.title} className="flex items-start gap-3 p-3">
                <span className="text-lg" aria-hidden>{f.icon}</span>
                <div className="min-w-0 flex-1"><p className="text-sm font-medium">{f.title}</p><p className="text-xs text-slate-500">{f.detail}</p></div>
                <Lock size={13} className="mt-1 shrink-0 text-slate-400" aria-label="Paid plan" />
              </li>
            ))}
          </ul>
          {plan === 'Lite' && <p className="mt-1.5 text-xs text-slate-500">{LITE_NOT_INCLUDED}</p>}
        </div>
      ))}
      <a href={waLink(bot, 'PLANS')} target="_blank" rel="noopener" className="flex items-center justify-center rounded-xl bg-accent py-3 font-semibold text-white">See the plans on WhatsApp</a>
      <p className="mt-2 text-center text-xs text-slate-400">Yearly saves 2 months. Checkout opens in WhatsApp.</p>
    </section>
  );
}
