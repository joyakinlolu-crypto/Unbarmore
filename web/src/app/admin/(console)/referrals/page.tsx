import Link from 'next/link';
import { loadReferrals } from '@/lib/adminData';
import { WITHDRAW_MIN } from '@/lib/referralMetrics';
import { ngn } from '@/lib/format';

export const metadata = { title: 'Referrals' };

const PLAN: Record<string, string> = { lite: 'Lite', starter_5k: 'Starter', growth_15k: 'Growth', trial: 'Trial', free_limited: 'Free', boost: 'Boost' };
const pct = (p: number | null) => (p === null ? 'none yet' : `${p}%`);

const Card = ({ label, value, sub }: { label: string; value: string; sub?: string }) => (
  <div className="rounded-2xl bg-white p-4 shadow-sm"><p className="text-xs uppercase tracking-wide text-slate-400">{label}</p><p className="mt-1 text-2xl font-bold">{value}</p>{sub && <p className="mt-0.5 text-xs text-slate-500">{sub}</p>}</div>
);
function Box({ title, note, empty, rows }: { title: string; note?: string; empty: string; rows: { id: string; name: string; note: string }[] }) {
  return (
    <section className="rounded-2xl bg-white p-4 shadow-sm">
      <h3 className="font-semibold">{title}</h3>
      {note && <p className="mt-1 text-xs text-slate-500">{note}</p>}
      {rows.length === 0 ? <p className="mt-2 text-sm text-slate-400">{empty}</p> : (
        <ul className="mt-2 divide-y divide-slate-100 text-sm">{rows.map((r) => <li key={r.id} className="flex justify-between gap-3 py-2"><Link href={`/admin/shops/${r.id}`} className="font-medium text-royal">{r.name}</Link><span className="text-right text-slate-500">{r.note}</span></li>)}</ul>
      )}
    </section>
  );
}

export default async function Referrals() {
  const r = await loadReferrals();
  const { referred, organic } = r.results;
  const ready = r.referrers.filter((x) => x.readyToCashOut);
  const waitingPayout = r.referrers.filter((x) => x.payoutPending > 0);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Card label="Shops brought by referral" value={String(referred.shops)} sub={r.results.sharePct === null ? undefined : `${r.results.sharePct}% of all shops`} />
        <Card label="Of those, paid for a plan" value={String(referred.paid)} sub={`${pct(referred.pct)} of referred shops`} />
        <Card label="Owed to referrers" value={ngn(r.owed.owed)} sub={`${ngn(r.owed.available)} ready · ${ngn(r.owed.pending)} still waiting`} />
        <Card label="Paid out so far" value={ngn(r.owed.paidOut)} sub={r.owed.payoutPending > 0 ? `${ngn(r.owed.payoutPending)} being paid now` : undefined} />
      </div>

      <section className="rounded-2xl bg-white p-4 shadow-sm">
        <h3 className="font-semibold">Do referred shops pay more often?</h3>
        <div className="mt-3 grid grid-cols-2 gap-3 text-sm">
          <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Came through a referral</p><p className="text-lg font-bold">{pct(referred.pct)}</p><p className="text-xs text-slate-500">{referred.paid} of {referred.shops} paid</p></div>
          <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Found us on their own</p><p className="text-lg font-bold">{pct(organic.pct)}</p><p className="text-xs text-slate-500">{organic.paid} of {organic.shops} paid</p></div>
        </div>
        <p className="mt-2 text-xs text-slate-500">Each is a share of its own group, over every shop on record. Small numbers move a lot, so read it as a direction, not a verdict.</p>
      </section>

      <div className="grid gap-4 md:grid-cols-2">
        <Box title="🏆 Who brings the most shops" note="Shops brought, how many of them paid, and what the referrer has earned."
          empty="Nobody has brought a shop yet."
          rows={r.referrers.filter((x) => x.brought > 0 || x.earned > 0).map((x) => ({ id: x.id, name: x.name, note: `${x.brought} brought · ${x.paying} paid · earned ${ngn(x.earned)}${x.withdrawn > 0 ? ` · withdrawn ${ngn(x.withdrawn)}` : ''}` }))} />
        <Box title="💸 Ready to be paid" note={`Referrers with ${ngn(WITHDRAW_MIN)} or more available who have not asked yet. They cash out by sending WITHDRAW.`}
          empty="Nobody is waiting to cash out."
          rows={ready.map((x) => ({ id: x.id, name: x.name, note: `${ngn(x.available)} available${x.pending > 0 ? ` · ${ngn(x.pending)} still waiting` : ''}` }))} />
        {waitingPayout.length > 0 && (
          <Box title="⏳ Payout asked for" note="They have asked to be paid. Pay them on the Payouts page."
            empty="" rows={waitingPayout.map((x) => ({ id: x.id, name: x.name, note: `${ngn(x.payoutPending)} requested` }))} />
        )}
        <Box title="🌱 Referred, not paying yet" note="Shops that arrived through a referral and have not paid. Helping these over the line pays the referrer too."
          empty="Everyone who was referred has paid, or nobody was referred yet."
          rows={r.waiting.map((w) => ({ id: w.id, name: w.name, note: `by ${w.referrer} · ${PLAN[w.tier] ?? w.tier}${w.trialDaysLeft !== null ? ` · trial ${w.trialDaysLeft}d left` : ''} · ${w.status === 'habit' ? 'daily habit' : `${w.activeDays7}/7 days`} · ${w.ageDays}d old` }))} />
      </div>
    </div>
  );
}
