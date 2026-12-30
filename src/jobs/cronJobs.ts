import { tabsMorningLines } from '../flows/tabs.js';
import { isFirstSundayOfMonth, topCustomersLastMonth, topCustomersLines } from '../flows/topCustomers.js';
import { ASK_BUTTON as TESTIMONIAL_ASK_BUTTON, ASK_LINES as TESTIMONIAL_ASK_LINES, claimTestimonialAsk } from '../flows/testimonial.js';
import { firstDaysLines } from '../lib/upgradeMoments.js';
import { recordPrompt } from '../lib/limitHits.js';
import { markInquiriesNudged } from '../flows/inquiry.js';
import { claimFeedbackQuestion } from '../flows/feedback.js';
import { claimStaffQuestion } from '../flows/staffQuestion.js';
import { releaseDueRewards } from '../services/referralHold.js';
import { cancelStuckVideos } from './stuckVideos.js';
import { reconcileOpenCharges } from './ledgerReconcile.js';
import { cleanupStorage } from './storageCleanup.js';
import { firstOfMonthLine } from '../flows/calendar.js';
import { claimDueFollowup } from '../flows/videoResults.js';
import { Worker } from 'bullmq';
import { env } from '../config/env.js';
import { BOOST_PACKS, PLANS, PRICES_NGN, TRIAL_DAYS } from '../config/plans.js';
import { claimOutbound, consumeQuota, db, isInServiceWindow, ledgerSummary, releaseOutbound, type Business } from '../db/supabase.js';
import { runInScope } from '../lib/opScope.js';
import { refundScopeSafely, settleScopeSafely } from '../lib/ledgerActions.js';
import { cronQueue, QUEUE, redisConnection } from '../lib/queues.js';
import { alertAdmin } from '../lib/alerts.js';
import { usdNgn } from '../lib/aiCost.js';
import { marginAlarms } from '../lib/pricing.js';
import { ngn, watDateKey, watWeekKey } from '../lib/money.js';
import { createOwnerMagicLink, createOwnerMagicToken } from '../services/webLink.js';
import { businessesWithPush, pushEnabled, sendPushToBusiness } from '../services/push.js';
import { reply, sendTemplate } from '../services/whatsapp.js';
import { buildDailyPush } from '../flows/dailyPush.js';
import { nudgeLine } from '../flows/onboarding.js';
import { pendingLines, pendingSummary, type PendingSummary } from '../flows/pendingReminder.js';
import { sendBillReminders } from '../flows/billPayments.js';
import { billsProfitNote } from '../flows/billsNote.js';
import { appNudgeFor, appNudgeText, appUsage, composeMorning, customersAddedBetween, doneLine, gatherMorning, productsUpdatedBetween, tomorrowLine } from '../flows/morning.js';
import { remindersOff } from '../flows/reminders.js';
import { runRenewalReminders } from '../flows/renewal.js';
import { profitStatusFor, profitView } from '../lib/profit.js';
import { splitFromString } from '../lib/setAside.js';
import { eveningPromptLine } from '../lib/inquiry.js';
import { eveningLines } from '../lib/evening.js';
import { periodRange } from '../flows/insights.js';
import { buildWeeklyReport, reportTemplateParams, reportText, weeklyPushBody } from '../flows/reports.js';
import { outreachDropJob, outreachIngestJob } from '../outreach/jobs.js';
import { runWhatsAppHealth } from './waHealth.js';
import { runConfirmNudges } from './confirmNudge.js';

const TZ = 'Africa/Lagos';

// ═════════════════════════ SCHEDULES (BullMQ job schedulers survive restarts, dedupe across replicas) ═════════════════════════

