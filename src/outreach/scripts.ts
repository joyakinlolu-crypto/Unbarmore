import { TRIAL_DAYS } from '../config/plans.js';
import { questionVersion } from './questionVersion.js';
import type { OutreachConfig } from './config.js';
import { isOrderBased } from './segments.js';
import type { Lead, Step } from './types.js';

/**
 * The three messages (day 1, day 3, day 6). Rules baked in, each covered by a test:
 *  - NO link inside the message body (a cold message with a link is how a number gets reported). The setup link is sent only after the person replies.
 *  - Steps 2 and 3 end with "Reply STOP and I won't message you again."
 *  - No invented proof: the "someone recovered ₦X" line and the "closing this week" line exist ONLY if VERIFIED_WIN_CLAIM / BATCH_DEADLINE_CLAIM are set to something real.
 *  - Small wording variations per lead (chosen by its code, so the same lead always gets the same text) so that hundreds of messages are not word-for-word identical.
 */
/** The Ghost Money video page on the website; the lead's code rides along so its button credits the sign-up to this lead. Plain URL, no tracking beyond the code. */
export const GHOST_VIDEO_URL = 'https://unbarmore.com/ghost';
export const ghostVideoLink = (lead: Pick<Lead, 'code'>): string => `${GHOST_VIDEO_URL}?c=${lead.code}`;
export const OPT_OUT_LINE = "Reply STOP and I won't message you again.";

const hash = (s: string) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
export const pick = <T,>(code: string, salt: number, xs: readonly T[]): T => xs[(hash(code) + salt) % xs.length]!;

/**
 * A listing name tidied for a greeting: spaces collapsed, ALL CAPS made readable, a slogan in brackets or after a dash or bar removed
 * ("Moyinsignifash Ibadan(Best fashion designer)" → "Moyinsignifash Ibadan"), and cut at a whole word when it is still long.
 */
