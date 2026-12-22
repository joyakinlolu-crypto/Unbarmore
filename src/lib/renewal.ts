/**
 * Trial-ending, renewal and failed-renewal reminders. Pure: facts in, stage and message out. No database, no sending.
 *
 * Why: nothing warned a shop before day 14, and a renewal that did not go through lapsed the plan silently. A card or a bank mandate can fail for reasons
 * nobody controls, so we do not depend on the debit: we tell the owner in time and hand them a one-tap way to pay.
 */
import { liteKeepGoingLine, liteOn, starterTag } from './planOffer.js';
import { isPaidTierId, PLAN_NAME } from '../config/plans.js';
import { PLANS, PRICES_NGN } from '../config/plans.js';
import { ngn } from './money.js';

export type Stage = 'trial_3' | 'trial_1' | 'renew_3' | 'renew_1' | 'grace';
const DAY = 86_400_000;
export const GRACE_DAYS = 3;   // matches downgrade_expired(): a paid plan is downgraded 3 days after expiry

/** `byCard`: true when a saved card renews the plan by itself. Only a shop known NOT to pay by card (false) gets the last-day reminder: a card shop is charged automatically, and told at once if that fails. */
export interface Subject { tier: string; trial_ends_at: string | null; subscription_expires_at: string | null; hasPaid: boolean; byCard?: boolean }

/** Whole days left, rounding up: 2.1 days left = 3. Negative once expired. */
export const daysLeft = (endIso: string, now: number): number => Math.ceil((Date.parse(endIso) - now) / DAY) + 0;

/**
 * Which reminder is due now, if any. Each stage is wide enough to catch a shop that was quiet on the exact day, and the sender claims it once,
 * so a stage is never sent twice for the same expiry date.
 * - trial (and a granted plan nobody paid for): 3 days or less → trial_3; 1 day or less → trial_1.
 * - paid: 3 days or less before the end → renew_3; a shop that pays by transfer (nothing renews it by itself) gets a second, last-day reminder → renew_1;
 *   past the end and still on the paid tier (the grace days) → grace.
 */
export function stageFor(s: Subject, now: number): { stage: Stage; end: string; days: number } | null {
  const paid = isPaidTierId(s.tier);
  if (s.tier === 'trial' || (paid && !s.hasPaid)) {
    const end = s.tier === 'trial' ? s.trial_ends_at : s.subscription_expires_at;
    if (!end) return null;
    const d = daysLeft(end, now);
    if (d <= 0) return null;                         // already over: the existing "trial ended" message and the hourly downgrade handle it
    if (d <= 1) return { stage: 'trial_1', end, days: d };
    if (d <= 3) return { stage: 'trial_3', end, days: d };
    return null;
  }
  if (paid && s.hasPaid && s.subscription_expires_at) {
    const end = s.subscription_expires_at, d = daysLeft(end, now);
    if (d > 3) return null;
    if (d > 0) return { stage: d <= 1 && s.byCard === false ? 'renew_1' : 'renew_3', end, days: d };
    if (d > -GRACE_DAYS) return { stage: 'grace', end, days: d };
  }
  return null;
}

export interface RenewalFacts {
  name: string; tier: string; end: string; days: number; byCard: boolean;
  entries: number; sales: number; owed: number; owedCount: number; waiting: number;
}
const when = (iso: string) => new Date(Date.parse(iso) + 3_600_000).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' });
const planName = (tier: string) => (isPaidTierId(tier) ? PLAN_NAME[tier] : 'Starter');
const annualOf = (tier: string): number => (isPaidTierId(tier) ? PRICES_NGN[tier].annual : PRICES_NGN.starter_5k.annual);

const prices = (): string[] => [
  `⭐ *Starter*${starterTag()} ${ngn(PRICES_NGN.starter_5k.monthly)}/month, about ${ngn(Math.round(PRICES_NGN.starter_5k.monthly / 30))} a day: unlimited logging by text or voice, debt reminders, the 7 AM and 9 PM notes, ${PLANS.starter_5k.videos_used_this_month} videos, and your own brand colour on receipts, invoices and flyers.`,
  `🚀 *Growth* ${ngn(PRICES_NGN.growth_15k.monthly)}/month: ${PLANS.growth_15k.videos_used_this_month} videos a month, no Unbarmore mark on your receipts, invoices and flyers, staff numbers, live Google Sheet.`,
  ...(liteOn() ? [`🌱 *Lite* ${ngn(PRICES_NGN.lite.monthly)}/month: unlimited logging, voice notes, debt reminders and receipts. No videos, no Sunday report.`] : []),
  `💡 Pay *yearly* and get 2 months free, with no monthly debit to fail: ${liteOn() ? `Lite ${ngn(PRICES_NGN.lite.annual)}, ` : ''}Starter ${ngn(PRICES_NGN.starter_5k.annual)}, Growth ${ngn(PRICES_NGN.growth_15k.annual)}.`,
];

