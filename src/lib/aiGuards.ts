/**
 * THE RULE: whenever an AI turns the owner's words into records, a person must see a card first (nothing saved before Confirm), AND anything in the message
 * that did not make it onto the card must be named, never dropped silently. This table is where every AI intent declares how it keeps that promise.
 * A test fails if an intent exists that is not listed here, so adding a new AI feature forces the question "how can it lose something silently, and how do we show it?".
 *
 *   coverage    = the message's amounts / phone numbers are compared with the entries and any that are missing are named on the card (lib/priceListCoverage.ts).
 *                 Each must have a drill in tests/aiGuards.test.ts that simulates the AI dropping a line.
 *   single      = one fact at a time (one phone number, one question); it is shown back and nothing can be "left out" of a list.
 *   no-records  = the intent produces words or an answer, not records (a reply, a script, a report).
 *   own-checks  = reads an image; its own field-level checks apply (documented in the reason).
 */
export type GuardKind = 'coverage' | 'single' | 'no-records' | 'own-checks';
export const AI_INTENT_GUARDS: Record<string, { kind: GuardKind; why: string }> = {
  LOG_TRANSACTION: { kind: 'coverage', why: 'Sales, expenses, restocks and customer payments: every amount in the message must be in an entry or named.' },
  RECORD_DEBTS: { kind: 'coverage', why: 'Old debts in a list: every amount must be on a line or named.' },
  SET_PRODUCTS: { kind: 'coverage', why: 'Product prices, costs and stock: costs the AI left out are matched back; unread lines are named.' },
  RECORD_CLIENTS: { kind: 'coverage', why: 'Customer lists: every phone number written must be saved with a name or named.' },
  UPDATE_CUSTOMER: { kind: 'single', why: 'One name and one phone number, shown back; there is no list to lose a line from.' },
  RECORD_INQUIRY: { kind: 'single', why: 'One price inquiry (a person, an item); shown back.' },
  UNCLEAR_FORWARD: { kind: 'single', why: 'A forwarded message the AI could not classify; nothing is recorded from it.' },
  CUSTOMER_OUTREACH: { kind: 'no-records', why: 'Drafts messages for the owner to send; records nothing.' },
  VERIFY_BANK_ALERT: { kind: 'own-checks', why: 'One transfer screenshot: the amount, sender and reference are shown and checked for tampering and reuse.' },
  DRAFT_SALES_REPLY: { kind: 'no-records', why: 'Writes reply options; records nothing.' },
  CREATE_VIDEO_SCRIPT: { kind: 'no-records', why: 'Writes a script; the owner sees the product and price on the video before posting.' },
  QUERY_BUSINESS: { kind: 'no-records', why: 'Answers from the database; records nothing.' },
  CHASE_DEBTS: { kind: 'no-records', why: 'Builds reminder messages from saved debts; records nothing.' },
  CREATE_QUOTE: { kind: 'own-checks', why: 'A quote the owner sees as a PDF with every line and total before sending.' },
  TAB: { kind: 'own-checks', why: 'A room bill: every charge is read back with the running total, nothing reaches the money books until checkout, and checkout shows the whole bill and asks how it was paid first.' },
  SAVE_LOGO: { kind: 'no-records', why: 'Saves an image the owner sent.' },
  BUSINESS_ADVICE: { kind: 'no-records', why: 'Advice text; records nothing.' },
  HELP: { kind: 'no-records', why: 'Shows help and the command list; records nothing.' },
  UNDO_LAST: { kind: 'no-records', why: 'Reverses the last entry; nothing new is read.' },
  CORRECT_LAST: { kind: 'no-records', why: 'Points the owner to Undo; records nothing.' },
  NOT_SUPPORTED: { kind: 'no-records', why: 'A fixed honest reply.' },
  OFF_TOPIC: { kind: 'no-records', why: 'A fixed polite reply.' },
  ACKNOWLEDGE: { kind: 'no-records', why: 'A thank-you; records nothing.' },
};
