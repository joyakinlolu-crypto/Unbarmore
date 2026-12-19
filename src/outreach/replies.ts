import { PRICES_NGN, TRIAL_DAYS } from '../config/plans.js';
import { sourceLink } from '../lib/source.js';
import { displayName, OPT_OUT_LINE, questionKind } from './scripts.js';
import type { Lead } from './types.js';

/**
 * Copy-ready answers for the founder to send to a lead who replied, and the setup link that carries the lead's own code.
 * PLAIN TEXT ONLY: no emoji and no naira sign. Some phones turn those into "?" boxes on the way into WhatsApp, so prices are written "N10,000".
 * Everything said here is true today; nothing invents a customer story, a result or a deadline. Pure.
 */
export type Content = 'profit' | 'debts' | 'alert' | 'prices' | 'balance' | 'asked' | 'receipt';
export type ReplyKey = '1' | '2' | '3' | Content | 'both' | 'customers' | 'none' | 'fine' | 'yes' | 'who' | 'how' | 'price' | 'no' | 'nudge';

/**
 * Which first question a lead was sent decides what "1", "2" and "3" mean. Leads messaged BEFORE the three-pains question (profit / customers who owe) keep their old
 * meaning; the date it began is OUTREACH_QUESTION_FROM (default 2026-12-16). From then on a shop is asked the daily troubles (transfer alert, prices rising, debts), or, for
 * shops that work on orders, balances, price questions and receipts.
 */
export const questionFromIso = (e: Record<string, string | undefined> = process.env): string => {
  const raw = (e.OUTREACH_QUESTION_FROM ?? '').trim();
  return new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00+01:00` : '2026-12-16T00:00:00+01:00').toISOString();
};
export const questionVersion = (lead: Pick<Lead, 'sequence_step' | 'last_contacted_at'>, from: string = questionFromIso()): 'old' | 'three' => ((lead.sequence_step ?? 0) >= 1 && !!lead.last_contacted_at && lead.last_contacted_at < from ? 'old' : 'three');
/** What the number they replied means for THIS lead. */
export function contentFor(key: '1' | '2' | '3', lead: Pick<Lead, 'search_query' | 'category' | 'sequence_step' | 'last_contacted_at'>): Content {
  if (questionVersion(lead) === 'old') return key === '1' ? 'profit' : 'debts';
  return (questionKind(lead) === 'orders' ? (['balance', 'asked', 'receipt'] as const) : (['alert', 'prices', 'debts'] as const))[Number(key) - 1]!;
}

const ALIASES: Record<string, ReplyKey> = {
  '1': '1', '2': '2', '3': '3',
  profit: 'profit', owe: 'debts', owed: 'debts', debt: 'debts', debts: 'debts',
  alert: 'alert', alerts: 'alert', fake: 'alert', prices: 'prices', inflation: 'prices', balance: 'balance', asked: 'asked', inquiry: 'asked', receipt: 'receipt', invoice: 'receipt',
  both: 'both', all: 'both', '12': 'both',
  fine: 'fine', notnow: 'fine', cool: 'fine', okay: 'fine',
  none: 'none', neither: 'none', nothing: 'none',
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
  'REPLY 3 1 · REPLY 3 2 · REPLY 3 3: the number they chose (I use the question THIS shop was sent: for shops that sell all day it is 1 fake transfer alert, 2 prices rising, 3 customers who owe; for shops that work on orders it is 1 unpaid balances, 2 price asked and never came back, 3 no proper receipt)',
  'REPLY 3 alert · prices · debts · balance · asked · receipt · profit: pick the answer by name instead of by number',
  'REPLY 3 both: they answered "1 and 2"',
  'REPLY 3 none: they said NONE of the three troubles (not lost: I ask what really takes their time or money, and answer honestly whether Unbarmore can help)',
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
export const NUDGE_AFTER: ReadonlySet<ReplyKey> = new Set(['1', '2', '3', 'profit', 'debts', 'alert', 'prices', 'balance', 'asked', 'receipt', 'both', 'customers', 'who', 'price']);
export const NUDGE_DAYS = 2;

const naira = (n: number) => `N${n.toLocaleString('en-NG')}`;

/** The tagged setup link for ONE lead: "#outreach" counts the channel, and the lead's code lets us match the signup to this shop even if they sign up from a different number. */
export function setupLinkFor(lead: Pick<Lead, 'code' | 'search_query' | 'category' | 'sequence_step' | 'last_contacted_at'>, botNumber: string | null, keyIn: ReplyKey = 'yes'): string | null {
  if (!botNumber) return null;
  const key: ReplyKey = keyIn === '1' || keyIn === '2' || keyIn === '3' ? contentFor(keyIn, lead) : keyIn;
  const OPENER: Partial<Record<ReplyKey, string>> = {
    profit: 'Help me see what I really made ', both: 'Help me see what I really made ', debts: 'Help me track who owes me ', balance: 'Help me track who owes me ',
    alert: 'Help me check a transfer alert ', prices: 'Help me never sell too cheap ', asked: 'Remind me who asked my price ', receipt: 'Make a receipt for my customer ', fine: 'Make a receipt for my customer ',
    customers: 'Remind my quiet customers ',
  };
  return sourceLink(botNumber, 'outreach', `${OPENER[key] ?? 'Hi '}#outreach ${lead.code}`);      // the opener picks the first task they land on
}

