/**
 * The very first message from a new person, usually from a tagged link:
 *   "Make a flyer for me #fb-flyer", "Track my debtors #fb-debt", "Remind my quiet customers #fb-quiet",
 *   "LCCI Member Test #lcci", "Show me how Unbarmore works #radio", a bare "RADIO", "Hi #friend".
 * Decides (1) which channel to record and (2) which first win to hand them. Pure.
 */
import { extractSource } from './source.js';

export type Hook = 'flyer' | 'debt' | 'quiet' | 'generic';
export interface Arrival { source: string | null; hook: Hook }

export function parseArrival(text: string): Arrival {
  const t = text.trim();
  // The radio host says "type RADIO": no hashtag, but it must still be counted as the radio channel.
  const source = extractSource(t) ?? (/^radio[\s.!]*$/i.test(t) ? 'radio' : null);
  const plain = t.replace(/#[a-z0-9_-]+/gi, ' ').toLowerCase();
  const hook: Hook =
    /\bflyer|\bposter\b/.test(plain) || source === 'fb-flyer' ? 'flyer'
    : /\bdebt|\bowe[sd]?\b|\bwho owes/.test(plain) || source === 'fb-debt' ? 'debt'
    : /\bquiet\b|\bwin ?back\b|\bcome back\b/.test(plain) || source === 'fb-quiet' ? 'quiet'
    : 'generic';
  return { source, hook };
}

/** First reply for a brand-new shop: a welcome and ONE small thing to do, never a form. Result in about 30 seconds. */
export function instantWinLines(hook: Hook, firstName: string | null, referralSaved: boolean): string[] {
  const hi = `👋 Welcome to *Unbarmore*${firstName ? `, ${firstName}` : ''}! You have 14 days free, no card.${referralSaved ? ' 🎁 Your friend\'s referral is saved.' : ''}`;
  const tail = ['', '_Your business name? Tell me any time: "my business is Ada Fabrics". It shows on your flyers and receipts._'];
  if (hook === 'debt') return [hi, '', '💸 *Let\'s get your debts on the record, now.* Send a voice note or type who owes you:', '_Femi owes me 14k, Kalu 28k, Mama Tunde 9k_', '', 'Then say *CHASE* and I write a polite reminder for each one, ready to send.', ...tail];
  if (hook === 'quiet') return [hi, '', '📞 *Let\'s bring quiet customers back, now.* Send me 3 customers who stopped buying, with their numbers:', '_add my customers: Femi 08031234567, Kalu 08051234567, Ada 08091234567_', '', 'Then say *WIN BACK* and I write a come-back message for each one. You tap send.', ...tail];
  return [hi, '', '🖼️ *Your first flyer, in about 30 seconds.* Send ONE product photo with this as the caption:', '_flyer Ankara gown 15k_', '', 'Got a debt on your mind instead? Just tell me: _Femi owes me 14k_.', ...tail];
}
