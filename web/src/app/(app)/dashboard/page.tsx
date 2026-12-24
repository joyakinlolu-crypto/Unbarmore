import Link from 'next/link';
import { BarChart3, Boxes, CalendarCheck, ChevronRight, CircleAlert, FileText, Gift, HandCoins, MessageCircle, Minus, Plus, Share2, Users } from 'lucide-react';
import Amount from '@/components/Amount';
import PrivacyEye from '@/components/PrivacyEye';
import PushPrompt from '@/components/PushPrompt';
import { requireSession } from '@/lib/auth';
import { friendlyDay, ngn, todayLabel, waLink, watDayStart } from '@/lib/format';
import { onboardingSteps } from '@/lib/progress';
import { profitFromRow, profitPhrase, profitStatus } from '@/lib/profit';
import { loadReferralCard } from '@/lib/referredShops';
import { referralLink, shareText } from '@/lib/shareText';
import { db } from '@/lib/supabase';
import { botNumber } from '@/lib/whatsapp';

export const metadata = { title: 'Home' };
export const dynamic = 'force-dynamic';

const OUT = new Set(['expense', 'restock']);
const KIND = { sale: 'Sale', expense: 'Expense', restock: 'Stock bought', debt_repayment: 'Customer paid' } as Record<string, string>;

/**
 * Home: how today is going (one card, amounts can be hidden), what is owed, the everyday actions in one tap, and the last few entries.
 * The month's numbers and charts live on "This month" and "Charts" (under More). Inviting other shops comes last.
 */