/** What the shop has done so far: the reason to keep going. Only true, counted figures. */
function proof(f: RenewalFacts): string[] {
  if (f.entries <= 0 && f.waiting <= 0) return ['You have not recorded a sale yet. Send one now, like _Sold 2 lace 40k_, and see what I do for you before your trial ends.'];
  const out: string[] = [];
  if (f.entries > 0) out.push(`So far you recorded *${f.entries} ${f.entries === 1 ? 'entry' : 'entries'}*${f.sales > 0 ? ` (${ngn(f.sales)} in sales)` : ''}${f.owed > 0 ? `, and *${ngn(f.owed)}* is still owed to you by ${f.owedCount} ${f.owedCount === 1 ? 'person' : 'people'}` : ''}.`);
  if (f.waiting > 0) out.push(`⚠️ ${f.waiting} ${f.waiting === 1 ? 'entry is' : 'entries are'} still waiting for your ✅ *Confirm*, so ${f.waiting === 1 ? 'it is' : 'they are'} not counted yet.`);
  return out;
}

export function composeRenewal(stage: Stage, f: RenewalFacts): string[] {
  const day = when(f.end), left = f.days === 1 ? 'tomorrow' : `in ${f.days} days`;
  if (stage === 'trial_3') return [
    `⏳ *${f.name}, your free trial ends ${day}* (${left}).`, ...proof(f), '',
    ...prices(), '',
    'If you do nothing, you are not locked out: you drop to the free plan with fewer messages and videos. Your records stay safe.',
  ];
  if (stage === 'trial_1') return [
    `⏳ *${f.name}, your free trial ends tomorrow* (${day}).`, ...proof(f), '',
    `Keep everything going: *Starter ${ngn(PRICES_NGN.starter_5k.monthly)}/month* or ${ngn(PRICES_NGN.starter_5k.annual)}/year (2 months free). Tap below to pick.`,
    ...(liteKeepGoingLine() ? [liteKeepGoingLine()] : []),
  ];
  if (stage === 'renew_3') return f.byCard ? [
    `🔄 *Your ${planName(f.tier)} plan renews ${day}* (${left}).`,
    'It is taken from your card automatically. Banks sometimes decline these, and if that happens I will tell you at once and give you a link to pay, so you never lose your plan by accident.',
    `💡 Tired of monthly debits? *Yearly* gives 2 months free: ${planName(f.tier)} ${ngn(annualOf(f.tier))}.`,
  ] : [
    `🔄 *Your ${planName(f.tier)} plan ends ${day}* (${left}).`,
    'Tap below to renew in one step, so nothing stops.',
    `💡 *Yearly* gives 2 months free: ${planName(f.tier)} ${ngn(annualOf(f.tier))}.`,
  ];
  if (stage === 'renew_1') return [
    `⏰ *Your ${planName(f.tier)} plan ends ${day}.* That is within the next 24 hours.`,
    'Renew now so nothing stops: tap *Renew* and pay by transfer, bank or USSD. Your plan switches on the moment payment lands.',
    ...(f.entries > 0 ? [`You have ${f.entries} ${f.entries === 1 ? 'entry' : 'entries'} recorded${f.owed > 0 ? ` and ${ngn(f.owed)} still owed to you` : ''}. They stay safe either way, but reminders and the paid features pause if the plan lapses.`] : []),
  ];
  return [   // grace
    `⚠️ *${f.name}, your ${planName(f.tier)} plan has run out and your renewal did not go through.*`,
    'This happens when a card or bank declines the payment. Nothing is lost, and I am keeping your plan on for a few more days.',
    'Tap below to renew now, so you do not drop to the free plan.',
  ];
}
