/**
 * What the owner sees to PROVE their plan changed: one clear card (plan, monthly/yearly, end date, what is now unlocked), sent after payment
 * and whenever they send MY PLAN. Pure text, no database, so it is tested.
 */
import { isPaidTierId, PLAN_NAME, PLANS, type PaidTierId, type Tier } from '../config/plans.js';

type PaidTier = PaidTierId;
const NAME: Record<PaidTier, string> = PLAN_NAME;

const UNLOCKED: Record<PaidTier, string> = {
  lite: 'voice notes · all debt reminders · unlimited receipts and quotes · price-rise warnings · 25 transfer-alert checks a month · 8 flyers a month',
  starter_5k: 'voice notes · suspicious-screenshot checks · all debt reminders · Sunday report · unlimited flyers · your brand colour (BRAND COLOUR navy) · marketing calendar',
  growth_15k: '10 staff numbers · live Google Sheets · everything in Starter',
};

const day = (iso: string | null | undefined): string | null =>
  iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Lagos' }) : null;

export const isPaidTier = (t: string): t is PaidTier => isPaidTierId(t);

/** The plan card. `justPaid` adds the celebration line and the "what to do next" line. */
export function planCard(b: { subscription_tier: Tier | string; billing_cycle: 'monthly' | 'annual'; subscription_expires_at: string | null }, justPaid = false): string[] {
  if (!isPaidTier(b.subscription_tier)) return [];
  const t = b.subscription_tier;
  const plan = PLANS[t];
  const yearly = b.billing_cycle === 'annual';
  const until = day(b.subscription_expires_at);
  return [
    justPaid ? `🎉 *Payment received. You're on ${NAME[t]}!*` : `⭐ *Your plan: ${NAME[t]}*`,
    '',
    `📦 *${NAME[t]} · ${yearly ? 'Yearly' : 'Monthly'}*${until ? `\n📅 Active until *${until}*` : ''}`,
    ...(plan.videos_used_this_month > 0 ? [`🎬 *${plan.videos_used_this_month} HD videos every month*${yearly ? ' (the count starts again each month, all year)' : ' (the count starts again each month)'}`, '✨ *No watermark* on your videos'] : ['🎬 Videos are not included in Lite: you can buy a pack of 3 any time.']),
    '',
    `*Unlocked:* ${UNLOCKED[t]}`,
    ...(justPaid ? ['', '👉 Send a voice note or product photos to get going. Send *MY PLAN* any time to see this card again.'] : []),
  ];
}
