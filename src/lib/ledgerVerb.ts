/**
 * Is this message plainly somebody TELLING the bot about a sale, a purchase, a payment or an expense?
 *
 * Why it exists: after product photos the bot waits for the details of a video (or a flyer). Until now it took ANY text sent in the next 45 minutes as
 * those details, so "Sold 5 cases of 250ml honey at 7k each" became a product called "Sold cases of 250ml honey" at ₦7,000, a video was started, and the
 * owner got a video-allowance upsell instead of a sale confirmation. A message like this is a record to log, never a product description.
 *
 * Deliberately narrow, because a wrong YES drops a half-finished video and a wrong NO is the old behaviour:
 *  - past-tense ledger words at the start ("sold", "bought", "paid", "spent", "collected", "received", "restocked", "owes"), with or without "I/we"
 *  - "I sell / I buy / I pay / I spend" (present tense needs a subject, so "Sell your old phone 5k" is not caught) and Pidgin "I don sell / I don buy"
 *  - "paid / owes / owed" anywhere when the message also has a number ("Mama Tunde paid 5k")
 *  - "expense ..." at the start
 * Product captions stay captions: "Honey 250ml, 7k", "Soldier boots 12k", "Buy one get one free dress 8k", "Cord lace, 17,500 for 5 yards".
 */
const PAST = /^\s*(?:(?:i|we)\s+)?(?:(?:just|don|have|already)\s+)*(?:sold|bought|paid|spent|collected|received|restocked|owes?|owed|owing)(?![\w-])/i;
const PRESENT_WITH_SUBJECT = /^\s*(?:i|we)\s+(?:(?:don|just)\s+)*(?:sell|buy|pay|spend)(?![\w-])/i;
const EXPENSE = /^\s*expense(?![\w-])/i;
const PAID_WITH_NUMBER = /\b(?:paid|owes?|owed)\b/i;
const HAS_NUMBER = /\d/;

export function looksLikeLedgerEntry(raw: string | null | undefined): boolean {
  const t = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 300) return false;
  if (PAST.test(t) || PRESENT_WITH_SUBJECT.test(t) || EXPENSE.test(t)) return true;
  return PAID_WITH_NUMBER.test(t) && HAS_NUMBER.test(t);
}