export async function registerSchedules(): Promise<void> {
  await cronQueue.upsertJobScheduler('hourly-maintenance', { pattern: '5 * * * *', tz: TZ }, { name: 'hourly' });
  await cronQueue.upsertJobScheduler('daily-morning', { pattern: '0 7 * * *', tz: TZ }, { name: 'daily-morning' });
  await cronQueue.upsertJobScheduler('renewal-reminders', { pattern: '0 10 * * *', tz: TZ }, { name: 'renewal-reminders' });
  await cronQueue.upsertJobScheduler('daily-checkin', { pattern: '0 21 * * *', tz: TZ }, { name: 'daily-checkin' });
  await cronQueue.upsertJobScheduler('daily-push', { pattern: '0 20 * * *', tz: TZ }, { name: 'daily-push' });
  await cronQueue.upsertJobScheduler('storage-cleanup', { pattern: '30 3 * * *', tz: TZ }, { name: 'storage-cleanup' });
  await cronQueue.upsertJobScheduler('confirm-nudge', { pattern: '*/5 * * * *', tz: TZ }, { name: 'confirm-nudge' });   // an entry still waiting after 30 min: one "not saved yet" reminder
  await cronQueue.upsertJobScheduler('wa-health', { pattern: '*/15 * * * *', tz: TZ }, { name: 'wa-health' });   // WhatsApp blocked or replies not delivered → app + email alert
  await cronQueue.upsertJobScheduler('ledger-reconcile', { pattern: '*/5 * * * *', tz: TZ }, { name: 'ledger-reconcile' });   // applies delayed settlements/refunds within minutes of the database returning
  await cronQueue.upsertJobScheduler('outreach-ingest', { pattern: '30 5 * * *', tz: TZ }, { name: 'outreach-ingest' });   // internal growth engine: no-op unless OUTREACH_ENABLED=true
  await cronQueue.upsertJobScheduler('outreach-drop', { pattern: '30 8 * * *', tz: TZ }, { name: 'outreach-drop' });
  await cronQueue.upsertJobScheduler('outreach-drop-pm', { pattern: '30 14 * * *', tz: TZ }, { name: 'outreach-drop-pm' });   // part 2 of the day's list
  await cronQueue.upsertJobScheduler('sunday-ceo', { pattern: '0 18 * * 0', tz: TZ }, { name: 'sunday-ceo' });
}

// ═════════════════════════ JOBS ═════════════════════════

/** Trial → free_limited (+ lapsed paid), monthly counter reset. Both RPCs are idempotent. */
/** Tell the admin once a day if a falling naira has pushed a plan's worst-case AI cost over half its price. */
async function checkMargins(): Promise<void> {
  const rate = usdNgn(), bad = marginAlarms(rate);
  if (!bad.length) return;
  await alertAdmin('system', `MARGIN WARNING at ₦${rate}/$: ${bad.map((x) => `${x.plan === 'growth_15k' ? 'Growth' : 'Starter'} worst-case AI cost is ${Math.round(x.share * 100)}% of its price`).join(' · ')}`, 'Send COSTS to see the table. Consider raising that plan for NEW shops first.', { key: 'margin-alarm', cooldownS: 86400 });
}

async function hourly(): Promise<void> {
  await checkMargins().catch((e) => console.error('[cron:margins]', e));
  await cancelStuckVideos().then((n) => { if (n) console.log(`[cron] cancelled ${n} stuck video(s) and refunded them`); }).catch((e) => console.error('[cron:stuck-videos]', e));
  // Unresolved charges are reconciled by EVIDENCE (never refunded because time passed): see jobs/ledgerReconcile.ts
  await reconcileOpenCharges().catch((e) => console.error('[cron:ledger-reconcile]', e));
  // Referral rewards whose hold (14 / 30 days) has ended become available. Idempotent; also done on REFER and WITHDRAW so nobody waits for the hour.
  await releaseDueRewards().then((n) => { if (n) console.log(`[cron] released ${n} referral reward(s)`); }).catch((e) => console.error('[cron:referral-release]', e));
  const { data: downgraded } = await db.rpc('downgrade_expired');
  const ids = (downgraded ?? []) as string[];
  for (const id of ids) {
    const { data: b } = await db.from('businesses').select('owner_phone').eq('id', id).single();
    if (!b) continue;
    // Only inside the free window; otherwise they see the downgrade message on their next inbound.
    if (await isInServiceWindow(b.owner_phone as string)) {
      await reply(b.owner_phone as string)
        .text(
          `⏰ Your ${TRIAL_DAYS}-day trial has ended — but you are *not* locked out.`,
          'You keep: 60 messages a month (voice notes too) · 3 PDF receipts · 3 flyers · 1 video/month.',
          `Starter (${ngn(PRICES_NGN.starter_5k.monthly)}/mo) unlocks unlimited logging, suspicious-screenshot checks, ${PLANS.starter_5k.videos_used_this_month} videos, the Sunday CEO report and your own brand colour on receipts, invoices and flyers. Or get a *Boost* for a few days: ${BOOST_PACKS.BOOST1.label}.`,
        )
        .button('PLANS', '⭐ See plans')
        .send()
        .catch(() => undefined);
    }
  }
  await db.rpc('reset_monthly_usage');
  await db.rpc('purge_old_magic_tokens');
}

