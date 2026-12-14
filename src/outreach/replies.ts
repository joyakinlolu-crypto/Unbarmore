import { PRICES_NGN, TRIAL_DAYS } from '../config/plans.js';
import { sourceLink } from '../lib/source.js';
import { displayName, OPT_OUT_LINE } from './scripts.js';
import type { Lead } from './types.js';

/**
 * Copy-ready answers for the founder to send to a lead who replied, and the setup link that carries the lead's own code.
 * PLAIN TEXT ONLY: no emoji and no naira sign. Some phones turn those into "?" boxes on the way into WhatsApp, so prices are written "N10,000".
 * Everything said here is true today; nothing invents a customer story, a result or a deadline. Pure.
 */
export type ReplyKey = '1' | '2' | 'both' | 'customers' | 'fine' | 'yes' | 'who' | 'how' | 'price' | 'no' | 'nudge';

const ALIASES: Record<string, ReplyKey> = {
  '1': '1', profit: '1',
  '2': '2', owe: '2', owed: '2', debt: '2',
  both: 'both', all: 'both', '12': 'both',
  fine: 'fine', notnow: 'fine', cool: 'fine', okay: 'fine',
  customers: 'customers', customer: 'customers', new: 'customers', quiet: 'customers', winback: 'customers',
  yes: 'yes', y: 'yes', link: 'yes', setup: 'yes',
  who: 'who',
  how: 'how', number: 'how',
  price: 'price', cost: 'price', much: 'price',
  no: 'no', stop: 'no', later: 'no',
  nudge: 'nudge', remind: 'nudge', checkin: 'nudge',
};
export const parseReplyKey = (w: string | undefined): ReplyKey | null => (w ? ALIASES[w.toLowerCase()] ?? null : null);

export const REPLY_MENU = [
  'REPLY 3 1: they chose 1 (profit)',
  'REPLY 3 2: they chose 2 (customers who owe)',
  'REPLY 3 both: they answered "1 and 2"',
  'REPLY 3 fine: they said all is well or not now (a warm goodbye with a free-receipt offer, no check-in, NOT opted out)',
  'REPLY 3 customers: they answered the OLD question ("getting new customers"), or want better or returning customers',
  'REPLY 3 yes: they want the setup link',
  'REPLY 3 who: "who is this?"',
  'REPLY 3 how: "how did you get my number?"',
  'REPLY 3 price: "how much?"',
  'REPLY 3 no: not interested (also stops all messages to them)',
  'REPLY 3 nudge: the one gentle check-in for someone who answered but has not signed up',
];

/** Answers after which we wait: they have not signed up, so ONE gentle check-in (with the link again) comes back in the drop two days later. (After "how did you get my number" we do not nudge.) */
export const NUDGE_AFTER: ReadonlySet<ReplyKey> = new Set(['1', '2', 'both', 'customers', 'who', 'price']);
export const NUDGE_DAYS = 2;

const naira = (n: number) => `N${n.toLocaleString('en-NG')}`;

/** The tagged setup link for ONE lead: "#outreach" counts the channel, and the lead's code lets us match the signup to this shop even if they sign up from a different number. */
export function setupLinkFor(lead: Pick<Lead, 'code'>, botNumber: string | null, key: ReplyKey = 'yes'): string | null {
  if (!botNumber) return null;
  const opener = key === '2' ? 'Help me track who owes me ' : key === '1' || key === 'both' ? 'Help me see what I really made ' : key === 'customers' ? 'Remind my quiet customers ' : key === 'fine' ? 'Make a receipt for my customer ' : 'Hi ';      // the opener picks the first task they land on (debts / what you really made / the general start)
  return sourceLink(botNumber, 'outreach', `${opener}#outreach ${lead.code}`);
}