export default async function Home() {
  const { business: b, readOnly } = await requireSession();
  const now = new Date();
  const to = new Date(now.getTime() + 86_400_000).toISOString();
  const [today, debt, recent] = await Promise.all([
    db.rpc('ledger_summary', { p_business_id: b.id, p_from: watDayStart(now).toISOString(), p_to: to }),
    db.from('customers').select('outstanding_debt_ngn').eq('business_id', b.id).gt('outstanding_debt_ngn', 0).limit(2000),
    db.from('transactions').select('id, tx_type, description, total_amount_ngn, transaction_date').eq('business_id', b.id).eq('status', 'confirmed').order('created_at', { ascending: false }).limit(5),
  ]);
  const t = ((today.data as Record<string, string>[] | null)?.[0]) ?? {};
  const tv = profitFromRow(t);
  const count = Number(t.tx_count ?? 0);
  const sales = tv.revenue, received = Number(t.cash_in_ngn ?? 0), out = tv.running + tv.stockBought;
  const owedRows = (debt.data ?? []) as { outstanding_debt_ngn: string }[];
  const owed = owedRows.reduce((a, d) => a + Number(d.outstanding_debt_ngn), 0);
  // Today's profit by the same rules as everywhere else: never a guess when goods have no cost price.
  const profit: { label: string; value: string | null; tone: string; hint?: string } =
    profitStatus(tv) === 'unknown' ? { label: 'Profit today', value: null, tone: 'text-blue-100', hint: 'Add what your goods cost' }
    : tv.basis !== 'true' ? { label: 'Profit today', value: null, tone: 'text-blue-100', hint: 'Set up your cost prices' }
    : { label: tv.owed > 0 ? 'Profit so far today' : 'Profit today', value: profitPhrase(tv), tone: (tv.owed > 0 ? tv.profitInHand : tv.profit) >= 0 ? 'text-emerald-300' : 'text-rose-300' };
  const bot = botNumber();
  const young = Date.now() - new Date(b.created_at).getTime() < 30 * 86_400_000;
  const steps = young ? await onboardingSteps(b.id, Number(b.videos_used_this_month ?? 0), bot) : [];
  const stepsDone = steps.filter((x) => x.done).length;
  const refer = await loadReferralCard(b.id, Number(b.referral_wallet_ngn ?? 0)).catch(() => null);   // a problem here must never take Home down
  const rows = ((recent.data ?? []) as { id: string; tx_type: string; description: string; total_amount_ngn: string; transaction_date: string }[]).slice(0, 5);

  const actions: { href: string; label: string; Icon: typeof Plus; tone: string; external?: boolean; write?: boolean }[] = [
    { href: '/entry?type=sale', label: 'New sale', Icon: Plus, tone: 'bg-emerald-50 text-emerald-600', write: true },
    { href: '/entry?type=expense', label: 'Expense', Icon: Minus, tone: 'bg-rose-50 text-rose-600', write: true },
    { href: '/invoices', label: 'Invoices', Icon: FileText, tone: 'bg-blue-50 text-blue-600' },
    { href: waLink(bot, 'CLOSE'), label: 'Close the day', Icon: CalendarCheck, tone: 'bg-indigo-50 text-indigo-600', external: true },
    { href: '/ledger?tab=debtors', label: 'Who owes me', Icon: HandCoins, tone: 'bg-amber-50 text-amber-600' },
    { href: '/ledger?tab=customers', label: 'Customers', Icon: Users, tone: 'bg-purple-50 text-purple-600' },
    { href: '/stock', label: 'Stock', Icon: Boxes, tone: 'bg-cyan-50 text-cyan-600' },
    { href: '/advisor', label: 'Ask advisor', Icon: MessageCircle, tone: 'bg-teal-50 text-teal-600' },
  ];
  const tiles = actions.filter((x) => !(readOnly && x.write));

  return (
    <main className="space-y-4 p-3">
      {b.tabs_enabled === true && <Link href="/rooms" className="flex items-center justify-between rounded-2xl border border-royal bg-white p-4 font-bold text-royal"><span>🛏️ Room bills</span><span>Open →</span></Link>}

      <section className="rounded-3xl bg-gradient-to-br from-royal to-[#172554] p-5 text-white shadow-md" aria-label="Today">
        <div className="flex items-center justify-between">
          <p className="text-xs font-semibold uppercase tracking-wider text-blue-200">Today&apos;s sales <span className="font-normal normal-case tracking-normal text-blue-300">· {todayLabel(now)}</span></p>
          <PrivacyEye />
        </div>
        {count > 0 ? (
          <>
            <p className="text-4xl font-extrabold tracking-tight"><Amount text={ngn(sales)} /></p>
            {received !== sales && <p className="mt-0.5 text-xs text-blue-200"><Amount text={ngn(received)} /> received</p>}
            <div className="mt-4 grid grid-cols-2 gap-3 border-t border-white/15 pt-3">
              <div>
                <p className="text-[11px] text-blue-200">{profit.label}</p>
                <p className={`text-lg font-bold ${profit.tone}`}>{profit.value ? <Amount text={profit.value} /> : 'Not yet'}</p>
                {profit.hint && <p className="text-[11px] text-blue-200">{profit.hint}</p>}
              </div>
              <div>
                <p className="text-[11px] text-blue-200">Money out</p>
                <p className="text-lg font-bold text-rose-300"><Amount text={ngn(out)} /></p>
                {tv.stockBought > 0 && <p className="text-[11px] text-blue-200">includes <Amount text={ngn(tv.stockBought)} /> stock</p>}
              </div>
            </div>
          </>
        ) : (
          <p className="mt-2 text-sm text-blue-100">Nothing logged yet today. Sold something? A quick voice note is enough.</p>
        )}
        {owed > 0 && (
          <Link href="/ledger?tab=debtors" className="mt-4 flex items-center justify-between rounded-xl bg-white/10 px-3 py-2.5 text-sm font-medium hover:bg-white/20">
            <span className="flex items-center gap-2"><CircleAlert size={16} className="text-amber-300" aria-hidden /><span>Customers owing you: <b><Amount text={ngn(owed)} /></b> · See everyone who owes you</span></span>
            <ChevronRight size={16} className="text-blue-200" aria-hidden />
          </Link>
        )}
      </section>

      {steps.length > 0 && stepsDone < steps.length && (
        <section className="rounded-3xl border border-royal/20 bg-blue-50 p-4" aria-label="Getting started">
          <h2 className="font-semibold text-royal">Getting started: {stepsDone} of {steps.length} done</h2>
          <p className="mt-0.5 text-sm text-slate-600">Unbarmore works like this: you talk to it on WhatsApp, it keeps your records, writes your reminders and helps you advertise, and this app shows you the result. Do these in order:</p>
          <ol className="mt-3 space-y-2">
            {steps.map((x) => (
              <li key={x.id} className="flex items-start gap-2 text-sm">
                <span aria-hidden>{x.done ? '✅' : '⬜'}</span>
                <span className={x.done ? 'text-slate-400 line-through' : ''}>
                  <b>{x.title}.</b> {!x.done && x.text}
                  {!x.done && <> <a href={x.href === 'settings' ? '/settings' : x.href} target={x.href === 'settings' || x.href.startsWith('/') ? undefined : '_blank'} rel="noopener" className="font-semibold text-royal underline">Do it</a></>}
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}
      <section aria-label="Quick actions">
        <h2 className="mb-2 px-1 text-xs font-bold uppercase tracking-wider text-slate-500">Quick actions</h2>
        <ul className="grid grid-cols-4 gap-2">
          {tiles.map(({ href, label, Icon, tone, external }) => {
            const inner = (<><span className={`grid h-11 w-11 place-items-center rounded-xl ${tone}`}><Icon size={21} aria-hidden /></span><span className="text-center text-[11px] font-semibold leading-tight text-slate-700">{label}</span></>);
            const cls = 'flex h-full flex-col items-center gap-1.5 rounded-2xl border border-slate-100 bg-white p-2.5 shadow-sm active:scale-95';
            return <li key={label}>{external ? <a href={href} target="_blank" rel="noopener" className={cls}>{inner}</a> : <Link href={href} className={cls}>{inner}</Link>}</li>;
          })}
        </ul>
      </section>

      <section aria-label="Recent activity">
        <div className="mb-2 flex items-center justify-between px-1">
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500">Recent activity</h2>
          {rows.length > 0 && <Link href="/ledger" className="text-xs font-semibold text-royal">See all</Link>}
        </div>
        {rows.length ? (
          <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-100 bg-white shadow-sm">
            {rows.map((r) => {
              const isOut = OUT.has(r.tx_type);
              return (
                <li key={r.id} className="flex items-center justify-between gap-3 p-3">
                  <span className="min-w-0"><span className="block truncate text-sm font-semibold">{r.description}</span><span className="block text-[11px] text-slate-500">{KIND[r.tx_type] ?? r.tx_type} · {friendlyDay(r.transaction_date, now)}</span></span>
                  <span className={`shrink-0 text-sm font-bold ${isOut ? 'text-alert' : 'text-profit'}`}>{isOut ? '−' : '+'}<Amount text={ngn(Number(r.total_amount_ngn))} /></span>
                </li>
              );
            })}
          </ul>
        ) : <p className="rounded-2xl bg-mist p-4 text-center text-sm text-slate-500">Your entries will show here. Try one: “sold 2 lace 50k cash”.</p>}
      </section>

      <Link href="/month" className="flex items-center justify-between rounded-2xl border border-slate-100 bg-white p-3.5 text-sm font-semibold shadow-sm">
        <span className="flex items-center gap-3"><span className="grid h-9 w-9 place-items-center rounded-xl bg-blue-50 text-royal"><BarChart3 size={18} aria-hidden /></span>This month: sales, profit and costs</span>
        <ChevronRight size={16} className="text-slate-300" aria-hidden />
      </Link>

      <PushPrompt />
      {/* Inviting other shops comes after her own money and tasks. */}
      {/* The new, lighter look; the wording is the referral card's own, unchanged. */}
      {refer && (
        <section className="rounded-2xl border border-amber-200 bg-amber-50 p-3.5" aria-label="Refer and earn">
          <h2 className="flex items-center gap-2 text-sm font-bold text-amber-900"><Gift size={16} aria-hidden /> Earn cash: bring a shop owner</h2>
          {refer.brought > 0 ? (
            <p className="mt-1 text-xs text-amber-900">You have brought <b>{refer.brought} {refer.brought === 1 ? 'shop' : 'shops'}</b>: <b>{refer.paid}</b> paid. Earned so far: <b>{ngn(refer.earned)}</b>.</p>
          ) : (
            <p className="mt-1 text-xs text-amber-900">Post your link on your WhatsApp status. When a shop you bring subscribes, you earn up to 30% of its first payment, in cash.</p>
          )}
          <div className="mt-2.5 grid grid-cols-2 gap-2">
            <a href={`https://wa.me/?text=${encodeURIComponent(shareText('english', referralLink(bot, b.referral_code)))}`} target="_blank" rel="noopener" className="flex items-center justify-center gap-1.5 rounded-lg bg-amber-500 py-2 text-xs font-bold text-white"><Share2 size={14} aria-hidden /> Share on WhatsApp</a>
            <Link href="/referrals" className="flex items-center justify-center rounded-lg border border-amber-300 bg-white py-2 text-xs font-semibold text-amber-900">{refer.brought > 0 ? 'See who joined' : 'More ways to share'}</Link>
          </div>
        </section>
      )}
    </main>
  );
}