/**
 * 7 AM WAT "who to follow up today" note. Same rule as the 9 PM one: ONLY inside the free 24-hour window ($0 Meta cost).
 * Owners who haven't messaged for a day are reached by the free app notification instead, never by a paid template.
 * Each note carries a button; tapping it counts as a message from the owner and keeps tomorrow's window open.
 */
async function dailyMorning(): Promise<void> {
  const since = new Date(Date.now() - 23 * 3600_000).toISOString();
  const { data: sessions } = await db.from('whatsapp_sessions').select('phone_number, business_id').gt('last_inbound_at', since).not('business_id', 'is', null);
  const day = watDateKey();

  for (const s of sessions ?? []) {
    try {
      const { data: b } = await db.from('businesses').select('*').eq('id', s.business_id as string).single();
      const biz = b as Business | null;
      if (!biz || biz.owner_phone !== s.phone_number) continue;         // owner only
      if (!PLANS[biz.subscription_tier].dailyCheckin) continue;
      if (await remindersOff(biz.id)) continue;                          // the owner said stop
      if (!(await claimOutbound(biz.id, 'daily_morning', day))) continue;

      const facts = await gatherMorning(biz);
      const msg = composeMorning(facts);
      const monthLine = firstOfMonthLine(biz.subscription_tier);
      const tabLines = await tabsMorningLines(biz);          // empty unless this shop uses room tabs and has some open
      const r = reply(biz.owner_phone).text(...msg.lines, ...(tabLines.length ? ['', ...tabLines] : []), ...(monthLine ? ['', monthLine] : []));
      for (const btn of msg.buttons) r.button(btn.id, btn.title);
      const sent = await r.send().then(() => true, () => false);
      // MY BILLS: bills coming up or late, each reminder stage once, only after the main note went out (same free window, same owner).
      if (sent) await sendBillReminders(biz).catch((e) => console.error('[cron:bill-reminders]', biz.id, e));
      // The inquiry follow-ups in the note count as "shown" only once the note really went out; otherwise they are shown again tomorrow.
      if (sent && facts.inquiries?.length) await markInquiriesNudged(facts.inquiries.map((i) => i.id));
      if (sent && facts.firstDays && firstDaysLines(facts.firstDays).length) void recordPrompt(biz, 'first_days');   // measurement only
      // Once per video, 3–10 days after it was made: did it bring a customer? Inside the free window, only after the main note.
      const ask = await claimDueFollowup(biz.id, biz.owner_phone);
      if (ask) await ask.send().catch(() => undefined);
      else {
        // One follow-up question a morning at most: the video result first, then the staff question, then (rarely) feedback.
        const staffQ = await claimStaffQuestion(biz);
        if (staffQ) await staffQ.send().catch(() => undefined);
        else { const fq = await claimFeedbackQuestion(biz); if (fq) await fq.send().catch(() => undefined); }
      }
    } catch (err) {
      console.error('[cron:daily-morning]', s.business_id, err);
    }
  }
}

