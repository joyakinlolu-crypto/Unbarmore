'use client';
import { useState } from 'react';

/** "Stop renewing" for a shop paying by card. Two steps (never one tap), says exactly what happens, and shows the end date either way. */
export default function StopRenewing({ plan, end }: { plan: string; end: string }) {
  const [step, setStep] = useState<'idle' | 'ask' | 'busy' | 'done'>('idle');
  const [err, setErr] = useState('');
  async function stop() {
    setStep('busy'); setErr('');
    try {
      const r = await fetch('/api/billing/stop-renewing', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; message?: string };
      if (r.ok && j.ok) { setStep('done'); return; }
      setErr(j.message ?? 'I could not stop it just now. Nothing has changed. Please try again.'); setStep('ask');
    } catch { setErr('No connection. Nothing has changed. Please try again.'); setStep('ask'); }
  }
  if (step === 'done') return (
    <section className="rounded-2xl bg-emerald-50 p-4 text-sm text-profit" role="status">
      <b>Done. Your {plan} plan will not renew.</b> It stays active until {end}. After that you move to the free plan, your records are kept, and you will not be charged again.
    </section>
  );
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4" aria-label="Renewal">
      <p className="text-sm text-slate-700">Your {plan} plan renews itself by card on <b>{end}</b>.</p>
      {step === 'idle' && <button type="button" onClick={() => setStep('ask')} className="mt-2 text-sm font-semibold text-slate-500 underline">Stop renewing</button>}
      {step !== 'idle' && (
        <div className="mt-3 rounded-xl bg-slate-50 p-3 text-sm">
          <p className="font-semibold">Stop your {plan} plan from renewing?</p>
          <ul className="mt-1 space-y-0.5 text-slate-700">
            <li>✅ It stays active until {end}, because you already paid for it.</li>
            <li>✅ After that you move to the free plan. Your records are kept.</li>
            <li>✅ You will not be charged again. You can start again any time.</li>
          </ul>
          {err && <p className="mt-2 font-semibold text-alert" role="alert">{err}</p>}
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={stop} disabled={step === 'busy'} className="rounded-xl bg-slate-800 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">{step === 'busy' ? 'Stopping…' : 'Yes, stop renewing'}</button>
            <button type="button" onClick={() => { setStep('idle'); setErr(''); }} disabled={step === 'busy'} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700">Keep my plan</button>
          </div>
        </div>
      )}
    </section>
  );
}
