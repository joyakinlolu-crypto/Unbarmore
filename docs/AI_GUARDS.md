# The AI safety rule: never lose what the owner said without telling them

**Why it exists.** A typed price list with costs and carton prices came back as three prices only: every cost and three lines were dropped, and the card looked complete. If an AI can drop something once, it can drop something anywhere an AI turns words into records.

## The rule (for every feature, now and later)
1. **A card first.** The owner sees what the AI understood and nothing is saved before Confirm.
2. **Nothing dropped silently.** Every amount (or phone number) in the owner's message must be in the entries on the card, or be NAMED on the card as "in your message but NOT in the entries below". This is deterministic code (`src/lib/priceListCoverage.ts`), not the AI checking itself.
3. **Every AI intent declares how it keeps the rule** in `src/lib/aiGuards.ts`. `src/tests/aiGuards.test.ts` FAILS if an intent exists with no entry, so a new AI feature cannot ship without answering "how could this lose something silently, and how do we show it?".
4. **Every `coverage` intent has a drill**: a test (`// DRILL: INTENT`) that makes the AI drop something and checks the owner is told.
5. **We measure it.** Counters per kind (`GUARD STATS`, admin only; counts only, no message content): lists checked, lists warned. About 15% warned for one kind means the AI is dropping things there and its instructions need work.

## What is guarded today
| AI reads | Safety net |
|---|---|
| Sales, expenses, restocks, customer payments (text or voice) | Every amount in the message is in an entry (total, unit price, paid or balance) or named. Only for messages with two or more amounts. |
| Old debts | Every amount is on a line or named. |
| Product prices, costs, stock | A cost the AI left out is matched back when the line is unambiguous; unread lines are named. |
| Customer lists | Every phone number is saved with a name or named. |
| Photo of a price list | Line-by-line review; lines the reader was unsure of are held (see CATALOGUE_PILOT.md). |

## What counts as money (and what does not)
`4k`, `₦15,000`, `#9000`, `1.5m`, `2,417`, bare numbers of 3 to 8 digits. NOT money: counts and sizes (`3 Lit`, `12 pieces`, `500ml`), phone numbers (9+ digits), a year next to a month (`12 March 2026`), dates (`28/11`). A bare `2000` is treated as a price.

## Known limits
- It checks amounts and phone numbers. It cannot tell that the AI chose the WRONG item for an amount that is present.
- An amount the owner mentioned that is not meant to be saved (for example "I still have 200k in the shop") produces a harmless "Check this" note. The warned rate in `GUARD STATS` shows whether that noise is too high.
- Cartons are still not a unit: a carton is its own product.

## To add a new AI feature
1. Add the intent's entry to `AI_INTENT_GUARDS` (kind and reason).
2. If it turns words into a list of records: use `unaccountedAmounts` / `unaccountedPhones` + `coverageWarning`, show the warning ABOVE the buttons, call `trackGuard`, and add a `// DRILL: INTENT` test.
