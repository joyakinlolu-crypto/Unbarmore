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

## Status
- **Part 1 (A1), built on branch `feat/my-bills-a1`**: table, typed setup, list, edit, pause, resume, stop, owner-only, tests. Invisible to everyone until merged AND 039 applied; touches no profit, report or morning-note code.
- **Part 2 (A2), NOT built (waits until after 15 Dec)**: morning-note reminders on the frequency's days, one-tap Paid (a normal expense, linked), Part paid (records only what was paid, keeps the balance), "link an expense I already recorded" (no double count), `recurring_occurrences` + `transactions.recurring_occurrence_id` (migration 040), lease-end prompt.
- **Part 3 (A3), NOT built**: a note (never a change to the profit number) such as "Profit may look higher: Shop rent (₦600,000, due 1 Mar) is not recorded as paid", shown only for a period that contains the due date.