/** 9 PM WAT Cash-in-Hand Reality Check — ONLY inside the free service window ($0 Meta cost). */
async function dailyCheckin(): Promise<void> {
  const since = new Date(Date.now() - 23 * 3600_000).toISOString();
  const { data: sessions } = await db.from('whatsapp_sessions').select('phone_number, business_id').gt('last_inbound_at', since).not('business_id', 'is', null);
  const day = watDateKey();

  for (const s of sessions ?? []) {
    const { data: b } = await db.from('businesses').select('*').eq('id', s.business_id as string).single();
    const biz = b as Business | null;
    if (!biz || biz.owner_phone !== s.phone_number) continue; // owner only; staff are audited via owner
    if (!PLANS[biz.subscription_tier].dailyCheckin) continue;
    if (await remindersOff(biz.id)) continue;
    if (!(await claimOutbound(biz.id, 'daily_checkin', day))) continue;

    const { from, to } = periodRange('today');
    const t = await ledgerSummary(biz.id, from, to);
    const r = reply(biz.owner_phone);
    const pend = await pendingSummary(biz.id).catch(() => ({ entries: 0, batches: 0, newestBatch: null } as PendingSummary));
    if (t.tx_count === 0 && pend.entries > 0) {
      r.text(`🌙 *${biz.name}*`, ...pendingLines(pend, 0));   // entries exist but none confirmed: "nothing recorded today" would be untrue
    } else if (t.tx_count === 0) {
      const [np, nc] = await Promise.all([productsUpdatedBetween(biz.id, from, to).catch(() => 0), customersAddedBetween(biz.id, from, to).catch(() => 0)]);
      if (np + nc > 0) r.text(`🌙 *${biz.name}*`, `${doneLine(np, nc)} today, thank you. No sales are recorded yet.`, 'Did you sell anything, or did anyone ask your price? Send a quick voice note and I\'ll add it.');
      else r.text(`🌙 *${biz.name}* — nothing recorded today.`, 'Did you sell anything, or did anyone ask your price? Send a quick voice note and I\'ll add it.');
    } else {
      const pv = profitView(t);
      r.text(...eveningLines({
        shop: biz.name, sold: t.revenue_ngn, received: t.cash_in_ngn, oldDebtsPaid: t.debt_collected_ngn, spent: t.expenses_ngn + t.restock_ngn,
        profit: pv.basis === 'true' ? pv.profit : null, costsMissing: pv.basis === 'true' && profitStatusFor(pv.profit, pv.unpriced, pv.revenue) === 'unknown', profitIsUpperBound: pv.basis === 'true' && profitStatusFor(pv.profit, pv.unpriced, pv.revenue) === 'partial', profitLow: Math.round(pv.profit - pv.unpriced), basis: pv.basis, split: splitFromString(biz.setaside_split),
        entriesWaiting: pend.entries, manyWaiting: pend.batches > 1,
      }));
    }
    // Some days bring inquiries and no sales: ask, three evenings a week, inside this same message (no extra send).
    const inquiryPrompt = t.tx_count > 0 ? eveningPromptLine(new Date(Date.now() + 3600_000).getUTCDay()) : null;
    if (inquiryPrompt) r.text('', inquiryPrompt);
    // Growth: EOD owner audit of staff activity, folded into the same message (no extra send).
    if (biz.subscription_tier === 'growth_15k') {
      const { data: staffTx } = await db.from('transactions').select('logged_by_user_id, total_amount_ngn, business_users(full_name, role)')
        .eq('business_id', biz.id).eq('status', 'confirmed').gte('transaction_date', from.toISOString()).lt('transaction_date', to.toISOString());
      const byStaff = new Map<string, number>();
      for (const x of (staffTx ?? []) as unknown as { total_amount_ngn: string; business_users: { full_name: string; role: string } | null }[]) {
        if (x.business_users?.role === 'staff') byStaff.set(x.business_users.full_name, (byStaff.get(x.business_users.full_name) ?? 0) + Number(x.total_amount_ngn));
      }
      if (byStaff.size) r.text('', '👥 *Staff today:*', ...[...byStaff].map(([n, v]) => `• ${n}: ${ngn(v)}`));
    }
    const billsNote = t.tx_count > 0 ? await billsProfitNote(biz.id, from, to) : [];   // a bill that fell due today and is not recorded as paid
    if (billsNote.length) r.text('', ...billsNote);
    const tmr = await tomorrowLine(biz.id).catch(() => null); // what is due tomorrow
    if (tmr) r.text('', tmr);
    const appNudge = appNudgeFor(biz.created_at, await appUsage(biz.id).catch(() => 'alerts' as const), 'evening');
    if (appNudge) r.text('', appNudgeText(appNudge).replace('Tap *Open my app* below.', 'Type *DASHBOARD* to open it.'));
    const nudge = await nudgeLine(biz).catch(() => null); // new accounts: the one next thing to do
    if (nudge) r.text('', nudge);
    // Once, ever, after 14 days and a recorded debt payment: may they share how it has helped? Inside this same note, with its own button.
    const askStory = await claimTestimonialAsk(biz);
    if (askStory) r.text('', ...TESTIMONIAL_ASK_LINES);
    if (pend.newestBatch) r.button(`TXC:${pend.newestBatch}`, '✅ Confirm latest');
    if (askStory) r.button(TESTIMONIAL_ASK_BUTTON.id, TESTIMONIAL_ASK_BUTTON.title);
    await r.send().catch(() => undefined);
  }
}

