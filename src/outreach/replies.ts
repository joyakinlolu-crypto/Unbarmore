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
/** 'both' = they chose 1 and 2; '13', '23' and '123' = the other combinations. */
export type ReplyKey = '1' | '2' | '3' | Content | 'both' | '13' | '23' | '123' | 'customers' | 'none' | 'fine' | 'yes' | 'who' | 'how' | 'price' | 'no' | 'nudge';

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
  both: 'both', '12': 'both', '13': '13', '23': '23', '123': '123', all: '123',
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
export const parseReplyKey = (w: string | undefined): ReplyKey | null => (w ? ALIASES[w.toLowerCase()] ?? comboKey(w) : null);

/** More than one number chosen: "1 and 2", "1 2", "1&2", "1,3", "2/3", "1+2+3". The order and repeats do not matter. null if the words are anything else. */
const COMBO = /^[1-3](?:\s*(?:,|&|\+|\/|-|and)?\s*[1-3])+$/i;
function comboKey(text: string): ReplyKey | null {
  const t = text.trim();
  if (!COMBO.test(t)) return null;
  const digits = [...new Set(t.match(/[1-3]/g) ?? [])].sort().join('');
  return digits === '12' ? 'both' : digits === '13' ? '13' : digits === '23' ? '23' : digits === '123' ? '123' : digits === '1' || digits === '2' || digits === '3' ? digits : null;
}
/** The answer at the END of a command, one word ("2", "prices", "both") or several ("1 and 2"). Returns the answer and how many words it took. */
export function answerAtEnd(words: string[]): { key: ReplyKey; used: number } | null {
  for (let n = Math.min(5, words.length); n >= 1; n--) {
    const tail = words.slice(words.length - n);
    const key = n === 1 ? parseReplyKey(tail[0]) : comboKey(tail.join(' '));
    if (key) return { key, used: n };
  }
  return null;
}
const COMBO_DIGITS: Partial<Record<ReplyKey, ('1' | '2' | '3')[]>> = { both: ['1', '2'], '13': ['1', '3'], '23': ['2', '3'], '123': ['1', '2', '3'] };
export const isComboKey = (k: ReplyKey): boolean => k in COMBO_DIGITS;
const CONTENTS: readonly Content[] = ['profit', 'debts', 'alert', 'prices', 'balance', 'asked', 'receipt'];
/** What this answer means as pains, for THIS lead (numbers mean different things by question): "1" → ['alert'], "both" → ['alert', 'prices'], "debts" → ['debts']. [] for yes / how / no and the like. */
export function painsFor(key: ReplyKey, lead: Pick<Lead, 'search_query' | 'category' | 'sequence_step' | 'last_contacted_at'>): Content[] {
  if (key === '1' || key === '2' || key === '3') return [contentFor(key, lead)];
  if (isComboKey(key)) return [...new Set(COMBO_DIGITS[key]!.map((d) => contentFor(d, lead)))];
  return (CONTENTS as readonly string[]).includes(key) ? [key as Content] : [];
}
export const PAIN_LABEL: Record<Content, string> = {
  alert: 'Fake transfer alerts', prices: 'Prices going up', debts: 'Customers who owe', balance: 'Balances not paid', asked: 'Asked the price, never came back',
  receipt: 'No proper receipt', profit: 'Not knowing the profit',
};

