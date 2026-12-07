import { BOOST_PACKS, PRICES_NGN, type BoostPackId } from '../config/plans.js';
import { addBoostDays, type Actor } from '../db/supabase.js';
import { alertAdmin } from '../lib/alerts.js';
import { ngn } from '../lib/money.js';
import { createBoostCheckout, paymentsLive } from '../services/paystack.js';
import { reply, type Reply } from '../services/whatsapp.js';

const when = (iso: string) => new Date(new Date(iso).getTime() + 3600_000).toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'UTC' });

/** Boost is only for the free plan (and a free shop that already has one running). */
const eligible = (actor: Actor) => actor.business.subscription_tier === 'free_limited' || actor.business.subscription_tier === 'boost';

const FEATURES = 'up to 250 logged messages (instead of 60), all your debt reminders (not just the 3 biggest), 8 flyers, screenshot checks, the daily notes and the marketing calendar';

/** BOOST: the offer, or (for a shop with a pass running) when it ends. */
export function boostMenu(actor: Actor): Reply {
  const b = actor.business;
  if (!eligible(actor)) {
    return reply(actor.phone).text(b.subscription_tier === 'trial'
      ? '🚀 Your free trial already includes everything. Boost is for after the trial, on the free plan.'
      : `✅ You are on a paid plan, so you already have it all. Boost is only for the free plan.`);
  }
  const live = b.subscription_tier === 'boost' && b.boost_until;
  const r = reply(actor.phone).text(
    '⚡ *Boost: pay a little, use more*',
    live ? `Your Boost is on until *${when(b.boost_until!)}* (Lagos time). You can add more days now.` : 'Need more for a few days without a monthly plan? Get a Boost pass:',
    '',
    `• *${BOOST_PACKS.BOOST1.label}*`,
    `• *${BOOST_PACKS.BOOST2.label}*`,
    `You get ${FEATURES}.`,
    'When it ends you are back on the free plan, and you can buy another any time.',
    '',
    `Using it all month? *Starter* is ${ngn(PRICES_NGN.starter_5k.monthly)} a month and is better value. Send *PLANS*.`,
  )
    .button('BOOST1', BOOST_PACKS.BOOST1.label).button('BOOST2', BOOST_PACKS.BOOST2.label).button('PLANS', '⭐ See plans');
  return r;
}

/** The owner tapped a pack. Online payment when Paystack is live; until then the request goes to the platform owner, who adds the days. */
export async function startBoostPurchase(actor: Actor, packId: BoostPackId): Promise<Reply> {
  const pack = BOOST_PACKS[packId];
  if (!pack || !eligible(actor)) return boostMenu(actor);
  if (actor.isStaff) return reply(actor.phone).text('Only the owner can buy a Boost.');
  if (paymentsLive()) {
    try {
      const link = await createBoostCheckout(actor.business, packId);
      return reply(actor.phone).text(`💳 *Boost: ${pack.label}*`, link.url, '', 'Your Boost starts the moment payment lands. ✅');
    } catch (e) {
      console.error('[boost] checkout failed', String((e as Error)?.message ?? e).slice(0, 200));
    }
  }
  void alertAdmin('system', `BOOST REQUEST: ${pack.label} from ${actor.business.name} (…${actor.phone.slice(-4)})`,
    `Payments are not live: collect ${ngn(pack.ngn)} by transfer, then send: GRANT BOOST ${actor.phone.replace(/^234/, '0')} ${pack.days}`, { key: `${actor.phone}:boost:${pack.days}`, cooldownS: 3600 });
  return reply(actor.phone).text(
    `⚡ *Boost: ${pack.label}*`,
    'Online card payment is opening soon. We have your request and will contact you on WhatsApp shortly to switch your Boost on.',
  );
}

/** ADMIN: GRANT BOOST 08012345678 5 adds days after a bank transfer. Returns the new end time. */
export async function grantBoost(businessId: string, days: number): Promise<string> { return addBoostDays(businessId, days); }

/** A line for the limit messages of a free shop: the small way forward. */
export const boostNudge = (): string => `Or get a *Boost* for a few days (${BOOST_PACKS.BOOST1.label}, ${BOOST_PACKS.BOOST2.label}).`;