export function replyText(key: ReplyKey, lead: Lead, botNumber: string | null): string {
  const name = displayName(lead.business_name);
  /** The ending of an answer: the link goes in the SAME message (they already answered our question), so there is no extra round trip. */
  const tryIt = (k: ReplyKey) => { const link = setupLinkFor(lead, botNumber, k); return link ? `Takes 2 minutes, free for ${TRIAL_DAYS} days: ${link}` : `Reply YES and I will send you the 2-minute setup link. It is free for ${TRIAL_DAYS} days.`; };
  const starter = PRICES_NGN.starter_5k;
  switch (key) {
    case '1': return `Thank you ${name}! That is a real headache: money comes in and you cannot tell what is left. Try this now: send Unbarmore one sale and one expense from today, like "sold 2 bags 30k, bought fuel 4k". It tells you what you actually made. ${tryIt('1')}`;
    case 'both': return `Thank you ${name}! Money you cannot see and customers who owe you usually go together. Unbarmore handles both in one chat. Try this now: send one sale and one expense from today, like "sold 2 bags 30k, bought fuel 4k", then tell it who owes you, like "Ngozi owes me 15k for the lace". It shows what you actually made and keeps the list of who owes, with a polite reminder you can forward. ${tryIt('both')}`;
    case 'fine': { const link = setupLinkFor(lead, botNumber, 'fine'); return `Glad to hear it, ${name}! If you ever want a clean, professional receipt or invoice to send a customer, Unbarmore makes it for you, free: just tell Unbarmore the sale${link ? ` here: ${link}` : ''}. No pressure, and have a great week.`; }
    case 'customers': return `Thank you ${name}! Better customers start with looking after the ones you already have. Try this: tell Unbarmore a few customers who stopped buying, like "add my customers: Femi 08031234567, Kalu 08051234567". It writes the message to bring each one back, ready for you to send. ${tryIt('customers')}`;
    case '2': return `Thank you ${name}! Chasing money is stressful, and it is awkward to keep asking. Try this: tell Unbarmore who owes you, like "Ngozi owes me 15k for the lace". It keeps the list and writes a polite reminder you can forward. ${tryIt('2')}`;
    case 'yes': {
      const link = setupLinkFor(lead, botNumber);
      return link ? `Here it is: ${link} Just send that message and Unbarmore will guide you from there.` : 'Here it is. (The setup link is not available: WHATSAPP_DISPLAY_NUMBER is not set.)';
    }
    case 'who': return 'Sorry for the surprise! I am from Unbarmore. We make a WhatsApp assistant that helps small businesses track sales and profit, chase payments and make flyers. I found your business on Google Maps. If you would rather not hear from me, just say STOP.';
    case 'how': return 'I found your business listing on Google Maps. I am sorry if this was unwelcome. Reply STOP and I will not message you again.';
    case 'price': return `It is free for ${TRIAL_DAYS} days. After that Starter is ${naira(starter.monthly)} a month, or ${naira(starter.annual)} a year (two months free). Try it with one real sale or one customer who owes you. ${tryIt('yes')}`;
    case 'no': return 'No problem, thank you for your time. I will not message you again.';
    case 'nudge': { const link = setupLinkFor(lead, botNumber); return `Hi ${name}, just checking in. Did you get a chance to try Unbarmore?${link ? ` Here is the link again: ${link}` : ''} It is free for ${TRIAL_DAYS} days. ${OPT_OUT_LINE}`; }
  }
}

/** The link the founder TAPS to send an answer: a short address on our own server (/o/<code>/<answer>), never the long encoded WhatsApp address, which looks like a scam link. That long one is only the backup when no real server address is set. */
export const tapLink = (lead: Pick<Lead, 'phone_e164' | 'code'>, key: ReplyKey, text: string, linkBase: string | null): string => (linkBase ? `${linkBase}/o/${lead.code}/${key}` : chatLink(lead, text));

/** One tap: opens WhatsApp on this lead with the answer already typed. */
export const chatLink = (lead: Pick<Lead, 'phone_e164'>, text: string) => `https://wa.me/${lead.phone_e164}?text=${encodeURIComponent(text)}`;