/** 8 PM WAT app notification to every owner who installed the app and allowed alerts. Free, and works outside the WhatsApp window. */
async function dailyPush(): Promise<void> {
  if (!pushEnabled()) return;
  const day = watDateKey();
  for (const id of await businessesWithPush()) {
    try {
      if (!(await claimOutbound(id, 'daily_push', day))) continue;
      const { data: b } = await db.from('businesses').select('*').eq('id', id).single();
      if (!b) continue;
      await sendPushToBusiness(id, await buildDailyPush(b as Business));
    } catch (err) {
      console.error('[cron:daily-push]', id, err);
    }
  }
}

/**
 * Sunday 6 PM WAT CEO Report.
 *  - Eligible: trial (once — first Sunday), starter_5k, growth_15k. NEVER free_limited / expired.
 *  - Inside 24h window → free session message with 3 buttons. Outside → approved utility template with 3 quick-reply buttons.
 */
async function sundayCeo(): Promise<void> {
  const week = watWeekKey();
  const { data } = await db.from('businesses').select('*').in('subscription_tier', ['trial', 'starter_5k', 'growth_15k']);

  for (const biz of (data ?? []) as Business[]) {
    // The weekly report's charge is one operation per shop per week (`ceo:<week>:<shop>`): a re-run of the same week reuses it (no second charge),
    // it is settled once the report was SENT, and refunded when the send threw (the report was not delivered, so the allowance comes back and the
    // week's send claim is released so a person can re-run it).
    const scope = `ceo:${week}:${biz.id}`;
    try {
      const plan = PLANS[biz.subscription_tier];
      if (!plan.outboundCeoTemplate) continue;
      let claimed = false;
      let outcome: { touched: string[]; sent: boolean };
      try {
        const r = await runInScope(scope, async () => {
          // Trial: 1 report total — consumes the trial quota; paid tiers are unlimited so this just counts.
          if (!(await consumeQuota(biz, 'ceo_reports_used_this_month'))) return false;
          if (!(await claimOutbound(biz.id, 'ceo_report', week))) return false;
          claimed = true;
          await sendCeoReport(biz);
          return true;
        });
        outcome = { touched: r.touched, sent: r.value };
      } catch (err) {
        if (claimed) await releaseOutbound(biz.id, 'ceo_report', week).catch(() => undefined);
        await refundScopeSafely(scope).catch((e) => console.error('[cron:sunday-ceo] could not refund or queue the refund', scope, String((e as Error)?.message ?? e).slice(0, 160)));
        throw err;
      }
      // Not sent because the allowance is used up (no charge exists) or the week was already claimed by an earlier run: that earlier run's outcome is NOT known
      // to this run, so it is never refunded here (a settled charge stays settled; an open one is for the reconciler).
      if (outcome.sent) await settleScopeSafely(scope, outcome.touched);
    } catch (err) {
      console.error('[cron:sunday-ceo]', biz.id, err);
    }
  }
}

