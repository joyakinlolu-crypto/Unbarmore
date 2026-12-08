/**
 * The inquiry notebook, pure parts: when to follow up, what to say, how to match a later sale, how to describe an inquiry. No database here.
 * Schedule: first follow-up 2 days after (or the day the owner said, "he will decide Friday"), a second 3 days later, then 5 days of silence and it is closed as
 * "no answer". Everything is shown inside messages the owner already receives (the morning note), so it costs no extra WhatsApp message.
 */
import { ngn } from './money.js';

export const FIRST_FOLLOW_UP_DAYS = 2, SECOND_FOLLOW_UP_DAYS = 3, CLOSE_AFTER_DAYS = 5, MAX_NUDGES = 2, MAX_OPEN = 100, MAX_FOLLOW_UP_AHEAD_DAYS = 30;

const DAY = 86_400_000;
export const addDaysYmd = (ymd: string, n: number): string => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (fromYmd: string, toYmd: string): number => Math.round((Date.parse(`${toYmd}T00:00:00Z`) - Date.parse(`${fromYmd}T00:00:00Z`)) / DAY);

export const customerKey = (name: string): string => name.replace(/\s+/g, ' ').trim().toLowerCase();

/** The day of the first follow-up: the day the owner named if it is sensible (tomorrow up to 30 days ahead), else 2 days after today. */
export function firstFollowUpOn(today: string, said?: string | null): string {
  if (said && /^\d{4}-\d{2}-\d{2}$/.test(said)) {
    const d = daysBetween(today, said);
    if (d >= 1 && d <= MAX_FOLLOW_UP_AHEAD_DAYS) return said;
  }
  return addDaysYmd(today, FIRST_FOLLOW_UP_DAYS);
}

/** What happens after the owner has been shown a follow-up: nudge 1 → another in 3 days; nudge 2 → 5 more days of silence, then it is closed. */
export const nextAfterNudge = (today: string, nudgesSentNow: number): string => addDaysYmd(today, nudgesSentNow >= MAX_NUDGES ? CLOSE_AFTER_DAYS : SECOND_FOLLOW_UP_DAYS);

export interface OpenInquiry { id: string; customer_name: string; customer_phone: string | null; item: string; quoted_ngn: number | null; created_at: string; next_follow_up_on: string | null; nudges_sent: number }

/** Due today or earlier, and still within its two nudges. A third visit is the closing check (handled by the caller: closed as "no answer"). */
export const isDue = (i: Pick<OpenInquiry, 'next_follow_up_on'>, today: string): boolean => !!i.next_follow_up_on && i.next_follow_up_on <= today;
export const isFinished = (i: Pick<OpenInquiry, 'nudges_sent'>): boolean => i.nudges_sent >= MAX_NUDGES;

/** "3 bags of rice (₦30,000)" / "lace" */
export const describeInquiry = (i: Pick<OpenInquiry, 'item' | 'quoted_ngn'>): string => `${i.item}${i.quoted_ngn ? ` (${ngn(i.quoted_ngn)})` : ''}`;

export const agoText = (createdIso: string, today: string): string => {
  const d = Math.max(0, daysBetween(createdIso.slice(0, 10), today));
  return d === 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
};

const first = (name: string) => name.trim().split(/\s+/)[0] ?? name;

/** The message the owner sends (tap-to-send, from their own WhatsApp). Polite, short, no pressure, and it never invents a deadline or a discount. */
export function nudgeText(o: { customer: string; item: string; quotedNgn: number | null; nudge: 1 | 2; business: string }): string {
  const price = o.quotedNgn ? ` at ${ngn(o.quotedNgn)}` : '';
  return o.nudge === 1
    ? `Good day ${first(o.customer)}, this is ${o.business}. I am checking if you are still interested in the ${o.item}${price}. I can keep it for you. Just let me know. Thank you.`
    : `Hello ${first(o.customer)}, ${o.business} here. The ${o.item}${price} is still available. If you would like me to reserve it for you, send me a message. Thank you.`;
}

/** A later sale to this person closes their inquiry: same name, or the same first name when one side gave only a first name. */
export function sameCustomer(a: string, b: string): boolean {
  const x = customerKey(a), y = customerKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const xs = x.split(' '), ys = y.split(' ');
  return xs[0] === ys[0] && (xs.length === 1 || ys.length === 1);
}

/** Does this typed command name this inquiry ("WON Chinedu")? Same matching as a sale. */
export const matchesName = (inquiryName: string, typed: string): boolean => sameCustomer(inquiryName, typed);

export const PROMPT_DAYS = [1, 3, 5];                       // Mon, Wed, Fri (Lagos weekday numbers)
export const eveningPromptLine = (lagosWeekday: number): string | null =>
  PROMPT_DAYS.includes(lagosWeekday) ? '🙋 *Did anyone ask your price today and not buy?* Send me a voice note with their names and what they asked, so you do not lose them.' : null;
