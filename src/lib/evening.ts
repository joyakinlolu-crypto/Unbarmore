/**
 * The 9 PM money check, in plain words. The old one said "Sales ₦6,000,000 · Profit up to ₦6,000,000" for a day when only ₦500,000 came in: it counted
 * the whole price of a sale as if it was in the owner's hand. This keeps three things apart, and says each in a short sentence:
 *   SOLD (the price of what was sold) · PAID (money that actually arrived) · OWED (the part of today's sales nobody has paid yet).
 * Pure: facts in, lines out.
 */
import { ngn } from './money.js';
import { MISSING_COSTS_SENTENCE, MONEY_IN_OUT_LABEL, NOT_A_BALANCE } from './profit.js';
import { computeSetAside, splitToString, type Split } from './setAside.js';

export interface EveningFacts {
  shop: string;
  /** What was sold today (the price, paid or not). */
  sold: number;
  /** Money received today, from today's sales AND from old debts people paid. */
  received: number;
  /** Of that, money from old debts. */
  oldDebtsPaid: number;
  spent: number;
  /** Profit on today's sales. null = not known (some goods have no cost price yet) or cash basis. */
  profit: number | null;
  /** True profit is at most `profit` because some goods have no cost price. */
  costsMissing: boolean;
  /** A few sales have no cost price (10% or less): the profit shown is "up to", and nothing is suggested to put aside from it. */
  profitIsUpperBound?: boolean;
  /** The bottom of the range when `profitIsUpperBound`: profit minus the value of sales that have no cost price. */
  profitLow?: number;
  /** 'true' = cost-based profit; 'cash' = old database without costs: show "cash left" instead. */
  basis: 'true' | 'cash';
  split: Split;
  entriesWaiting: number;
  /** More than one waiting batch. */
  manyWaiting: boolean;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** What today's sales still owe: the sold price minus what arrived FOR those sales (old debts paid today are not part of it). */
export const owedFromToday = (f: Pick<EveningFacts, 'sold' | 'received' | 'oldDebtsPaid'>): number =>
  Math.max(0, Math.round(f.sold - (f.received - f.oldDebtsPaid)));

export function eveningLines(f: EveningFacts): string[] {
  const owed = owedFromToday(f);
  const fromToday = Math.max(0, f.received - f.oldDebtsPaid);
  const out: string[] = [
    `🌙 *${f.shop}: today's money*`,
    `💰 Sold today: *${ngn(f.sold)}*`,
    `✅ Money you received: *${ngn(f.received)}*${f.oldDebtsPaid > 0 ? ` (${ngn(f.oldDebtsPaid)} of it was an old debt paid)` : ''}`,
  ];
  if (owed > 0) out.push(`⏳ Still owed to you from today: *${ngn(owed)}*`);
  out.push(`💸 You spent: ${ngn(f.spent)}`);

  // Profit. Only ever a promise of money when the money has come in.
  if (f.basis === 'cash') {
    out.push(`📈 ${MONEY_IN_OUT_LABEL} today: *${ngn(f.received - f.spent)}*`, `_${NOT_A_BALANCE}_`);
  } else if (f.costsMissing || f.profit === null) {
    out.push(`📈 ${MISSING_COSTS_SENTENCE}`);
  } else {
    out.push(f.profitIsUpperBound && f.profitLow !== undefined ? `📈 Profit on today's sales: *up to ${ngn(f.profit)}* (between ${ngn(f.profitLow)} and ${ngn(f.profit)})` : `📈 Profit on today's sales: *${f.profitIsUpperBound ? 'up to ' : ''}${ngn(f.profit)}*`);
    if (owed > 0) out.push(`_Only ${ngn(fromToday)} of today's sales has come in. You get the rest of the profit when they pay._`);
  }

  // Put-aside: only from money that is really in hand.
  if (f.basis === 'true' && !f.costsMissing && !f.profitIsUpperBound && f.profit !== null && owed === 0 && fromToday >= f.profit) {
    const a = computeSetAside(f.profit, f.split);
    if (a) out.push('', `💼 *Before you sleep, put aside from today's ${ngn(f.profit)} profit:*`, `• Restock: *${ngn(a.restock)}*`, `• Rent and tax: *${ngn(a.reserve)}*`, `• You: *${ngn(a.pay)}*`, `_To change this: SET ASIDE ${splitToString(f.split)}. A saving habit, not tax advice._`);
  } else if (f.basis === 'true' && !f.costsMissing && !f.profitIsUpperBound && f.profit !== null && f.profit > 0 && owed > 0) {
    out.push('', '💼 Put money aside when the rest is paid, so you only save money you really have.');
  }

  if (f.entriesWaiting > 0) {
    out.push('', `⚠️ ${f.entriesWaiting} ${plural(f.entriesWaiting, 'entry is', 'entries are')} waiting. Tap ✅ *Confirm*. Until you do, ${plural(f.entriesWaiting, 'it is', 'they are')} not counted.`);
    if (f.manyWaiting) out.push('Confirm the latest one now. I will remind you about the rest tomorrow.');
  }
  out.push('', '💵 Count the cash in your drawer and send *COUNT* and the amount, like *COUNT 85000*. I will tell you if any is missing.');
  return out;
}