/** Builds and sends one shop's weekly report: in the free window as a normal message, otherwise as the approved template. A failed send THROWS. */
async function sendCeoReport(biz: Business): Promise<void> {
  const rep = await buildWeeklyReport(biz);
  const inWindow = await isInServiceWindow(biz.owner_phone);
  if (inWindow) {
    const r = reply(biz.owner_phone).text(...reportText(biz, rep));
    const wk = periodRange('this_week');
    const billsNote = await billsProfitNote(biz.id, wk.from, wk.to);                    // bills that fell due this week and are not recorded as paid
    if (billsNote.length) r.text('', ...billsNote);
    // First Sunday of the month: last month's best customers, so the owner thanks them (THANK writes the messages). In this same message, never a separate one.
    if (isFirstSundayOfMonth()) {
      const best = await topCustomersLastMonth(biz.id).catch(() => null);
      const lines = best ? topCustomersLines(best.label, best.top) : [];
      if (lines.length) r.text('', ...lines);
    }
    if (rep.debtors.length) r.button('BTN_CHASE_DEBT', '💬 Ask for my money');
    if (rep.deadStock.length) r.button('BTN_DEADSTOCK_PROMO', '🎬 Sell slow goods');
    // Free-window version carries a 1-tap login link to the full dashboard (templates can't carry a per-user token).
    const link = await createOwnerMagicLink(biz.id).catch(() => null);
    if (link) r.text('', `📊 Full charts & AI advisor: ${link}`);
    r.button('BTN_EXPORT_PDF', '📄 Export PDF');
    await r.send();
  } else {
    // The approved template has ONE button: a dynamic URL button "Open Full Dashboard" (index 0) →
    // …/auth/verify?token={{1}}. No quick replies: mixing URL + quick-reply buttons is what breaks on WhatsApp Desktop.
    // (CHASE / PROMO / STATEMENT stay available as text commands and as buttons in the free in-window version.)
    // If token issuing is throttled we still must supply a value; a non-hex placeholder lands on the harmless
    // "link expired → text LOGIN" page.
    const token = (await createOwnerMagicToken(biz.id).catch(() => null)) ?? 'expired';
    await sendTemplate(biz.owner_phone, env.WHATSAPP_CEO_TEMPLATE, reportTemplateParams(biz, rep), [], token);
  }
  // Also ping the app (free). A failure here must never undo or repeat the WhatsApp send above.
  await sendPushToBusiness(biz.id, { title: `${biz.name}: your weekly report is ready`, body: weeklyPushBody(rep), url: '/dashboard', tag: 'weekly' }).catch(() => 0);
}

export function startCronWorker() {
  return new Worker(
    QUEUE.cron,
    async (job) => {
      switch (job.name) {
        case 'hourly': return hourly();
        case 'ledger-reconcile': { const r = await reconcileOpenCharges(); if (r.applied || r.settled || r.refunded || r.ambiguous.length) console.log('[cron] ledger reconcile', JSON.stringify(r)); return; }
        case 'confirm-nudge': { const r = await runConfirmNudges(); if (r.sent) console.log('[cron] confirm-nudge', JSON.stringify(r)); return; }
        case 'wa-health': { const o = await runWhatsAppHealth(); if (o.bad || o.told !== 'none') console.log('[cron] wa-health', JSON.stringify(o)); return; }
        case 'daily-morning': return dailyMorning();
        case 'renewal-reminders': { const r = await runRenewalReminders(Date.now(), env.ADMIN_PHONE ?? null); console.log('[cron] renewal reminders', JSON.stringify(r)); return; }
        case 'daily-checkin': return dailyCheckin();
        case 'daily-push': return dailyPush();
        case 'sunday-ceo': return sundayCeo();
        case 'outreach-ingest': return outreachIngestJob();
        case 'outreach-drop': { await outreachDropJob(undefined, 'am'); return; }
        case 'outreach-drop-pm': { await outreachDropJob(undefined, 'pm'); return; }
        case 'storage-cleanup': { const r = await cleanupStorage(); console.log('[cron] storage cleanup', JSON.stringify(r)); return; }
      }
    },
    { connection: redisConnection, concurrency: 1 },
  );
}

export const __test = { hourly, dailyMorning, dailyCheckin, dailyPush, sundayCeo };