export function displayName(raw: string): string {
  let n = raw.replace(/\s+/g, ' ').trim();
  const stripped = n.replace(/\s*[([{].*$/, '').replace(/\s+[-–—|:]\s+.*$/, '').replace(/\s*[-–—|:]+$/, '').trim();
  if (stripped.length >= 3) n = stripped;
  if (n.length > 3 && n === n.toUpperCase() && /[A-Z]/.test(n)) n = n.toLowerCase().replace(/(^|[\s(&/-])([a-z])/g, (_m, a: string, b: string) => a + b.toUpperCase());
  if (n.length <= 34) return n;
  const cut = n.slice(0, 34), at = cut.lastIndexOf(' ');
  return (at >= 12 ? cut.slice(0, at) : cut).trim();
}

const NOT_AN_AREA = /^(?:shop|shops|plaza|block|suite|floor|no\.?|unit|stall|room|mall|complex|market|building|plot|beside|opposite|opp\.?|behind|off|km|house)\b/i;
/**
 * The area to put in a message: a real place name ("Bodija", "New Bodija", "Ring Road"), or null. A street address fragment ("Shop L 7", "Block 3 Adeoyo Plaza",
 * "12 Awolowo Road") is never an area, and neither is anything with a digit or a very long text. Null makes the message say "your business listing" with no place.
 */
export function cleanArea(raw: string | null | undefined): string | null {
  const a = String(raw ?? '').replace(/\s+/g, ' ').trim().replace(/[,.;]+$/, '');
  if (a.length < 3 || a.length > 26 || /\d/.test(a) || NOT_AN_AREA.test(a)) return null;
  return a;
}

/** Take any web address out of text (the claim settings are typed by a person; a link must never reach the message body). */
export const stripUrls = (t: string) => t.replace(/\bhttps?:\/\/\S+|\bwww\.\S+/gi, '').replace(/\s{2,}/g, ' ').trim();

const fill = (t: string, l: Lead) => t.replace(/\{business_name\}/g, displayName(l.business_name)).replace(/\{category\}/g, (l.category ?? 'business').toLowerCase()).replace(/\{city_area\}/g, cleanArea(l.city_area) ?? 'your area');

/** Shops that sell over the counter all day get the daily troubles; shops that work on orders and balances (tailors, cake makers, print shops) get theirs. */
export const questionKind = (lead: Pick<Lead, 'search_query' | 'category'>): 'orders' | 'retail' => (isOrderBased(lead.search_query, lead.category) ? 'orders' : 'retail');
/** From OUTREACH_CLARITY_FROM: lead with the money clarity our own customers describe, then one trouble, and debt last (approved wording). */
export const CLARITY_OPTIONS = {
  retail: ['You sell all day but cannot tell what you actually made', 'A customer shows a transfer alert that turns out to be fake', 'Customers who owe you and are slow to pay'],
  orders: ['You are busy all day but cannot tell what you actually made', 'Customers who ask your price and never come back', 'Customers who take their work and do not pay the balance'],
} as const;
export const QUESTION_OPTIONS = {
  retail: ['A customer shows a transfer alert that turns out to be fake', 'Prices keep going up and you only notice after you sold at the old price', 'Customers who owe you and are slow to pay'],
  orders: ['Customers who take their work and do not pay the balance', 'Customers who ask your price and never come back', 'No proper receipt or invoice to give a customer'],
} as const;

/**
 * The day-3 follow-up gives ONE useful tip for the kind of shop (matched to the three troubles the first message asked about), then a one-line offer that is exactly what
 * Unbarmore does about it. A tip adds something new instead of repeating the pitch. Each lead always gets the same tip (chosen by its code); the three are spread across leads.
 */
export const TIPS: Record<'retail' | 'orders', readonly { tip: string; offer: string }[]> = {
  retail: [
    { tip: "Quick tip for any shop that takes transfers: confirm the credit in your bank app, not on the customer's screenshot, before you release the goods.", offer: 'Unbarmore can also check a transfer screenshot for you.' },
    { tip: 'Quick tip: every time you restock, compare the new cost with your last cost before you sell. If it went up and your price did not, the difference comes out of your pocket.', offer: 'Unbarmore warns you when a new cost makes your selling price too low.' },
    { tip: 'Quick tip: when a customer promises to pay later, write down the day, not just the amount. "Femi will pay Friday" is something you can remind him about on Friday.', offer: 'Unbarmore keeps that list and reminds you on the day.' },
  ],
  orders: [
    { tip: 'Quick tip: take a deposit before you start, and write the balance date on the receipt. A balance with a date is easier to ask for.', offer: 'Unbarmore makes the receipt and keeps track of who still owes a balance.' },
    { tip: 'Quick tip: when someone asks your price, write down their name and the day you will check back. A price that is never followed up is an easy sale to lose.', offer: 'Unbarmore reminds you to follow up, two days later and again after that.' },
    { tip: 'Quick tip: give a receipt even for small jobs. It shows the date, the amount and the balance, so there is no argument later.', offer: 'Unbarmore makes a clean PDF receipt you can send on WhatsApp.' },
  ],
};
export const tipFor = (lead: Pick<Lead, 'code' | 'search_query' | 'category'>) => pick(lead.code, 3, TIPS[questionKind(lead)]);

export function renderMessage(lead: Lead, step: Step, cfg: Pick<OutreachConfig, 'verifiedWinClaim' | 'batchDeadlineClaim'> & { senderName?: string }): string {
  const name = displayName(lead.business_name);
  const area = cleanArea(lead.city_area);
  const paragraphs = (...p: string[]) => p.filter(Boolean).join('\n\n');
  if (step === 1) {
    const hello = pick(lead.code, 0, ['Good morning', 'Hello', 'Hi'] as const);
    const ask = pick(lead.code, 1, ['Just reply 1, 2 or 3, thank you', 'Reply with 1, 2 or 3, thank you'] as const);
    return paragraphs(
      `${hello} ${name}!`,
      `This is ${cfg.senderName || 'Joy'} from Unbarmore. I found your business on Google Maps${area ? ` in ${area}` : ''}. Quick question, from one business builder to another:`,
      'In this economy, what is the bigger headache right now?',
      (questionVersion(lead) === 'clarity' ? CLARITY_OPTIONS : QUESTION_OPTIONS)[questionKind(lead)].map((o, i) => `${i + 1}) ${o}`).join('\n'),
      ask,
    );
  }
  const claim = cfg.verifiedWinClaim ? stripUrls(fill(cfg.verifiedWinClaim, lead)) : '';
  const deadline = cfg.batchDeadlineClaim ? stripUrls(fill(cfg.batchDeadlineClaim, lead)) : '';
  if (step === 2) {
    // The one follow-up (2 Jan 2027): proof instead of a tip (the old tip brought 4 replies from 85). No link in a message to someone who has not
    // answered (that reads as spam): they reply VIDEO and the answer carries the link.
    const hello2 = pick(lead.code, 4, ['Good morning', 'Hello'] as const);
    return paragraphs(
      `${hello2} ${name}, ${cfg.senderName || 'Joy'} from Unbarmore again. No pressure.`,
      'I made a 50-second video of what Unbarmore does for a shop like yours. Reply VIDEO and I will send it.',
      claim,
      `Reply YES and I will send the 2-minute link. It is free for ${TRIAL_DAYS} days.`,
      OPT_OUT_LINE,
    );
  }
  const hello = pick(lead.code, 2, ['Good morning', 'Hello'] as const);
  return paragraphs(
    `${hello} ${name}! This is my last message, so I won't clog your DM.`,
    deadline,
    `Would a free ${TRIAL_DAYS}-day test of Unbarmore be useful for ${name}? Reply YES and I will send the link.`,
    OPT_OUT_LINE,
  );
}

/** The tap-to-send link for a lead's message. The message is NOT stored: it is built here each time, so editing the wording changes every link at once. */
export const waMeUrl = (lead: Lead, step: Step, cfg: Pick<OutreachConfig, 'verifiedWinClaim' | 'batchDeadlineClaim'>): string => `https://wa.me/${lead.phone_e164}?text=${encodeURIComponent(renderMessage(lead, step, cfg))}`;
