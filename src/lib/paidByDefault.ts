import type { TxnLine } from '../services/geminiBrain.js';

/**
 * A sale nobody said was on credit is a paid sale. The model sometimes returns "paid 0" for a plain "I sold 4 yards for 20k",
 * which would book a phantom debt and ask the owner for a customer name. Code decides, not the model: money is only left
 * unpaid when the owner's own words talk about owing, balance, credit or paying later.
 */
const OWING_WORDS = /\b(owe[sd]?|owing|debt|debtor|balance|remaining|remainder|credit|unpaid|not paid|yet to pay|to pay|will pay|pay later|pay back|pays? tomorrow|bring(?:s)? (?:the )?money|part(?:ial)? pay(?:ment)?|deposit|dey owe|go pay|never pay|never paid)\b/i;

export function mentionsOwing(spoken: string): boolean { return OWING_WORDS.test(spoken ?? ''); }

export function paidByDefault(lines: TxnLine[], spoken: string): TxnLine[] {
  if (mentionsOwing(spoken)) return lines;
  return lines.map((l) => (
    l.type === 'sale' && l.amount_ngn > 0 && !(l.amount_paid_ngn > 0) && l.payment_method !== 'credit'
      ? { ...l, amount_paid_ngn: l.amount_ngn }
      : l
  ));
}
