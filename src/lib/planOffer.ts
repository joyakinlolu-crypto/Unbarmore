/**
 * The words for the THIRD plan (Lite), in one place. Every function returns nothing / the old wording while LITE_ENABLED is not "true",
 * so with the switch off no shop sees any change. Pure: facts in, text out.
 */
import { liteEnabled } from '../config/lite.js';
import { PLANS, PRICES_NGN } from '../config/plans.js';
import { ngn } from './money.js';

export const liteOn = (): boolean => liteEnabled();

/** What Lite is, in one honest line (only things the plan really includes). */
export const liteBlock = (): string[] => [
  `🌱 *Lite*: ${ngn(PRICES_NGN.lite.monthly)}/mo or ${ngn(PRICES_NGN.lite.annual)}/yr (2 months free)`,
  `• Unlimited logging, voice notes, all debt reminders, unlimited receipts`,
  `• Price-rise warnings · ${PLANS.lite.ocr_scans_used_this_month} transfer-alert checks a month · ${PLANS.lite.flyers} flyers a month`,
  `• No videos, no Sunday report, no brand colour (those are on Starter)`,
];

/** One line for the end-of-trial messages and the limit messages: the cheapest way to keep the daily habit. Empty while Lite is off. */
export const liteKeepGoingLine = (): string =>
  liteOn() ? `🌱 Only need the daily records and debt reminders? *Lite* is ${ngn(PRICES_NGN.lite.monthly)}/month (no videos).` : '';

/** The "Recommended" tag goes on Starter only when there are three plans to choose from. */
export const starterTag = (): string => (liteOn() ? ' (Recommended)' : '');

/** The one-tap buttons on the "trial ends soon" messages: the cheapest plan first, then the recommended one, then the full list. Null while Lite is off (the old single button stays). */
export const trialEndButtons = (): { id: string; title: string }[] | null => liteOn() ? [
  { id: 'PAY:lite:monthly', title: `Lite ${ngn(PRICES_NGN.lite.monthly)}`.slice(0, 20) },
  { id: 'PAY:starter_5k:monthly', title: `Starter ${ngn(PRICES_NGN.starter_5k.monthly)}`.slice(0, 20) },
  { id: 'PLANS', title: 'See all plans' },
] : null;
