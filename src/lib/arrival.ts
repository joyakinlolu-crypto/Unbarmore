/**
 * The very first message from a new person, usually from a tagged link:
 *   "Make a flyer for me #fb-flyer", "Track my debtors #fb-debt", "Remind my quiet customers #fb-quiet",
 *   "LCCI Member Test #lcci", "Show me how Unbarmore works #radio", a bare "RADIO", "Hi #friend".
 * Decides (1) which channel to record and (2) which first win to hand them. Pure.
 */
import { extractSource } from './source.js';
import { TRIAL_DAYS } from '../config/plans.js';

export type Hook = 'flyer' | 'debt' | 'quiet' | 'clarity' | 'receipt' | 'alert' | 'prices' | 'asked' | 'generic';
export interface Arrival { source: string | null; hook: Hook }

/**
 * A campaign tag can name its first win in plain words: #debt, #status-debt, #fb-flyer, #status-sales ... The tag is ALWAYS saved whole as the channel
 * (so "status-debt" and "status-sales" are counted separately); these words only choose which first win to hand over. Tags with no such word
 * (#lcci, #radio, #friend, #status, anything new or misspelled) simply get the one-tap choice. Pure.
 */
const TAG_HOOKS: [RegExp, Hook][] = [
  [/(^|[-_])(debt|debts|debtor|debtors|owe|owed|owing)([-_]|$)/, 'debt'],
  [/(^|[-_])(flyer|flyers|poster|posters|promo)([-_]|$)/, 'flyer'],
  [/(^|[-_])(quiet|winback|comeback|followup)([-_]|$)/, 'quiet'],
  [/(^|[-_])(sales|sale|profit|clarity|numbers)([-_]|$)/, 'clarity'],
  [/(^|[-_])(receipt|receipts|invoice|invoices)([-_]|$)/, 'receipt'],
];
export function hookFromTag(tag: string | null): Hook {
  if (!tag) return 'generic';
  for (const [re, hook] of TAG_HOOKS) if (re.test(tag.toLowerCase())) return hook;
  return 'generic';
}