export function replyText(key: ReplyKey, lead: Lead, botNumber: string | null): string {
  const name = displayName(lead.business_name);
  /** The ending of an answer: the link goes in the SAME message (they already answered our question), so there is no extra round trip. */
  const tryIt = (k: ReplyKey) => { const link = setupLinkFor(lead, botNumber, k); return link ? `Takes 2 minutes, free for ${TRIAL_DAYS} days: ${link}` : `Reply YES and I will send you the 2-minute setup link. It is free for ${TRIAL_DAYS} days.`; };
  const starter = PRICES_NGN.starter_5k;
  switch (key) {
    case '1': case '2': case '3': return replyText(contentFor(key, lead), lead, botNumber);
    case 'profit': return `Thank you ${name}! That is a real headache: money comes in and you cannot tell what is left. Try this now: send Unbarmore one sale and one expense from today, like "sold 2 bags 30k, bought fuel 4k". It tells you what you actually made. ${tryIt('profit')}`;
    case 'alert': return `Thank you ${name}! That one is stressful. Try this: send Unbarmore a photo or screenshot of a transfer alert. It looks for signs that something is wrong, and tells you plainly when to confirm in your bank app first. ${tryIt('alert')}`;
    case 'prices': return `Thank you ${name}! That one eats your profit quietly. Try this: tell Unbarmore what you have, what it cost and what you sell it for, like "I have 50 lace, cost 15k, selling 20k". When you buy at a new price, it warns you if your selling price is now too low. ${tryIt('prices')}`;
    case 'balance': return `Thank you ${name}! A balance that is never paid is stressful, and it is awkward to keep asking. Try this: tell Unbarmore who still owes a balance, like "Ngozi owes me 20k for the gown". It keeps the list and writes a polite reminder you can forward. ${tryIt('balance')}`;
    case 'asked': return `Thank you ${name}! It is hard to remember who asked. Try this: tell Unbarmore who asked, like "Chinedu asked for 3 bags of rice, I told him 30k each". It reminds you to follow up two days later, then again. ${tryIt('asked')}`;
    case 'receipt': return `Thank you ${name}! Try this: tell Unbarmore a sale with the customer's name, like "Sold gown 40k to Ada", then tap Customer Receipt. It makes a clean PDF receipt you can send to Ada on WhatsApp. ${tryIt('receipt')}`;
    case 'both': return `Thank you ${name}! Those two usually go together. To see it with your own numbers, send Unbarmore a sale, an expense and someone who owes you, like "sold 2 bags 30k, bought fuel 4k, Ngozi owes me 15k". It shows what you made and writes the reminder for Ngozi, ready to forward. ${tryIt('both')}`;
    case 'none': return `Thank you ${name}! Good to hear. Out of curiosity, what is the one thing in your business that takes the most time or money every week? Tell me, and I will tell you honestly whether Unbarmore can help. If it cannot, no problem at all.`;
    case 'fine': { const link = setupLinkFor(lead, botNumber, 'fine'); return `Glad to hear it, ${name}! If you ever want a clean, professional receipt or invoice to send a customer, Unbarmore makes it for you, free: just tell Unbarmore the sale${link ? ` here: ${link}` : ''}. No pressure, and have a great week.`; }
    case 'customers': return `Thank you ${name}! Better customers start with looking after the ones you already have. Try this: tell Unbarmore a few customers who stopped buying, like "add my customers: Femi 08031234567, Kalu 08051234567". It writes the message to bring each one back, ready for you to send. ${tryIt('customers')}`;
    case 'debts': return `Thank you ${name}! Chasing money is stressful, and it is awkward to keep asking. Try this: tell Unbarmore who owes you, like "Ngozi owes me 15k for the lace". It keeps the list and writes a polite reminder you can forward. ${tryIt('debts')}`;
    case 'yes': {
      const link = setupLinkFor(lead, botNumber);
      return link ? `Here it is: ${link} Just send that message and Unbarmore will guide you from there.` : 'Here it is. (The setup link is not available: WHATSAPP_DISPLAY_NUMBER is not set.)';
    }
    case 'who': return 'Sorry for the surprise! I am from Unbarmore. We make a WhatsApp assistant that helps small businesses track sales and profit, collect what customers owe you and make flyers. I found your business on Google Maps. If you would rather not hear from me, just say STOP.';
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
