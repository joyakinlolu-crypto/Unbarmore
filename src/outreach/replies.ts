import { PRICES_NGN, TRIAL_DAYS } from '../config/plans.js';
import { sourceLink } from '../lib/source.js';
import { displayName } from './scripts.js';
import type { Lead } from './types.js';

/**
 * Copy-ready answers for the founder to send to a lead who replied, and the setup link that carries the lead's own code.
 * PLAIN TEXT ONLY: no emoji and no naira sign. Some phones turn those into "?" boxes on the way into WhatsApp, so prices are written "N10,000".
 * Everything said here is true today; nothing invents a customer story, a result or a deadline. Pure.
 */
export type ReplyKey = '1' | '2' | 'yes' | 'who' | 'how' | 'price' | 'no';

const ALIASES: Record<string, ReplyKey> = {
  '1': '1', profit: '1',
  '2': '2', owe: '2', owed: '2', debt: '2',
  yes: 'yes', y: 'yes', link: 'yes', setup: 'yes',
  who: 'who',
  how: 'how', number: 'how',
  price: 'price', cost: 'price', much: 'price',
  no: 'no', stop: 'no', later: 'no',
};
export const parseReplyKey = (w: string | undefined): ReplyKey | null => (w ? ALIASES[w.toLowerCase()] ?? null : null);

export const REPLY_MENU = [
  'REPLY 3 1: they chose 1 (profit)',
  'REPLY 3 2: they chose 2 (customers who owe)',
  'REPLY 3 yes: they want the setup link',
  'REPLY 3 who: "who is this?"',
  'REPLY 3 how: "how did you get my number?"',
  'REPLY 3 price: "how much?"',
  'REPLY 3 no: not interested (also stops all messages to them)',
];

const naira = (n: number) => `N${n.toLocaleString('en-NG')}`;

/** The tagged setup link for ONE lead: "#outreach" counts the channel, and the lead's code lets us match the signup to this shop even if they sign up from a different number. */
export function setupLinkFor(lead: Pick<Lead, 'code'>, botNumber: string | null, key: ReplyKey = 'yes'): string | null {
  if (!botNumber) return null;
  return sourceLink(botNumber, 'outreach', `${key === '2' ? 'Help me track who owes me ' : 'Hi '}#outreach ${lead.code}`);
}

export function replyText(key: ReplyKey, lead: Lead, botNumber: string | null): string {
  const name = displayName(lead.business_name);
  const trial = `You can try it free for ${TRIAL_DAYS} days.`;
  const starter = PRICES_NGN.starter_5k;
  switch (key) {
    case '1': return `Thank you ${name}! That is very common. Unbarmore helps: you send each sale and each expense on WhatsApp (a voice note works), and it tells you what you really made today and this week after expenses. Want the 2-minute setup link? ${trial}`;
    case '2': return `Thank you ${name}! That is very common. Unbarmore helps: you tell it who owes you (a voice note works), it keeps the list, and it gives you ready-to-send reminder messages for the ones who have not paid. Want the 2-minute setup link? ${trial}`;
    case 'yes': {
      const link = setupLinkFor(lead, botNumber);
      return link ? `Here it is: ${link} Just send that message and I will guide you from there.` : 'Here it is. (The setup link is not available: WHATSAPP_DISPLAY_NUMBER is not set.)';
    }
    case 'who': return 'Sorry for the surprise! I am from Unbarmore. We make a WhatsApp assistant that helps small businesses track sales and profit, chase payments and make flyers. I found your business on Google Maps. If you would rather not hear from me, just say STOP.';
    case 'how': return 'I found your business listing on Google Maps. I am sorry if this was unwelcome. Reply STOP and I will not message you again.';
    case 'price': return `It is free for ${TRIAL_DAYS} days. After that Starter is ${naira(starter.monthly)} a month, or ${naira(starter.annual)} a year (two months free).`;
    case 'no': return 'No problem, thank you for your time. I will not message you again.';
  }
}

/** One tap: opens WhatsApp on this lead with the answer already typed. */
export const chatLink = (lead: Pick<Lead, 'phone_e164'>, text: string) => `https://wa.me/${lead.phone_e164}?text=${encodeURIComponent(text)}`;