export function parseArrival(text: string): Arrival {
  const t = text.trim();
  // The radio host says "type RADIO": no hashtag, but it must still be counted as the radio channel.
  const source = extractSource(t) ?? (/^radio[\s.!]*$/i.test(t) ? 'radio' : /^lcci(?:\s+(?:event|member|members|expo))?[\s.!]*$/i.test(t) ? 'lcci' : null);
  const plain = t.replace(/#[a-z0-9_-]+/gi, ' ').toLowerCase();
  // What the person WROTE decides first (as before); then the words in the campaign tag; otherwise the one-tap choice.
  const fromText: Hook =
    /\bflyer|\bposter\b/.test(plain) ? 'flyer'
    : /\bdebt|\bowe[sd]?\b|\bwho owes/.test(plain) ? 'debt'
    : /\bquiet\b|\bwin ?back\b|\bcome back\b/.test(plain) ? 'quiet'
    : /\bwhat i really made\b|\bmy profit\b/.test(plain) ? 'clarity'
    : /\breceipts?\b|\binvoices?\b/.test(plain) ? 'receipt'
    : /\btransfer alert|\bfake alert|\bcheck (?:an? )?alert/.test(plain) ? 'alert'
    : /\bnever sell too cheap|\bright price for my stock/.test(plain) ? 'prices'
    : /\bwho asked my price|\basked my price/.test(plain) ? 'asked'
    : 'generic';
  const hook: Hook = fromText !== 'generic' ? fromText : hookFromTag(source);
  return { source, hook };
}

/**
 * FIRST message from a brand-new person: what Unbarmore does in one sentence, the 14 free days, then ONE TAP (products, services or both; the buttons are added by the router).
 * About 500 characters, so the question is in view without "Read more". Nothing is typed before the first result. Pure.
 */
export function introLines(firstName: string | null, referralSaved: boolean, _questions: 2 | 3 | 4 = 3, source: string | null = null): string[] {
  // Short on purpose, and it ends with ONE TAP: WhatsApp folds a long first message behind "Read more", and nobody should have to type before they have seen a result.
  // What the shop sells (in words) and the business name are asked later, a few replies after the first win.
  return [
    `👋 Welcome to *Unbarmore*${firstName ? `, ${firstName}` : ''}! *${TRIAL_DAYS} days free*, no card.${referralSaved ? ' 🎁 Your friend\'s referral is saved.' : ''}`,
    ...(source === 'lcci' ? ['🏛️ Great to meet you at the *LCCI* event!'] : []),
    '',
    'I help you *keep more of the money your business makes*. Talk to me or send a voice note (English, Pidgin or Yoruba) and I record your sales and expenses, track who owes you, and write the reminders for you to review and send.',
    '',
    '*One tap to start:* do you sell *products*, offer *services*, or *both*?',
    '_Products_ = things you stock (lace, honey, phones). _Services_ = your work or time (braiding, repairs).',
  ];
}

/**
 * For someone who tapped a link from the founder's own message (source "outreach"): they were promised ONE small thing to try, so the welcome is two lines and the very
 * next message is that task (the questions about the shop come after their first result, as the business name already does). Pure.
 */
export function shortWelcomeLines(firstName: string | null, referralSaved: boolean): string[] {
  return [`👋 Welcome to *Unbarmore*${firstName ? `, ${firstName}` : ''}! You get *${TRIAL_DAYS} days free*, no card.${referralSaved ? ' 🎁 Your friend\'s referral is saved.' : ''}`, 'No long forms: let us do the one thing you came for. It takes about a minute.', ''];
}

/** Question 3: one tap, so nobody has to type. Tells us whether this business has stock (products), not (services), or both. */
export const kindQuestion = (): string[] => [
  '*Do you sell products, offer services, or both?*',
  'Tap one. _Products_ = things you stock (lace, honey, phones). _Services_ = your work or time (braiding, radio slots, repairs).',
];

/** Question 2. Free text, in their own words: nobody is forced into a category list. */
export const aboutQuestion = (name: string | null): string[] => [
  `${name ? `Nice, *${name}*! 🙌 ` : ''}*What do you sell or do?*`,
  'Say it your own way, e.g. _Ankara and lace_, _braiding and makeup_, _cakes and small chops_.',
];

/** Last onboarding step: ONE first win, matched to the link they came from (or to what they said they sell). Pure. */
export function firstWinLines(hook: Hook, name: string | null, about: string | null, kind: 'products' | 'services' | 'both' | null = null): string[] {
  const hi = `🎉 You're all set${name ? `, *${name}*` : ''}!${about ? ` I'll help your *${about}* business make more and lose less.` : ''}`;
  if (hook === 'debt') return [hi, '', '💸 *Let\'s get your debts on the record, now.* Send a voice note or type who owes you:', '_Femi owes me 14k, Kalu 28k, Mama Tunde 9k_', '', 'Then say *ASK FOR MONEY* and I write a polite reminder for each one. You review it and press send.', '', 'No debts to record right now? Just tell me your last sale instead, like _Sold 2 lace 40k_.'];
  if (hook === 'quiet') return [hi, '', '📞 *Let\'s bring quiet customers back, now.* Send me 3 customers who stopped buying, with their numbers:', '_add my customers: Femi 08031234567, Kalu 08051234567, Ada 08091234567_', '', 'Then say *WIN BACK* and I write a come-back message for each one. You tap send.', '', 'Not ready with names? Just tell me your last sale instead, like _Sold 2 lace 40k_.'];
  if (hook === 'flyer') return [hi, '', '🖼️ *Your first flyer, in about 30 seconds.* Send ONE product photo with this as the caption:', '_flyer Ankara gown 15k_', '', 'Got a debt on your mind instead? Just tell me: _Femi owes me 14k_.'];
  if (hook === 'alert') return [hi, '', '🛡️ *Let\'s check a transfer alert, now.* Send me a photo or screenshot of a bank transfer alert, one a customer showed you or any you have.', 'I look for signs that something is wrong, like an old transfer, an odd layout or a transfer ID already used, and I tell you plainly. A screenshot is not money, so always confirm the credit in your bank app before you release goods.', '', 'Prefer to log a sale first? Just tell me: _Sold 2 lace 40k_.'];
  if (hook === 'prices') return [hi, '', '📦 *Let\'s make sure you never sell too cheap.* Tell me what you have, what it cost you and what you sell it for:', '_I have 50 lace, cost 15k, selling 20k_', '', 'When you buy more at a new price, say _bought 10 lace 17k each_. I will warn you when your selling price is now too low, and offer to update it.'];
  if (hook === 'asked') return [hi, '', '📞 *Let\'s make sure a customer who asked your price does not go cold.* Tell me, the way you would tell a friend:', '_Chinedu asked for 3 bags of rice, I told him 30k each_', '', 'A name is optional. I remind you to follow up, two days later, then again. Send *INQUIRIES* any time to see who is waiting.'];
  if (hook === 'receipt') return [hi, '', '🧾 *Your first customer receipt, in about a minute.* Tell me a sale with the customer\'s name, like _Sold 2 lace 40k to Ada_. Tap *Confirm*, then tap *Customer Receipt*. I make a clean PDF receipt you can send to Ada on WhatsApp.', '', 'Does a customer still owe you a balance? Just say it: _Ada owes me 20k_, and I keep track.'];
  if (hook === 'clarity') return [hi, '', '📊 *Let\'s see what you really made, in about a minute.* Tell me your last sale, like ' + (kind === 'services' ? '_Did braids for Ada 15k_.' : '_Sold 2 lace 40k_.'), '', 'Then tell me what it cost you, like _lace costs me 25k_, and I will show your profit.', '', 'Someone owes you instead? Just say it: _Femi owes me 14k_.'];
  return [hi, '', '*What do you forget most in your business?* Pick one and I\'ll start helping you remember it. Not sure? Just tell me your last sale, like ' + (kind === 'products' ? '_Sold 2 lace 40k_.' : kind === 'services' ? '_Did braids for Ada 15k_.' : '_Sold 2 lace 40k_ or _Did braids for Ada 15k_.')];
}