export const REPLY_MENU = [
  'REPLY 3 1 · REPLY 3 2 · REPLY 3 3: the number they chose (I use the question THIS shop was sent: for shops that sell all day it is 1 fake transfer alert, 2 prices rising, 3 customers who owe; for shops that work on orders it is 1 unpaid balances, 2 price asked and never came back, 3 no proper receipt)',
  'REPLY 3 alert · prices · debts · balance · asked · receipt · profit: pick the answer by name instead of by number',
  'REPLY 3 1 2 (or 1 and 2, 1 3, 2 3, all): they chose more than one: ONE reply that covers those, for the question THIS shop was sent',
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
export const NUDGE_AFTER: ReadonlySet<ReplyKey> = new Set(['1', '2', '3', 'profit', 'debts', 'alert', 'prices', 'balance', 'asked', 'receipt', 'both', '13', '23', '123', 'customers', 'who', 'price']);
export const NUDGE_DAYS = 2;

const naira = (n: number) => `N${n.toLocaleString('en-NG')}`;

/** The tagged setup link for ONE lead: "#outreach" counts the channel, and the lead's code lets us match the signup to this shop even if they sign up from a different number. */
export function setupLinkFor(lead: Pick<Lead, 'code' | 'search_query' | 'category' | 'sequence_step' | 'last_contacted_at'>, botNumber: string | null, keyIn: ReplyKey = 'yes'): string | null {
  if (!botNumber) return null;
  const first = isComboKey(keyIn) && questionVersion(lead) !== 'old' ? COMBO_DIGITS[keyIn]![0]! : null;      // "1 and 2": start them on the first thing they chose
  const key: ReplyKey = first ? contentFor(first, lead) : keyIn === '1' || keyIn === '2' || keyIn === '3' ? contentFor(keyIn, lead) : keyIn;
  const OPENER: Partial<Record<ReplyKey, string>> = {
    profit: 'Help me see what I really made ', both: 'Help me see what I really made ', debts: 'Help me track who owes me ', balance: 'Help me track who owes me ',
    alert: 'Help me check a transfer alert ', prices: 'Help me never sell too cheap ', asked: 'Remind me who asked my price ', receipt: 'Make a receipt for my customer ', fine: 'Make a receipt for my customer ',
    customers: 'Remind my quiet customers ',
  };
  return sourceLink(botNumber, 'outreach', `${OPENER[key] ?? 'Hi '}#outreach ${lead.code}`);      // the opener picks the first task they land on
}

/** For an answer with more than one number: ONE thing to try (the first one they chose, the same advice as its own answer below) and a short line for each other one. One ask, one example. */
const TRY: Record<Content, string> = {
  profit: 'send Unbarmore one sale and one expense from today, like "sold 2 bags 30k, bought fuel 4k". It tells you what you actually made.',
  alert: 'send Unbarmore a screenshot of a transfer alert. It looks for signs that something is wrong, and tells you when to confirm in your bank app first.',
  prices: 'tell Unbarmore what you have, what it cost and what you sell it for, like "I have 50 lace, cost 15k, selling 20k". It warns you when a new cost makes your price too low.',
  debts: 'tell Unbarmore who owes you, like "Ngozi owes me 15k for the lace". It keeps the list and writes a polite reminder you can forward.',
  balance: 'tell Unbarmore who still owes a balance, like "Ngozi owes me 20k for the gown". It keeps the list and writes a polite reminder you can forward.',
  asked: 'tell Unbarmore who asked your price, like "Chinedu asked for 2 gowns, I told him 30k each". It reminds you to follow up two days later.',
  receipt: 'tell Unbarmore a sale with the customer\'s name, like "Sold gown 40k to Ada", then tap Customer Receipt. It makes a clean PDF receipt for Ada.',
};
const ALSO: Record<Content, string> = {
  profit: 'It also shows what you really made.',
  alert: 'It can also check a transfer screenshot for you.',
  prices: 'It also warns you when a new cost makes your price too low.',
  debts: 'It also keeps the list of who owes you.',
  balance: 'It also keeps track of who still owes a balance.',
  asked: 'It also reminds you about people who asked your price.',
  receipt: 'It also makes clean receipts you can send on WhatsApp.',
};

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
    case '13': case '23': case '123': case 'both': {
      // The topics are the ones THIS shop was asked about. Only the old two-option question keeps the old "profit and who owes you" answer.
      if (questionVersion(lead) !== 'old') {
        const [first, ...more] = COMBO_DIGITS[key]!.map((d) => contentFor(d, lead));
        return `Thank you ${name}! Those ${more.length === 2 ? 'three' : 'two'} often come together. Start with this one: ${TRY[first!]} ${more.map((c) => ALSO[c]).join(' ')} ${tryIt(key)}`;
      }
      return `Thank you ${name}! Those two usually go together. To see it with your own numbers, send Unbarmore a sale, an expense and someone who owes you, like "sold 2 bags 30k, bought fuel 4k, Ngozi owes me 15k". It shows what you made and writes the reminder for Ngozi, ready to forward. ${tryIt('both')}`;
    }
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
