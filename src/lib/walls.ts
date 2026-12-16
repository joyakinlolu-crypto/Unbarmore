/**
 * What a FREE shop is told when it hits a limit. Not "you reached your limit", but what that limit is costing THEM, in their own numbers.
 * Pure: the facts come in, the words come out (the caller reads the database). Only ever used for the free plan.
 */
import { liteKeepGoingLine } from './planOffer.js';
import { PLANS, PRICES_NGN } from '../config/plans.js';
import { ngn } from './money.js';

export interface WallFacts {
  /** People who owe money, and the total. */
  owedCount: number; owedTotal: number;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** The extra line about money owed. Only when there are more debts than the free plan writes reminders for: that is the part Starter adds. */
export function owedLine(f: WallFacts | null | undefined): string {
  const free = PLANS.free_limited.chaseDebtors;
  if (!f || f.owedCount <= free || f.owedTotal <= 0) return '';
  return `💬 Also: *${f.owedCount} ${plural(f.owedCount, 'person owes', 'people owe')} you ${ngn(f.owedTotal)}*. The free plan writes reminders for your ${free} biggest. Starter writes all ${f.owedCount}.`;
}

/** The message for a free shop that has used up `metric`. Falls back to null for any metric that has no personal version. */
export function freeWallText(metric: string, facts?: WallFacts | null): string | null {
  const starter = ngn(PRICES_NGN.starter_5k.monthly);
  switch (metric) {
    case 'tx_logged_this_month': {
      const cap = PLANS.free_limited.tx_logged_this_month;
      return [
        `You've used all ${cap} messages for this month (about ${Math.round(cap / 30)} a day).`,
        `Starter (${starter}/mo): *unlimited* logging, by text or voice note, so nothing you sell goes unrecorded.`,
        owedLine(facts),
        liteKeepGoingLine(),
      ].filter(Boolean).join('\n');
    }
    case 'pdf_receipts_used_this_month':
      return `You've used your ${PLANS.free_limited.pdf_receipts_used_this_month} free receipts this month. Starter (${starter}/mo): *unlimited* receipts, so every customer who asks for one gets it.${liteKeepGoingLine() ? `\n${liteKeepGoingLine()}` : ''}`;
    case 'ceo_reports_used_this_month':
      return `Your Sunday profit report is on Starter (${starter}/mo): what came in, what you spent, your profit once your costs are in, and who owes you, every week.`;
    default: return null;
  }
}
