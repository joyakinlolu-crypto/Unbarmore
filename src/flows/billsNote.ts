import { fmtShort } from '../lib/billSchedule.js';
import { unrecordedInPeriod } from '../lib/billState.js';
import { ngn, watDateKey } from '../lib/money.js';
import { liveBills, loadStates } from './billData.js';

/**
 * MY BILLS part 3: a plain note under a profit figure when a bill fell due INSIDE the period shown and no payment for it is recorded.
 *   "⚠️ Profit may look higher than it is: Shop rent (₦600,000, due 1 Mar) is not recorded as paid."
 * It NEVER changes a number: profit is still only what was recorded. The wording says "not recorded", never "unpaid" (the shop may have paid by other means),
 * and a bill is only mentioned for the period that contains its due date: a yearly rent is silent for the other eleven months.
 * Returns no lines when there is nothing to say, when a bill is paused, or when the bill tables are not there yet (it must never break a report).
 */
export async function billsProfitNote(businessId: string, from: Date, to: Date): Promise<string[]> {
  try {
    const bills = (await liveBills(businessId)).filter((b) => b.status === 'active');
    if (!bills.length) return [];
    const states = await loadStates(businessId, bills);
    const fromDay = watDateKey(from), toDay = watDateKey(to), today = watDateKey();
    const items: string[] = [];
    for (const b of bills) {
      for (const o of unrecordedInPeriod({ ...b, expected_amount_ngn: b.expected_amount_ngn }, states.get(b.id) ?? new Map(), fromDay, toDay, today)) {
        items.push(o.paid > 0 ? `${b.name} (${ngn(o.paid)} of ${ngn(o.expected)} recorded, due ${fmtShort(o.due)})` : `${b.name} (${ngn(o.expected)}, due ${fmtShort(o.due)})`);
      }
    }
    if (!items.length) return [];
    const partOnly = items.every((i) => i.includes(' of '));
    const shown = items.slice(0, 3).join('; ');
    const more = items.length > 3 ? ` and ${items.length - 3} more` : '';
    return [`⚠️ Profit may look higher than it is: ${shown}${more} ${partOnly ? 'is only partly recorded' : items.length === 1 ? 'is not recorded as paid' : 'are not recorded as paid'}.`, 'Record a payment with _BILL PAID rent_, or _BILL SKIP rent_ if it was not due.'];
  } catch {
    return [];
  }
}
