import { cleanArea, displayName, OPT_OUT_LINE, pick } from './scripts.js';
import type { ReplyKey } from './replies.js';
import type { Lead, Segment, Step } from './types.js';

/**
 * Acenook: Oyin Ado honey and EPO palm oil. The messages for the second campaign, and every fact they state, in ONE place so a price change is one edit.
 * PLAIN TEXT ONLY (no emoji, prices written "N7,000"), like the Unbarmore messages. Only facts the OWNER stated about their own products: the palm oil is NAFDAC
 * approved (number as printed) and has no foul smell, the honey is premium, unadulterated, nothing mixed in, straight from their beehives. Nothing else is claimed: no "best", no discounts, no deadlines,
 * no invented demand, and no place of origin (where the farm is was not stated, so it is not said).
 * The first message asks one easy question and shows NO price; the answer to 1 or 2 gives the price, the delivery cost and how to order. Pure.
 */
export const ACENOOK = {
  brand: 'Acenook',
  nafdac: 'SWZ-OG-01-1221-387L',
  palm: { packNgn: 40_000, sizes: '12 x 1 litre, 6 x 2 litres or 4 x 3 litres', litresPerPack: 12 },
  honey: { ml250: 7_000, ml500: 12_000 },
  delivery: { ibadan: 2_000, lagosDoor: 10_000, lagosPark: 5_000 },
} as const;

/**
 * Kinds of business that are the WRONG market for honey and palm oil, found by their Google Maps category or their name: event halls and venues, event planners and
 * decorators, caterers and restaurants (they buy palm oil in kegs from market traders), hotels, lounges and clubs. A search like "wedding list packers" or "event planners"
 * mostly returns halls, so these are dropped when a search is read and never reach a drop. Extra words can be added in ACENOOK_BLOCK_EXTRA (comma separated).
 */
export const WRONG_MARKET = /\b(events?|halls?|venues?|banquets?|receptions?|conference|parties|party|planners?|planning|decorat\w*|caterers?|catering|restaurants?|eateries|eatery|buka|canteen|lounges?|clubs?|hotels?|hostels?|resorts?|dj|rentals?)\b/i;
export const blockPatternFrom = (extra: string | undefined): RegExp => {
  const words = (extra ?? '').split(',').map((w) => w.trim().replace(/[^a-z0-9 -]/gi, '')).filter(Boolean);
  return words.length ? new RegExp(`${WRONG_MARKET.source}|\\b(${words.join('|')})\\b`, 'i') : WRONG_MARKET;
};
/** Pure. Is this Maps listing the wrong kind of business for Acenook? */
export const isWrongMarket = (name: string | null | undefined, category: string | null | undefined, pattern: RegExp = WRONG_MARKET): boolean => pattern.test(`${category ?? ''} | ${name ?? ''}`);

const naira = (n: number) => `N${n.toLocaleString('en-NG')}`;
const segOf = (l: Pick<Lead, 'segment'>): Segment => (l.segment === 'honey' || l.segment === 'palm' ? l.segment : 'both');
const products = (s: Segment) => (s === 'honey' ? 'Oyin Ado premium honey, straight from our beehives with nothing mixed in' : s === 'palm' ? 'NAFDAC approved EPO palm oil in ready packs, with no foul smell' : 'Oyin Ado premium honey, straight from our beehives with nothing mixed in, and NAFDAC approved EPO palm oil with no foul smell');
const paragraphs = (...p: string[]) => p.filter(Boolean).join('\n\n');

