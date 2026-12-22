'use client';
import { useState } from 'react';

export interface PlanView {
  tier: 'lite' | 'starter_5k' | 'growth_15k'; name: string; recommended?: boolean; monthly: number; annual: number;
  bullets: string[]; note?: string; canMonthly: boolean; canAnnual: boolean;
  /** What this plan is for the shop right now: a new choice, the current plan (renew), or lower than the current plan. */
  state: 'choose' | 'current' | 'lower';
}
const naira = (n: number) => '₦' + n.toLocaleString('en-NG');

export default function PlanPicker({ plans, bot }: { plans: PlanView[]; bot: string }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A plan that renews itself can only be paid by card. Bank transfer, OPay, Moniepoint and USSD are a one-off payment each period.
  const [method, setMethod] = useState<'card' | 'transfer'>('card');

  async function pay(tier: PlanView['tier'], interval: 'monthly' | 'annual') {
    const key = `${tier}:${interval}`;
    setBusy(key); setError(null);
    try {
      const r = await fetch('/api/billing/checkout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tier, interval, method }) });
      const j = (await r.json().catch(() => ({}))) as { url?: string; message?: string };
      if (r.ok && j.url) { window.location.href = j.url; return; }
      setError(j.message ?? 'We could not start the payment. Please try again.');
    } catch { setError('No connection. Please check your data and try again.'); }
    setBusy(null);
  }

  return (
    <div className="space-y-4">
      <fieldset className="rounded-2xl border border-slate-200 p-3">
        <legend className="px-1 text-xs font-semibold text-slate-500">How will you pay?</legend>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" aria-pressed={method === 'card'} onClick={() => setMethod('card')} className={`rounded-xl px-2 py-2.5 text-sm font-bold ${method === 'card' ? 'bg-accent text-white' : 'border border-slate-200 text-slate-600'}`}>💳 Card</button>
          <button type="button" aria-pressed={method === 'transfer'} onClick={() => setMethod('transfer')} className={`rounded-xl px-2 py-2.5 text-sm font-bold ${method === 'transfer' ? 'bg-accent text-white' : 'border border-slate-200 text-slate-600'}`}>🏦 Transfer / bank</button>
        </div>
        <p className="mt-2 text-xs text-slate-500">{method === 'card' ? 'Renews itself every period. Only cards are shown.' : 'OPay, Moniepoint, any bank, or USSD. You pay again each period, and we remind you before it ends.'}</p>
      </fieldset>
      {plans.map((p) => (
        <section key={p.tier} className={`rounded-3xl p-5 ${p.recommended ? 'border-2 border-accent' : 'border border-slate-200'}`} aria-label={`${p.name} plan`}>
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-extrabold">{p.name}</h2>
            {p.recommended && <span className="rounded-full bg-accent px-2.5 py-0.5 text-xs font-semibold text-white">Recommended</span>}
            {p.state === 'current' && <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-profit">Your plan</span>}
          </div>
          <p className="mt-1 text-3xl font-extrabold">{naira(p.monthly)}<span className="text-base font-medium text-slate-500">/month</span></p>
          <p className="text-sm text-slate-500">or {naira(p.annual)}/year (2 months free)</p>
          <ul className="mt-3 space-y-1 text-sm">{p.bullets.map((b) => <li key={b}>✅ {b}</li>)}</ul>
          {p.note && <p className="mt-2 text-xs text-slate-500">{p.note}</p>}
          {p.state === 'lower' ? (
            <p className="mt-4 rounded-xl bg-mist p-3 text-center text-sm text-slate-600">You are already on a higher plan.</p>
          ) : (
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button disabled={!p.canMonthly || busy !== null} onClick={() => pay(p.tier, 'monthly')}
                className={`rounded-xl py-3 text-sm font-bold disabled:opacity-40 ${p.recommended ? 'bg-accent text-white' : 'border border-accent text-accent'}`}>
                {busy === `${p.tier}:monthly` ? 'Opening…' : `${p.state === 'current' ? 'Renew' : 'Pay'} monthly`}
              </button>
              <button disabled={!p.canAnnual || busy !== null} onClick={() => pay(p.tier, 'annual')}
                className={`rounded-xl py-3 text-sm font-bold disabled:opacity-40 ${p.recommended ? 'bg-accent text-white' : 'border border-accent text-accent'}`}>
                {busy === `${p.tier}:annual` ? 'Opening…' : `${p.state === 'current' ? 'Renew' : 'Pay'} yearly`}
              </button>
            </div>
          )}
          {p.state !== 'lower' && (!p.canMonthly || !p.canAnnual) && (
            <p className="mt-2 text-center text-xs text-slate-500">Online payment for this plan opens very soon. <a className="font-semibold text-accent underline" href={`https://wa.me/${bot}?text=PLANS`} target="_blank" rel="noopener">Pay in WhatsApp now</a>.</p>
          )}
        </section>
      ))}
      {error && <p className="rounded-xl bg-rose-50 p-3 text-sm text-alert" role="alert">{error}</p>}
      <p className="text-center text-xs text-slate-400">You pay on Paystack&rsquo;s secure page. Your plan switches on within a minute of payment.</p>
    </div>
  );
}
