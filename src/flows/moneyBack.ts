import { ledgerSummary, type Business } from '../db/supabase.js';
import { ngn } from '../lib/money.js';

/**
 * Two DIFFERENT things, never added together:
 *  - debtCollected: debt payments the OWNER RECORDED (confirmed `debt_repayment` entries). It is what the owner told us, not something we verified.
 *  - protectedMargin: an ESTIMATE from price updates (new price minus old price, times stock on hand). It is not cash and is never called money received.
 */
export interface MoneyBack { debtCollected: number; protectedMargin: number }

export async function moneyBack(b: Business): Promise<MoneyBack> {
  const s = await ledgerSummary(b.id, new Date('2000-01-01T00:00:00Z'), new Date(Date.now() + 86_400_000));
  return { debtCollected: s.debt_collected_ngn, protectedMargin: Number(b.total_value_recovered_ngn) };
}

/** The honest wording, in one place. The headline is recorded debt payments only; the estimate is its own, labelled line. */
export const DEBT_PAYMENTS_LABEL = 'Debt payments recorded';
export const MARGIN_ESTIMATE_LABEL = 'Estimated margin protected by your price updates';

/** Readable lines, or null when there is nothing to show yet. */
export function moneyBackLine(m: MoneyBack): string | null {
  const lines = [
    m.debtCollected > 0 ? `💰 *${DEBT_PAYMENTS_LABEL}: ${ngn(m.debtCollected)}* (all-time, as you recorded them)` : '',
    m.protectedMargin > 0 ? `🛡️ ${MARGIN_ESTIMATE_LABEL}: ${ngn(m.protectedMargin)} _(an estimate, not cash)_` : '',
  ].filter(Boolean);
  return lines.length ? lines.join('\n') : null;
}