export function renderAcenookMessage(lead: Lead, step: Step): string {
  const name = displayName(lead.business_name);
  const seg = segOf(lead);
  if (step === 1) {
    const area = cleanArea(lead.city_area);
    const hello = pick(lead.code, 0, ['Good morning', 'Hello', 'Hi'] as const);
    const ask = pick(lead.code, 1, ['Just reply 1 or 2, thank you', 'Reply with 1 or 2, thank you'] as const);
    // The question is the CUSTOMER'S problem, asked as a question (never as a claim about the market): fake or sugar-mixed honey, palm oil that smells when it is used.
    const question = seg === 'palm' ? 'Quick question: do your customers complain about palm oil that smells when they cook?' : seg === 'honey' ? 'Quick question: do your customers ask for honey that is not mixed with sugar?' : 'Quick question: do you include honey or palm oil in the packages or gifts you prepare for customers?';
    const options = seg === 'palm' ? ['1) Yes, they do', '2) Not really, but please send me the price'] : seg === 'honey' ? ['1) Yes, they do', '2) Not really, but please send me the price'] : ['1) Yes, we do', '2) Not yet, but please send me the price'];
    return paragraphs(`${hello} ${name}!`, `This is ${ACENOOK.brand}. I found your business on Google Maps${area ? ` in ${area}` : ''}. We supply ${products(seg)}.`, question, options.join('\n'), ask);
  }
  if (step === 2) {
    return paragraphs(`Hello ${name}, quick follow-up from ${ACENOOK.brand}. No pressure at all.`, `We supply ${products(seg)}. Delivery is ${naira(ACENOOK.delivery.ibadan)} within Ibadan, and we deliver to Lagos too.`, 'Want me to send the price?', OPT_OUT_LINE);
  }
  const hello = pick(lead.code, 2, ['Good morning', 'Hello'] as const);
  return paragraphs(`${hello} ${name}! I know how busy you are, so I won't clog your DM.`, `Should I send you the price, or cross ${name} off the list?`, OPT_OUT_LINE);
}

const priceBlock = (seg: Segment): string => paragraphs(
  seg !== 'honey' ? `EPO palm oil, NAFDAC approved (No: ${ACENOOK.nafdac}) and with no foul smell: one pack is ${naira(ACENOOK.palm.packNgn)}, in ${ACENOOK.palm.sizes}. Each pack is ${ACENOOK.palm.litresPerPack} litres.` : '',
  seg !== 'palm' ? `Oyin Ado premium honey, unadulterated and straight from our beehives with nothing mixed in: 250ml is ${naira(ACENOOK.honey.ml250)} and 500ml is ${naira(ACENOOK.honey.ml500)}.` : '',
  `Delivery: ${naira(ACENOOK.delivery.ibadan)} within Ibadan. To Lagos it is ${naira(ACENOOK.delivery.lagosDoor)} to your door or ${naira(ACENOOK.delivery.lagosPark)} to a motor park. For other places I will confirm the fee.`,
  'There is no minimum order. To order, tell me what you need and where to deliver, and I will confirm the total and how to pay.',
);

/** The answers for the Acenook campaign, by the same keys as the Unbarmore ones ('both' behaves like 1; 'price' like 2). */
export function acenookReply(key: ReplyKey, lead: Lead): string {
  const name = displayName(lead.business_name), seg = segOf(lead);
  switch (key) {
    case '1': case 'both': case '13': case '23': case '123': return paragraphs(`Great, thank you ${name}! Here is our price.`, priceBlock(seg));
    case '2': case '3': case 'price': case 'customers': case 'profit': case 'debts': case 'alert': case 'prices': case 'balance': case 'asked': case 'receipt': return paragraphs(`Thank you ${name}! Here is the price.`, priceBlock(seg));
    case 'yes': case 'video': return `Lovely. Tell me what you would like and where to deliver, and I will confirm the total and how to pay.`;
    case 'who': return `Sorry for the surprise! I am from ${ACENOOK.brand}. We supply ${products('both')}. I found your business on Google Maps. If you would rather not hear from me, just say STOP.`;
    case 'how': return 'I found your business listing on Google Maps. I am sorry if this was unwelcome. Reply STOP and I will not message you again.';
    case 'none': case 'fine': return `Glad to hear it, thank you ${name}! If you ever need honey or palm oil for your customers, just message me here. Have a great week.`;      // (no receipt offer: that is Unbarmore's)
    case 'no': return 'No problem, thank you for your time. I will not message you again.';
    case 'nudge': return `Hi ${name}, just checking in from ${ACENOOK.brand}. Would you like me to send the price for ${products(seg)}? ${OPT_OUT_LINE}`;
  }
}
