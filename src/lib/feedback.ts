/**
 * The feedback questions. Rules, in the owner's favour: never more than TWO unprompted asks in a shop's first 60 days, never during the first week, always one tap
 * (the written answer is optional), and a typed FEEDBACK is always welcome. Pure: eligibility and wording only; flows/feedback.ts reads and writes.
 */
export type Ask = 'd7' | 'stuck' | 'd21';
export const D7_FROM_DAYS = 7, D21_FROM_DAYS = 21, ASK_UNTIL_DAYS = 60;
export const GOOD_USE_AT_LEAST = 3;                  // confirmed entries: below this a shop "has not started"

export const RATINGS = ['good', 'ok', 'bad'] as const; export type Rating = (typeof RATINGS)[number];
export const STUCK = ['time', 'how', 'fit'] as const; export type StuckReason = (typeof STUCK)[number];
export const PAY = ['voice', 'debts', 'videos', 'staff', 'invoices', 'nothing'] as const; export type PayReason = (typeof PAY)[number];
export const isRating = (v: unknown): v is Rating => (RATINGS as readonly unknown[]).includes(v);
export const isStuck = (v: unknown): v is StuckReason => (STUCK as readonly unknown[]).includes(v);
export const isPay = (v: unknown): v is PayReason => (PAY as readonly unknown[]).includes(v);

/** Which question (if any) a shop is due, from how old it is, whether it pays, and how much it has used the app. null = none. */
export function nextAsk(f: { ageDays: number; paid: boolean; confirmedEntries: number }): Ask | null {
  const d = f.ageDays;
  if (d < D7_FROM_DAYS || d >= ASK_UNTIL_DAYS) return null;
  if (d < D21_FROM_DAYS) return f.confirmedEntries >= GOOD_USE_AT_LEAST ? 'd7' : 'stuck';
  if (f.paid) return null;                                     // a paying shop was asked at day 7; the "what would make you pay" question is not for them
  return f.confirmedEntries >= 1 ? 'd21' : null;               // a shop that never started was already asked "what stopped you?"
}

export const RATING_LABEL: Record<Rating, string> = { good: '👍 Well', ok: '😐 Okay', bad: '👎 Not much' };
export const STUCK_LABEL: Record<StuckReason, string> = { time: '⏰ No time', how: '🤔 Not sure how', fit: '❌ Not for me' };
export const PAY_LABEL: Record<PayReason, string> = { voice: '🎙️ Voice notes', debts: '💬 Chasing debts', videos: '🎬 Videos', staff: '👥 Staff reporting', invoices: '🧾 Invoices and receipts', nothing: '🤷 Nothing yet' };

export const askLines = (ask: Ask, shop: string): string[] => ask === 'd7'
  ? [`🙏 *${shop}*, you have used Unbarmore for a week.`, 'How is it helping you so far? One tap is enough.']
  : ask === 'stuck'
    ? [`👋 *${shop}*, you have not recorded much yet. No problem.`, 'What is getting in the way? One tap is enough.']
    : [`🙏 *${shop}*, thank you for using Unbarmore.`, 'What one thing would make it worth paying for?'];

export const WHY_PROMPT = 'What is the one thing that would make it better for you? Send a voice note or type it. (Say *cancel* to skip.)';
export const THANKS = '🙏 Thank you. I sent this to the team, and we read every one.';

/** What the owner is told after a tap, and whether a written follow-up is asked for. */
export function ratingReply(r: Rating): { lines: string[]; askWhy: boolean } {
  return r === 'good'
    ? { lines: ['🎉 I am glad. Thank you!', 'If there is one thing we should add, send *FEEDBACK* and tell me any time.'], askWhy: false }
    : { lines: [r === 'ok' ? 'Thank you for being honest.' : 'I am sorry it has not helped much yet.', WHY_PROMPT], askWhy: true };
}
export function stuckReply(s: StuckReason): { lines: string[]; askWhy: boolean } {
  if (s === 'how') return { lines: ['No problem, it is easy. Just send me a *voice note* like this:', '_sold 2 bags of rice 30k cash_', 'I write it down and show you to confirm. Try one now.'], askWhy: false };
  if (s === 'time') return { lines: ['I understand. The quickest way is one voice note at the end of the day: everything you sold and spent. I do the rest.'], askWhy: false };
  return { lines: ['Thank you for saying so.', WHY_PROMPT], askWhy: true };
}
export function payReply(p: PayReason): { lines: string[]; askWhy: boolean } {
  return p === 'nothing'
    ? { lines: ['Thank you. That helps.', WHY_PROMPT], askWhy: true }
    : { lines: ['Thank you, noted. Send *PLANS* any time to see what is included.'], askWhy: false };
}

/** The message the ADMIN reads. Short, with enough to act on: who, which plan, how old, and the answer. */
export function adminLine(o: { shop: string; tier: string; ageDays: number; phoneTail: string; stage: string; answer: string }): string {
  return `📝 *Feedback* · ${o.stage}\n*${o.shop}* (${o.tier}, day ${o.ageDays}, …${o.phoneTail})\n${o.answer}`.slice(0, 900);
}
