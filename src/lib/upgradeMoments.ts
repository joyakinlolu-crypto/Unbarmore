import { PLANS, PRICES_NGN, VIDEO_CREDIT_PACKS } from '../config/plans.js';
import { ngn } from './money.js';

/**
 * Upgrade moments: a plan is offered right AFTER the owner has seen a result, with only figures we have counted. Never before a result, and entries are never blocked.
 * Every line below goes INSIDE a message that is being sent anyway (no extra WhatsApp message). Pure: facts in, text out.
 */
const starter = () => ngn(PRICES_NGN.starter_5k.monthly);

/** 1. The 2nd (last) trial video has just been delivered: say so, and what comes next. Trial only. */
export function lastTrialVideoLine(tier: string, videosUsed: number, creditFunded: boolean): string | null {
  if (tier !== 'trial' || creditFunded) return null;
  if (videosUsed < PLANS.trial.videos_used_this_month) return null;
  return `🎬 That was your last trial video. For more: *Starter* (${starter()}/month) makes ${PLANS.starter_5k.videos_used_this_month} HD videos a month, or get ${VIDEO_CREDIT_PACKS.BUYV3.qty} more with no watermark for ${ngn(VIDEO_CREDIT_PACKS.BUYV3.ngn)} (send *BUY VIDEOS*).`;
}

/** 2. The owner has just recorded a debt payment (a real result): what Starter keeps doing for everyone who owes them. Trial and free only. */
export function debtPaymentMomentLine(tier: string): string | null {
  const free = PLANS.free_limited.chaseDebtors;
  if (tier === 'trial') return `💡 *Starter* (${starter()}/month) keeps reminders going for everyone who owes you. After your trial the free plan prepares reminders for your ${free} biggest debts.`;
  if (tier === 'free_limited') return `💡 The free plan prepares reminders for your ${free} biggest debts. *Starter* (${starter()}/month) does it for everyone who owes you.`;
  return null;
}

/** 3. The first days, in the owner's own counted figures. */
export interface FirstDaysFacts { entries: number; sales: number; owed: number; owedCount: number; debtPayments: number; openInquiries: number; trialEnds: string | null }

/** Due on days 3 to 6 of the trial (the morning note only goes out inside the free 24-hour window, so it gets a few mornings to catch them). */
export function firstDaysDue(tier: string, createdAtIso: string, now: number): boolean {
  if (tier !== 'trial') return false;
  const days = Math.floor((now - Date.parse(createdAtIso)) / 86_400_000);
  return days >= 3 && days <= 6;
}

export function firstDaysLines(f: FirstDaysFacts): string[] {
  if (f.entries < 1) return [];   // nothing to show yet: no result, no prompt
  const bits = [
    `You recorded *${f.entries} ${f.entries === 1 ? 'entry' : 'entries'}*${f.sales > 0 ? ` (${ngn(f.sales)} in sales)` : ''}.`,
    f.owed > 0 ? `${ngn(f.owed)} is still owed to you by ${f.owedCount} ${f.owedCount === 1 ? 'person' : 'people'}.` : '',
    f.debtPayments > 0 ? `Debt payments you recorded: ${ngn(f.debtPayments)}.` : '',
    f.openInquiries > 0 ? `${f.openInquiries} ${f.openInquiries === 1 ? 'customer who asked' : 'customers who asked'} your price ${f.openInquiries === 1 ? 'is' : 'are'} in your notebook.` : '',
  ].filter(Boolean);
  return [
    '📋 *Your first days with Unbarmore:*', bits.join(' '),
    `${f.trialEnds ? `Your free trial runs to ${f.trialEnds}. ` : ''}When it ends, nothing is deleted and your records stay. You move to the free plan unless you pick *Starter* (${starter()}/month).`,
  ];
}
