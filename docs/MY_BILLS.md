# MY BILLS (recurring bills): design and status

Owner-facing name: **MY BILLS**. Slice A of the Recurring Expenses brief. Spreading a yearly bill across months is NOT part of this (Slice C, deferred, off by default).

## Principles (all enforced by tests)
- A bill is a **template** ("Shop rent, ₦600,000, every year, next due 1 March"). It is **never** money spent. Profit, cash and every report are unchanged by bills.
- Paying a bill (part 2) records an ordinary expense in the **existing** ledger, linked to the bill. There is no second expense ledger.
- Each bill is judged by **its own frequency and due date**. A yearly rent due in March is not "late" in January and not a reminder in July.
- Setting up, editing, pausing and stopping are **owner only** (`manage_bills`, absent from the staff allowlist). Recording a payment (part 2) will follow the existing staff-expense switch. No staff permission is broadened.
- Nothing is saved before the owner taps Confirm.

## Frequencies
weekly · monthly · quarterly · **half-yearly (every 6 months)** · yearly. Rent defaults to being read as whatever the owner says; yearly and half-yearly are first-class. Reminder days (part 2): yearly 60/30/7/0, half-yearly 30/7/0, quarterly 14/3/0, monthly 3/0, weekly 1/0.

## Commands (part 1, typed; owner only)
- `MY BILLS`: list, soonest first; paused last.
- `ADD BILL Shop rent 600k yearly 1 March` (also: `half-yearly`, `every 6 months`, `monthly 28th`, `weekly tomorrow`, `about 20k`, `until 28 Feb 2028`, `#50,000`, `1.5 million`).
- `EDIT BILL rent 700k` · `EDIT BILL rent DUE 1 April` · `EDIT BILL rent ENDS 28 Feb 2028` (or `ENDS NONE`) · `EDIT BILL rent NAME Shop 12 rent`.
- `PAUSE BILL rent` · `RESUME BILL rent` · `STOP BILL rent` (asks first).
- Voice notes are not understood for bills in part 1 (typed only).

## Data
Migration `039_my_bills.sql`: one table, `recurring_bills` (no change to any existing table). Rollback: `DROP TABLE IF EXISTS recurring_bills;`. NOT applied until the owner says "Run 039".

## What an owner can do (all parts)
| Say | What happens |
|---|---|
| `ADD BILL Shop rent 600k yearly 1 March` | Card with Confirm / Cancel. Saved only on Confirm. |
| `MY BILLS` | Each bill with its next due date, balance if part-paid, "overdue" only after its own date, and a "put aside about ₦50,000 a month" hint for yearly / half-yearly / quarterly bills. |
| (a morning reminder) | Buttons: **✅ Paid ₦600,000**, **Part paid** (or *Other amount* for an "about" bill), **Not this time**. |
| `BILL PAID rent` / `BILL PAID rent 300k` | Records ONE normal expense (all of the balance, or that amount). |
| `BILL DONE rent` | "That is all I will pay this time": closes a part-paid period. |
| `BILL SKIP rent` | Passes over this period (waived, or not paying). Nothing recorded. |
| (reminder: "I found a payment you recorded… Was that it?") **✅ That was it** | Counts the expense ALREADY in the ledger for the bill. No new expense. **↩️ Wrong one** undoes the link. |
| `EDIT BILL …`, `PAUSE/RESUME/STOP BILL …` | As in part 1. A new rent amount applies from the next period only. |

## How reminders work
Morning job (the existing 7 AM job: owner only, free 24-hour window, not if the owner said stop). After the main note, at most three bill messages. Each *stage* of each period is sent once, on the first morning the owner is reachable inside it, so a quiet day never loses a reminder: yearly 60 / 30 / 7 / 0 days before, half-yearly 30 / 7 / 0, quarterly 14 / 3 / 0, monthly 3 / 0, weekly 1 / 0; then daily for a week once late, weekly after that, and never after 28 days late. A lease with an end date asks "renew, new rent, or leaving?" 30 days before the end. Nothing is sent for paused or stopped bills, or outside the window (no paid template is ever used).

## The profit note (part 3)
One line under a profit figure: "⚠️ Profit may look higher than it is: Shop rent (₦600,000, due 1 Mar) is not recorded as paid." Shown where a period's profit is shown in WhatsApp text (a profit question, the 9 PM check-in, the Sunday report), only to the owner, only when a bill fell due INSIDE that period, had already come due, and has no recorded payment. It never changes a figure, never mentions a bill outside its due period (a yearly rent is silent for the other eleven months), says "not recorded" (not "unpaid"), and says "only partly recorded" for a part payment. Not added to the PDF statement or the web dashboard (separate surfaces, not changed).

## Data
- `039_my_bills.sql`: table `recurring_bills`.
- `040_my_bills_payments.sql`: table `recurring_occurrences`; ONE new nullable column on the existing `transactions` table (`recurring_occurrence_id`, NULL for every existing and ordinary row) with a small partial index; `recurring_bills.tracking_from`. Run 039 first, then 040.
- A payment IS an ordinary expense; the link only says which bill period it pays. What is owed is computed from CONFIRMED linked payments, so the ledger's own Undo reopens a bill by itself. The stored due date only moves past a period once it is paid AND past the 10-minute mark (after the 5-minute Undo window), or skipped.

## Rollback
1. Behaviour: revert the merge commit (the bot goes back to not knowing bills; nothing else changes).
2. Data (only if wanted, in this order): `ALTER TABLE transactions DROP COLUMN IF EXISTS recurring_occurrence_id; DROP TABLE IF EXISTS recurring_occurrences; ALTER TABLE recurring_bills DROP COLUMN IF EXISTS tracking_from; DROP TABLE IF EXISTS recurring_bills;`. Payments recorded through bills stay in the ledger as ordinary expenses.

## Not included (by design)
- Spreading a yearly bill across months (Slice C): off, deferred.
- Voice notes for bills (typed only), bills in the PDF statement and web dashboard, a typed way to pick a payment method (payments are recorded as transfers), editing an old period's expected amount.
