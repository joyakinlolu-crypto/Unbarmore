/**
 * "Does someone else sell for you?" Asked ONCE (again after 30 days if unanswered), only to an owner who has already recorded 5 sales, so the question
 * comes after the first value, not before it. Staff recording sales is what Growth is for; this finds the owners it matters to and says so in words
 * they care about (nothing goes unreported). Pure wording and rules here; reading the database is in flows/staffQuestion.ts.
 */
import { PRICES_NGN } from '../config/plans.js';
import { ngn } from './money.js';

export const STAFF_ASK_AFTER_SALES = 5;
export const STAFF_REASK_DAYS = 30;
export type StaffAnswer = 'yes' | 'solo';
export const isStaffAnswer = (v: unknown): v is StaffAnswer => v === 'yes' || v === 'solo';

/** Who is asked: an owner (not Growth, which already has staff numbers), not yet answered, with enough sales behind them. */
export function staffQuestionDue(f: { tier: string; hasStaff: string | null | undefined; confirmedSales: number }): boolean {
  if (f.tier === 'growth_15k') return false;
  if (isStaffAnswer(f.hasStaff)) return false;
  return f.confirmedSales >= STAFF_ASK_AFTER_SALES;
}

export const staffQuestionLines = (businessName: string): string[] => [
  `👥 *One quick question, ${businessName}:* does anyone else sell for you, like an attendant or a family member?`,
  'If yes, I can report every sale they record straight to you, so nothing goes missing.',
];

/** What the owner is told after answering. `growth` = already on Growth (nothing to sell, just how to add people). */
export function staffAnswerLines(answer: StaffAnswer, growth: boolean): string[] {
  if (answer === 'solo') return ['👍 Got it, just you. If someone starts selling for you later, send *STAFF* and I will show you how.'];
  if (growth) return ['👥 You are on *Growth*, so add each person like this:', '*ADD STAFF 0803 123 4567 Ngozi*', 'Every sale they record is reported to you, and you get a nightly summary of their activity.'];
  return [
    '👥 That is exactly what *Growth* is for.',
    `For ${ngn(PRICES_NGN.growth_15k.monthly)}/month, up to 10 people can record sales from their own WhatsApp. *Every sale they record is reported to you*, with a nightly summary of what they did, so you always know.`,
    'They cannot see your profit, your debts or your customers\' balances: that stays with you.',
  ];
}

/** The same words for the STAFF command (no answer to save). */
export const staffInfoLines = (growth: boolean): string[] => staffAnswerLines('yes', growth);
