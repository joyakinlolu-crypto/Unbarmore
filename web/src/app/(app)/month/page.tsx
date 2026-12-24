import Link from 'next/link';
import Chart, { type Point } from '@/components/Chart';
import PushPrompt from '@/components/PushPrompt';
import CostReminder from '@/components/CostReminder';
import { requireSession } from '@/lib/auth';
import { ngn, waLink, watDate, watDayStart, watMonthStart } from '@/lib/format';
import { db } from '@/lib/supabase';
import { MISSING_COSTS_SENTENCE, profitFromRow, profitCardTexts, profitLabel, profitPhrase, profitStatus } from '@/lib/profit';
import { botNumber } from '@/lib/whatsapp';

export const metadata = { title: 'This month' };
export const dynamic = 'force-dynamic';

export default async function Month({ searchParams }: { searchParams: Promise<{ range?: string }> }) {
  const { business: b } = await requireSession();
  const weekly = (await searchParams).range === '12w';
  const now = new Date();
  const to = new Date(now.getTime() + 86_400_000).toISOString();
  const monthFrom = watMonthStart(now).toISOString();
  const seriesFrom = new Date(now.getTime() - (weekly ? 84 : 30) * 86_400_000).toISOString();

  const [sum, cats, series, debt, today, allTime] = await Promise.all([
    db.rpc('ledger_summary', { p_business_id: b.id, p_from: monthFrom, p_to: to }),
    db.rpc('expenses_by_category', { p_business_id: b.id, p_from: monthFrom, p_to: to }),
    db.rpc('ledger_series', { p_business_id: b.id, p_from: seriesFrom, p_to: to, p_bucket: weekly ? 'week' : 'day' }),
    db.from('customers').select('name, phone_number, outstanding_debt_ngn, debt_since').eq('business_id', b.id).gt('outstanding_debt_ngn', 0).order('outstanding_debt_ngn', { ascending: false }).limit(2000),
    db.rpc('ledger_summary', { p_business_id: b.id, p_from: watDayStart(now).toISOString(), p_to: to }),
    db.rpc('ledger_summary', { p_business_id: b.id, p_from: '2000-01-01T00:00:00Z', p_to: to }),
  ]);
  const s = ((sum.data as Record<string, string>[] | null)?.[0]) ?? {};
  const pv = profitFromRow(s);
  const pc = profitCardTexts(pv);
  const revenue = pv.revenue;
  const owed = (debt.data ?? []).reduce((a, d) => a + Number(d.outstanding_debt_ngn), 0);
  const t = ((today.data as Record<string, string>[] | null)?.[0]) ?? {};
  const collectedEver = Number(((allTime.data as Record<string, string>[] | null)?.[0] ?? {}).debt_collected_ngn ?? 0);
  const protectedMargin = Number(b.total_value_recovered_ngn);
  // Two separate things, never added: debt payments the owner RECORDED, and an ESTIMATE of margin protected by price updates (not cash).
  const bot = botNumber();
  const catRows = ((cats.data ?? []) as { category: string; amount_ngn: string }[]).slice(0, 5);
  const catMax = Math.max(1, ...catRows.map((c) => Number(c.amount_ngn)));
  const points: Point[] = ((series.data ?? []) as { bucket: string; revenue_ngn: string; spend_ngn: string }[]).map((r) => ({
    label: new Date(r.bucket + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }),
    revenue: Number(r.revenue_ngn), spend: Number(r.spend_ngn),
  }));

  return (
    <main className="space-y-4 p-3">
      <h1 className="px-1 text-xl font-extrabold">This month</h1>




      {(collectedEver > 0 || protectedMargin > 0) && (
        <section className="flex items-center gap-3 rounded-2xl bg-gradient-to-br from-royal to-accent px-4 py-3 text-white" aria-label="Debt payments recorded">
          <span className="text-2xl" aria-hidden>💪</span>
          <div className="min-w-0">
            {collectedEver > 0
              ? <p className="text-lg font-extrabold leading-tight">{ngn(collectedEver)} <span className="text-sm font-medium text-blue-100">debt payments recorded</span></p>
              : <p className="text-sm font-semibold leading-tight">Estimated margin protected by your price updates</p>}
            {protectedMargin > 0 && <p className="text-xs text-blue-100">{collectedEver > 0 ? 'Separately, an estimate: ' : ''}{ngn(protectedMargin)}{collectedEver > 0 ? ' margin protected by price updates' : ''} (an estimate, not cash)</p>}
          </div>
        </section>
      )}

      <PushPrompt />

      <section className="grid grid-cols-2 gap-3" aria-label="This month">
        {pv.owed > 0 || pv.oldPaid > 0
          ? <Kpi label="Money received this month" value={ngn(pv.inHand)} sub={pv.owed > 0 ? `${ngn(pv.owed)} still owed from ${ngn(revenue)} sold` : `from ${ngn(revenue)} sold`} />
          : <Kpi label="Sales this month" value={ngn(revenue)} />}
        <Kpi label={profitStatus(pv) === 'unknown' ? 'Profit this month' : `${profitLabel(pv)} this month`} value={pc.value} sub={pc.sub} tone={profitStatus(pv) === 'unknown' ? undefined : (pv.owed > 0 ? pv.profitInHand : pv.profit) >= 0 ? 'profit' : 'alert'} />
        {pv.basis === 'true' ? (
          <>
            {profitStatus(pv) !== 'unknown' && <Kpi label="Cost of what you sold" value={ngn(pc.cost)} sub={pc.costSub} tone="alert" />}
            <Kpi label="Running costs" value={ngn(pv.running)} sub="rent, fuel, staff…" tone="alert" />
          </>
        ) : (
          <>
            <Kpi label="Expenses" value={ngn(pv.running)} tone="alert" />
            <Kpi label="Stock bought" value={ngn(pv.stockBought)} sub="money out, not a cost" />
          </>
        )}
      </section>
      {pv.basis === 'true' && pv.unpriced > 0 && <CostReminder value={pv.unpriced} />}
      <details className="group rounded-2xl border border-slate-100 px-4 py-3 shadow-sm">
        <summary className="cursor-pointer text-sm font-semibold text-royal">More numbers for this month</summary>
        <div className="mt-3 grid grid-cols-2 gap-3">
        <Kpi label="Customers owing you" value={ngn(owed)} sub={owed > 0 ? `${debt.data?.length} customer${debt.data?.length === 1 ? '' : 's'}` : 'All paid 🎉'} href="/ledger?tab=debtors" />
        {pv.basis === 'true' && <Kpi label="Stock bought" value={ngn(pv.stockBought)} sub="money out now · a cost once sold" />}
        <Kpi label="Money out this month" value={ngn(pv.running + pv.stockBought)} sub="running costs + stock bought" tone="alert" />
        {pv.basis === 'true' && <Kpi label="Money in minus money out (as recorded)" value={ngn(Number(s.cash_in_ngn ?? 0) - pv.running - pv.stockBought)} sub="This is not your bank or cash balance." tone={Number(s.cash_in_ngn ?? 0) - pv.running - pv.stockBought >= 0 ? 'profit' : 'alert'} />}
        </div>
      </details>
      {pv.incomplete && (
        <p className="rounded-2xl bg-amber-50 p-3 text-sm text-amber-900" role="note">
          ⚠️ {profitStatus(pv) === 'unknown' ? `${MISSING_COSTS_SENTENCE} ${ngn(pv.unpriced)} of the ${ngn(pv.revenue)} sold has no cost price.` : `${ngn(pv.unpriced)} of your sales have no cost price yet, so your real profit is lower than shown.`}{' '}
          <a href={waLink(bot, 'lace costs me 15k')} target="_blank" rel="noopener" className="font-semibold underline">Tell me what each item costs</a> (like “lace costs me 15k”).
        </p>
      )}
      {pv.basis === 'cash' && <p className="text-center text-xs text-slate-400">Until cost prices are set up, profit is not shown. Money in minus money out (as recorded) is arithmetic on what you recorded. This is not your bank or cash balance.</p>}

      <section className="rounded-3xl border border-slate-100 p-4 shadow-sm">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-semibold">Sales vs money spent</h2>
          <div className="flex rounded-full bg-mist p-0.5 text-xs font-medium">
            <Link href="/month" className={`rounded-full px-3 py-1 ${!weekly ? 'bg-white shadow-sm' : 'text-slate-500'}`}>30 days</Link>
            <Link href="/month?range=12w" className={`rounded-full px-3 py-1 ${weekly ? 'bg-white shadow-sm' : 'text-slate-500'}`}>12 weeks</Link>
          </div>
        </div>
        <Chart data={points} />
      </section>

      {catRows.length > 0 && (
        <section className="rounded-3xl border border-slate-100 p-4 shadow-sm">
          <h2 className="mb-3 font-semibold">Where your expenses go</h2>
          <ul className="space-y-2.5">
            {catRows.map((c) => (
              <li key={c.category}>
                <div className="flex justify-between text-sm"><span>{c.category}</span><b>{ngn(Number(c.amount_ngn))}</b></div>
                <div className="mt-1 h-2 rounded-full bg-mist"><div className="h-2 rounded-full bg-alert" style={{ width: `${Math.max(4, (Number(c.amount_ngn) / catMax) * 100)}%` }} /></div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {revenue === 0 && pv.running + pv.stockBought === 0 && (
        <p className="rounded-2xl bg-mist p-4 text-center text-sm text-slate-500">Nothing logged this month yet. Send a voice note on WhatsApp — e.g. “sold 2 lace 50k cash”.</p>
      )}
      <p className="text-center text-xs text-slate-400">Month to date · updated {watDate(now.toISOString())}</p>
    </main>
  );
}

function Kpi({ label, value, sub, tone, href }: { label: string; value: string; sub?: string; tone?: 'profit' | 'alert'; href?: string }) {
  const body = (
    <div className="h-full rounded-2xl border border-slate-100 p-4 shadow-sm">
      <p className="text-xs text-slate-500">{label}</p>
      <p className={`mt-1 text-xl font-bold ${tone === 'profit' ? 'text-profit' : tone === 'alert' ? 'text-alert' : 'text-ink'}`}>{value}</p>
      {sub && <p className="mt-0.5 text-xs text-slate-500">{sub}</p>}
    </div>
  );
  return href ? <Link href={href}>{body}</Link> : body;
}
