import Link from 'next/link';
import { loadRevenue } from '@/lib/adminData';
import { ngn } from '@/lib/format';
import { followUpLink, lapsedMessage, unpaidLinkMessage } from '@/lib/followUp';

export const metadata = { title: 'Revenue' };

const PLAN: Record<string, string> = { lite: 'Lite', starter_5k: 'Starter', growth_15k: 'Growth', trial: 'Trial', free_limited: 'Free', boost: 'Boost' };
const plan = (t: string | null) => (t ? PLAN[t] ?? t : 'a plan');
const ago = (h: number) => (h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`);
const dayLabel = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Lagos' });
const rate = (r: number | null) => (r === null ? 'not enough yet' : `${r}% paid`);

const Card = ({ label, value, sub }: { label: string; value: string; sub?: string }) => (
  <div className="rounded-2xl bg-white p-4 shadow-sm"><p className="text-xs uppercase tracking-wide text-slate-400">{label}</p><p className="mt-1 text-2xl font-bold">{value}</p>{sub && <p className="mt-0.5 text-xs text-slate-500">{sub}</p>}</div>
);
function Box({ title, note, empty, rows }: { title: string; note?: string; empty: string; rows: { id: string; name: string; note: string; message?: string }[] }) {
  return (
    <section className="rounded-2xl bg-white p-4 shadow-sm">
      <h3 className="font-semibold">{title}</h3>
      {note && <p className="mt-1 text-xs text-slate-500">{note}</p>}
      {rows.length === 0 ? <p className="mt-2 text-sm text-slate-400">{empty}</p> : (
        <ul className="mt-2 divide-y divide-slate-100 text-sm">{rows.map((r) => <li key={r.id} className="flex justify-between gap-3 py-2"><Link href={`/admin/shops/${r.id}`} className="font-medium text-royal">{r.name}</Link><span className="text-right text-slate-500">{r.note}{r.message && <> <a href={r.message} target="_blank" rel="noopener" className="ml-1 whitespace-nowrap rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">💬 Message</a></>}</span></li>)}</ul>
      )}
    </section>
  );
}

export default async function Revenue() {
  const r = await loadRevenue();
  const w = r.ways;
  return (
    <div className="space-y-5">
      {!r.trackingOn && (
        <p className="rounded-2xl bg-amber-50 p-3 text-sm text-amber-900" role="note">Payment links are not being recorded yet, so the sections about who opened a link and who paid it stay empty. Run migration 053 in Supabase to switch this on.</p>
      )}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Card label="Monthly income (MRR)" value={ngn(r.mrr)} sub={`${r.paying} paying · ${Object.entries(r.byPlan).map(([t, n]) => `${PLAN[t] ?? t} ${n}`).join(' · ') || 'no plans yet'}`} />
        <Card label="Plan payments, 30 days" value={ngn(r.income30.ngn)} sub={`${r.income30.payments} payment${r.income30.payments === 1 ? '' : 's'} from ${r.income30.shops} shop${r.income30.shops === 1 ? '' : 's'}`} />
        <Card label="Lost each month" value={ngn(r.lapsed.monthlyLost)} sub={`${r.lapsed.rows.length} shop${r.lapsed.rows.length === 1 ? '' : 's'} paid before and stopped`} />
        <Card label="Ready to pay" value={String(r.ready.length)} sub="in the daily habit, not paying" />
      </div>

      <section className="rounded-2xl bg-white p-4 shadow-sm">
        <h3 className="font-semibold">Where new shops get to <span className="text-sm font-normal text-slate-400">(signed up in the last 30 days)</span></h3>
        <ul className="mt-3 space-y-2 text-sm">
          {r.steps.map((s) => (
            <li key={s.label}>
              <div className="flex justify-between"><span>{s.label}</span><span className="font-semibold">{s.n} <span className="font-normal text-slate-400">({s.pctOfSignups}% of signups)</span></span></div>
              <div className="mt-1 h-2 rounded-full bg-slate-100"><div className="h-2 rounded-full bg-accent" style={{ width: `${s.pctOfSignups}%` }} /></div>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-slate-500">Each line is a share of the same signups. A shop can pay without being in the habit.</p>
      </section>

      <section className="rounded-2xl bg-white p-4 shadow-sm">
        <h3 className="font-semibold">What led them to pay? <span className="text-sm font-normal text-slate-400">(last 90 days)</span></h3>
        {!r.reasonsOn ? (
          <p className="mt-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900" role="note">The limits and offers shops see are not being recorded yet, so this stays empty. Run migration 037 in Supabase (SQL editor), then it fills in as shops use the app.</p>
        ) : r.reasons.rows.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">Nothing yet. This fills in as shops reach limits and see offers.</p>
        ) : (
          <>
            <p className="mt-1 text-sm text-slate-600">{r.reasons.firstPayers === 0 ? 'No first payments in this period yet.' : `${r.reasons.explained} of ${r.reasons.firstPayers} first payment${r.reasons.firstPayers === 1 ? '' : 's'} came within 3 days of a limit or offer being shown.`}</p>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs uppercase tracking-wide text-slate-400"><th className="pb-1 pr-2 font-medium">What the shop saw last</th><th className="pb-1 pr-2 text-right font-medium">Shops that saw it</th><th className="pb-1 pr-2 text-right font-medium">Opened a payment link after</th><th className="pb-1 text-right font-medium">First payment after</th></tr></thead>
                <tbody>
                  {r.reasons.rows.map((x) => (
                    <tr key={x.key} className="border-t border-slate-100">
                      <td className="py-1.5 pr-2">{x.label}{x.wall && <span className="ml-1 rounded-full bg-slate-100 px-1.5 text-[10px] text-slate-500">limit</span>}</td>
                      <td className="py-1.5 pr-2 text-right">{x.shops || '–'}</td><td className="py-1.5 pr-2 text-right">{x.opened || '–'}</td><td className="py-1.5 text-right font-semibold">{x.paid || '–'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-slate-500">"Saw last" means the last limit or offer in the 3 days before the payment link, not proof it caused the payment. A handful of payers is a handful of cases, not a pattern: wait for 20 or more before changing anything.</p>
          </>
        )}
      </section>

      <section className="rounded-2xl bg-white p-4 shadow-sm">
        <h3 className="font-semibold">When a shop opens a payment link, does it pay? <span className="text-sm font-normal text-slate-400">(last 30 days)</span></h3>
        <div className="mt-3 grid grid-cols-2 gap-3 text-sm md:grid-cols-5">
          {([['All links', w.all], ['💳 Card', w.card], ['🏦 Transfer / bank', w.transfer], ['From WhatsApp', w.whatsapp], ['From the website', w.web]] as const).map(([l, x]) => (
            <div key={l} className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">{l}</p><p className="text-lg font-bold">{x.opened}</p><p className="text-xs text-slate-500">opened · {x.paid} paid · {rate(x.ratePct)}</p></div>
          ))}
        </div>
        <p className="mt-2 text-xs text-slate-500">Links opened in the last hour are not counted against the rate yet.</p>
      </section>

      <div className="grid gap-4 md:grid-cols-2">
        <Box title="🟢 Ready to pay" note="Using it most days and not paying. Message them yourself or wait for the invitation."
          empty="Nobody yet. They appear when a shop on the free plan or the trial is in the daily habit."
          rows={r.ready.map((s) => ({ id: s.id, name: s.name, note: `${PLAN[s.tier] ?? s.tier}${s.trialDaysLeft !== null ? ` · trial ${s.trialDaysLeft}d left` : ''} · ${s.activeDays7}/7 days · ${ngn(s.revenue30)} sales${s.lastLinkHoursAgo !== null ? ` · link ${ago(s.lastLinkHoursAgo)}` : ''}` }))} />
        <Box title="🟠 Opened a payment link and did not pay" note="Last 14 days. Tap Message to open WhatsApp with a short note ready to send. Send a few at a time, not all at once: WhatsApp restricts accounts that message many people quickly."
          empty={r.trackingOn ? 'None. Everyone who opened a link paid, or it is too soon to tell.' : 'Switches on once migration 053 is run.'}
          rows={r.dropped.map((d) => ({ id: d.id, name: d.name, message: followUpLink(d.phone, unpaidLinkMessage({ shop: d.name, tier: d.tier })), note: `${plan(d.tier)} ${d.cycle} · ${ngn(d.amount)} · ${d.method === 'card' ? 'card' : 'transfer'} · from ${d.source} · ${ago(d.hoursAgo)}` }))} />
        <Box title="🔴 Paid before, not paying now" note="What we lost. The amount is what each was worth a month. Tap Message to open WhatsApp with a short note ready to send, a few at a time."
          empty="Nobody has lapsed."
          rows={r.lapsed.rows.map((l) => ({ id: l.id, name: l.name, message: followUpLink(l.phone, lapsedMessage({ shop: l.name, tier: l.lastTier, endedAt: l.endedAt })), note: `${plan(l.lastTier)} · ${ngn(l.monthly)}/month · ended ${l.daysAgo}d ago${l.activeDays7 > 0 ? ` · still active ${l.activeDays7}/7 days` : ''}` }))} />
      </div>

      <section className="rounded-2xl bg-white p-4 shadow-sm">
        <h3 className="font-semibold">👯 Same business name on different numbers</h3>
        <p className="mt-1 text-xs text-slate-500">Often one person starting a new free trial on a new number. Only a hint: two real shops can share a name, so look at the dates and plans before you decide anything.</p>
        {r.repeats.length === 0 ? <p className="mt-2 text-sm text-slate-400">None. Every business name is on one number.</p> : (
          <ul className="mt-2 space-y-3 text-sm">
            {r.repeats.map((g) => (
              <li key={g.key} className="rounded-xl bg-slate-50 p-3">
                <p className="text-xs font-semibold text-slate-500">{g.shops.length} sign-ups{g.paid ? ' · one is paying' : ' · none paying'}</p>
                <ul className="mt-1 divide-y divide-slate-100">
                  {g.shops.map((s) => <li key={s.id} className="flex justify-between gap-3 py-1.5"><Link href={`/admin/shops/${s.id}`} className="font-medium text-royal">{s.name}</Link><span className="text-right text-slate-500">…{s.phone.slice(-4)} · {PLAN[s.tier] ?? s.tier}{s.paying ? ' ✅' : ''} · joined {dayLabel(s.createdAt)}</span></li>)}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
