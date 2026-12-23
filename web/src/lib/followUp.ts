/**
 * Short messages the owner of Unbarmore sends, by hand from their own WhatsApp, to a shop that already showed interest: one that opened a payment link and did not pay,
 * and one whose plan ran out. They only say true things, name no price and no deadline, and offer help. Plain text with no emoji so they read like a person wrote them.
 * Nothing is ever sent automatically: the admin page only prepares the message and opens WhatsApp with it typed in.
 */
import { waLink } from './format';

const PLAN: Record<string, string> = { lite: 'Lite', starter_5k: 'Starter', growth_15k: 'Growth' };
export const planWord = (tier: string | null | undefined): string => (tier && PLAN[tier]) || 'plan';
const day = (iso: string) => (Number.isNaN(Date.parse(iso)) ? null : new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Lagos' }));

/** For a shop that opened a payment link and did not pay. The way out they may need is the one that was hidden on a card-only page: paying by transfer. */
export function unpaidLinkMessage(o: { shop: string; tier: string }): string {
  const plan = planWord(o.tier);
  return `Hi ${o.shop}, this is Unbarmore. I saw you were about to subscribe to ${plan === 'plan' ? 'a plan' : `the ${plan} plan`}. Did anything stop you? If paying by card was the problem, you can pay by bank transfer or OPay instead. Reply here and I will help you.`;
}

/** For a shop whose paid plan has ended. The records really are kept when a plan ends. */
export function lapsedMessage(o: { shop: string; tier: string | null; endedAt: string }): string {
  const plan = planWord(o.tier);
  const when = day(o.endedAt);      // a missing or broken date is left out, never printed as "Invalid Date"
  return `Hi ${o.shop}, your Unbarmore ${plan === 'plan' ? 'plan' : `${plan} plan`} ended${when ? ` on ${when}` : ''}. Your records are all still safe. If you want to continue, reply here and I will send you the link.`;
}

export const followUpLink = (phone: string, text: string): string => waLink(phone, text);
