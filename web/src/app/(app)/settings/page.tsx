import { isPaidTier } from '@/lib/tiers';
import PaidFeaturesCard from '@/components/PaidFeaturesCard';
import PaidLock from '@/components/PaidLock';
import { Gift, Share2 } from 'lucide-react';
import DevicesCard from '@/components/DevicesCard';
import InstallCard from '@/components/InstallCard';
import LogoutButton from '@/components/LogoutButton';
import PushPrompt from '@/components/PushPrompt';
import { requireSession } from '@/lib/auth';
import { ngn, waLink } from '@/lib/format';
import { db } from '@/lib/supabase';
import { HOLD_DAYS, REFERRAL, rewardFor, toRewardSummary, walletState } from '@/lib/referral';
import { botNumber } from '@/lib/whatsapp';
import { shareText } from '@/lib/shareText';
import Link from 'next/link';
import ProfileForm from './ProfileForm';
import PayDetailsForm from './PayDetailsForm';

export const metadata = { title: 'Settings' };
export const dynamic = 'force-dynamic';

const PLAN_NAME = { trial: 'Free trial', free_limited: 'Free plan', lite: 'Lite', starter_5k: 'Starter', growth_15k: 'Growth' } as const;

export default async function Settings() {
  const { business: b } = await requireSession();
  const bot = botNumber();
  // A payout the admin hasn't paid yet (select * so this also works on a database that hasn't had migration 003).
  const { data: pend } = await db.from('payout_requests').select('*').eq('business_id', b.id).eq('status', 'requested').limit(1).maybeSingle();
  // Release anything whose hold has ended, then read pending / available / withdrawn / cancelled. Both calls are no-ops before migration 033.
  await db.rpc('release_due_referral_rewards', { p_business_id: b.id });
  const rs = toRewardSummary(((await db.rpc('referral_summary', { p_business_id: b.id })).data ?? null) as Record<string, unknown> | null);
  const wallet = rs ? rs.available : Number(b.referral_wallet_ngn);
  const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Lagos' });
  const ws = walletState(wallet, !!pend);
  const paid = isPaidTier(b.subscription_tier);
  const share = waLink(bot, `Hi Unbarmore ${b.referral_code}`);
  const shareMsg = shareText('english', share);
  const expires = new Date(paid ? b.subscription_expires_at : b.trial_ends_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const upgrade = (t: string) => waLink(bot, t);
  const card = 'rounded-3xl border border-slate-100 p-5 shadow-sm';

  return (
    <main className="space-y-4 p-3">
      <section className={card}><h2 className="mb-4 font-semibold">Business profile</h2>
        <ProfileForm name={b.name} rc={b.rc_number ?? ''} theme={b.studio_theme} themesLocked={b.subscription_tier === 'free_limited' || b.subscription_tier === 'lite'} bot={bot} />
        <p className="mt-3 text-xs text-slate-500">{b.logo_url && b.logo_url !== 'none' ? '✅ Your logo is on your receipts and statements.' : 'Receipts show your business name as your logo.'} To add or change your logo, type <b>LOGO</b> on WhatsApp and send the picture.</p>
      </section>

      <section className={card}><h2 className="mb-3 font-semibold">Where customers pay you</h2><PayDetailsForm current={b.pay_details ?? ''} /></section>

      <section className={card}><h2 className="mb-2 font-semibold">Put Unbarmore on your phone</h2><InstallCard /></section>

      <section className={card}><h2 className="mb-2 font-semibold">Where you are logged in</h2><DevicesCard /></section>

      <section className={card}><h2 className="mb-2 font-semibold">Evening money alert</h2><PushPrompt compact /></section>

      <section id="referral" className="rounded-3xl bg-gradient-to-br from-royal to-accent p-5 text-white">
        <h2 className="flex items-center gap-2 font-semibold"><Gift size={18} /> Get paid for every shop you bring</h2>
        <p className="mt-1 text-sm text-blue-100">When a shop you bring subscribes, you earn cash on their first payment: 30% if they pay monthly (Starter {ngn(rewardFor(10000, 'monthly'))}, Growth {ngn(rewardFor(25000, 'monthly'))}) or 20% if they pay yearly (Starter {ngn(rewardFor(100000, 'annual'))}, Growth {ngn(rewardFor(250000, 'annual'))}). They just say they were referred by {b.name}.</p>
        <div className="mt-3 flex items-end justify-between">
          <div><p className="text-xs text-blue-200">Your code</p><p className="text-2xl font-extrabold tracking-wider">{b.referral_code}</p></div>
          <div className="text-right"><p className="text-xs text-blue-200">Available to withdraw</p><p className="text-2xl font-extrabold">{ngn(wallet)}</p></div>
        </div>
        {rs && (rs.pending > 0 || rs.withdrawn > 0 || rs.reversed > 0 || rs.review > 0 || rs.payoutPending > 0) && (
          <ul className="mt-3 space-y-1 rounded-xl bg-white/10 p-3 text-sm">
            {rs.pending > 0 && <li>⏳ Pending: <b>{ngn(rs.pending)}</b> (not withdrawable yet){rs.held.map((h, i) => <span key={i} className="block pl-5 text-xs text-blue-100">{ngn(h.amount)} available on {day(h.availableAt)}</span>)}{rs.disputed > 0 && <span className="block pl-5 text-xs text-amber-200">{ngn(rs.disputed)} is on hold while a refund or dispute is settled</span>}</li>}
            {rs.payoutPending > 0 && <li>💸 Withdrawal being paid: {ngn(rs.payoutPending)}</li>}
            {rs.withdrawn > 0 && <li>🏦 Withdrawn so far: {ngn(rs.withdrawn)}</li>}
            {rs.reversed > 0 && <li>↩️ Cancelled (payment refunded or reversed): {ngn(rs.reversed)}</li>}
            {rs.review > 0 && <li>🔎 Under review by our team: {ngn(rs.review)}</li>}
          </ul>
        )}
        <p className="mt-2 text-xs text-blue-100">A new reward stays pending for {HOLD_DAYS.monthly} days ({HOLD_DAYS.annual} days if they pay yearly) in case the payment is refunded, then becomes available.</p>
        <a href={`https://wa.me/?text=${encodeURIComponent(shareMsg)}`} target="_blank" rel="noopener" className="mt-4 flex items-center justify-center gap-2 rounded-xl bg-white py-3 font-semibold text-royal"><Share2 size={16} /> Share on WhatsApp</a>
        <Link href="/referrals" className="mt-2 block text-center text-sm font-semibold text-white underline">Pidgin, Yoruba, copy, and who joined →</Link>
        {ws.kind === 'unlocked' && (
          <a href={upgrade('WITHDRAW')} className="mt-3 flex items-center justify-center gap-2 rounded-xl bg-emerald-400 py-3 font-semibold text-emerald-950">💸 Request Cash Payout</a>
        )}
        {ws.kind === 'pending' && (
          <p className="mt-3 rounded-xl bg-white/15 p-3 text-sm">⏳ Payout pending — {ngn(Number(pend?.amount_ngn ?? 0))} to {String(pend?.bank_name ?? 'your bank')} ····{String(pend?.account_number ?? '').slice(-4)}{pend?.ref ? ` · Ref ${String(pend.ref)}` : ''}. We’ll message you on WhatsApp when it’s paid.</p>
        )}
        {ws.kind === 'locked' && (
          <div className="mt-3">
            <div className="h-2 overflow-hidden rounded-full bg-white/20" role="progressbar" aria-valuenow={ws.progressPct} aria-valuemin={0} aria-valuemax={100}><div className="h-2 rounded-full bg-emerald-300" style={{ width: `${Math.max(4, ws.progressPct)}%` }} /></div>
            <p className="mt-1.5 text-xs text-blue-100">Cash payout starts at {ngn(REFERRAL.WITHDRAW_MIN_NGN)}: that is one shop you bring who subscribes.</p>
          </div>
        )}
      </section>

      {!paid && <PaidFeaturesCard bot={bot} onTrial={b.subscription_tier === 'trial'} />}

      <section className={card}>
        <h2 className="mb-1 font-semibold">Subscription</h2>
        <p className="text-sm text-slate-500"><b className="text-ink">{PLAN_NAME[b.subscription_tier]}</b>{paid ? ` · ${b.billing_cycle === 'annual' ? 'yearly' : 'monthly'} · renews/ends ${expires}` : b.subscription_tier === 'trial' ? ` · ends ${expires}` : ''}</p>
        {wallet > 0 && <p className="mt-1 text-sm text-profit">Your {ngn(wallet)} wallet is applied automatically at checkout.</p>}
        <div className="mt-4 grid gap-2">
          {b.subscription_tier !== 'growth_15k' && <a href="/plans" className="rounded-xl bg-accent py-3 text-center font-semibold text-white">{paid ? 'Upgrade or renew' : 'Choose a plan'}</a>}
          <p className="text-center text-xs text-slate-400">Starter ₦10,000/mo or ₦100,000/yr (2 months free) · Growth ₦25,000/mo or ₦250,000/yr. You pay on a secure Paystack page.</p>
        </div>
      </section>

      <section className={card}>
        <h2 className="mb-2 font-semibold">Google Sheets live sync</h2>
        {b.subscription_tier === 'growth_15k'
          ? b.google_sheet_id ? <p className="text-sm text-profit">Connected ✅ Every confirmed record is added to your sheet.</p>
            : <p className="text-sm text-slate-500">Not connected. Send <b>SHEET</b> on WhatsApp and follow the 3 steps.</p>
          : <PaidLock title="Your own live spreadsheet" plan="Growth" bot={bot}>Every confirmed entry is added to your Google Sheet as it happens, so your accountant always has the latest.</PaidLock>}
      </section>

      <section className={card}>
        <h2 className="mb-1 font-semibold">Privacy &amp; terms</h2>
        <p className="text-sm text-slate-500">
          <a href="/privacy" className="font-semibold text-royal underline">Privacy Policy</a> · <a href="/terms" className="font-semibold text-royal underline">Terms of Service</a>
        </p>
        <p className="mt-2 text-sm text-slate-500">To delete your account and data, send <b>DELETE MY DATA</b> to the WhatsApp bot.</p>
      </section>

      <LogoutButton />
    </main>
  );
}
