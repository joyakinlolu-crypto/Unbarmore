# MY BILLS: release runbook (needs your approval at each step)

Branch: `feat/my-bills-full` (parts 1, 2 and 3). Nothing here is merged, deployed or applied until you say so.

## Order
1. **"Merge MY BILLS"**: I merge to `main`; Railway deploys. Safe before the migrations: the commands exist but nobody knows them, and without the tables they answer "I could not save that just now". The morning job finds no bills and adds nothing.
2. **"Run 039"** then **"Run 040"** (in that order, in the Supabase SQL editor; both are safe to run twice). 040 adds one nullable column and a small index to `transactions`: instant, and nothing existing changes.
3. Checks (below). Then tell testers.

## Checks after the migrations (read-only SQL, you run them)
```sql
SELECT to_regclass('recurring_bills') IS NOT NULL AS bills_table, to_regclass('recurring_occurrences') IS NOT NULL AS occurrences_table,
       EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'transactions' AND column_name = 'recurring_occurrence_id') AS link_column;
```
All three must be `true`. Then on your own phone: `ADD BILL Test rent 100k monthly <a date 2 days away>`, Confirm, `MY BILLS`, `BILL PAID test rent 30k` (check the expense appears once in today's totals and the balance says ₦70,000), tap Undo (the balance returns to ₦100,000), then `STOP BILL test rent`.

## Watching it (read-only)
```sql
SELECT (SELECT count(*) FROM recurring_bills WHERE status <> 'cancelled') AS live_bills,
       (SELECT count(DISTINCT business_id) FROM recurring_bills WHERE status <> 'cancelled') AS shops_with_bills,
       (SELECT count(*) FROM transactions WHERE recurring_occurrence_id IS NOT NULL AND status = 'confirmed') AS bill_payments,
       (SELECT count(*) FROM recurring_occurrences WHERE status = 'skipped') AS skipped_periods;
-- a payment must never be linked twice or to another shop's bill (both must return 0 rows):
SELECT t.id FROM transactions t JOIN recurring_occurrences o ON o.id = t.recurring_occurrence_id WHERE o.business_id <> t.business_id;
-- and no bill period should have paid MORE than twice what it expected (a sign of a double payment); 0 rows is good:
SELECT o.id, o.expected_amount_ngn, sum(t.total_amount_ngn) AS paid FROM recurring_occurrences o JOIN transactions t ON t.recurring_occurrence_id = o.id AND t.status = 'confirmed' GROUP BY o.id, o.expected_amount_ngn HAVING sum(t.total_amount_ngn) > 2 * o.expected_amount_ngn;
```
Stop signs: any bill payment counted in two places, a reminder sent to someone who had stopped reminders, or a profit figure that differs from before the release (the note must never change a number).

## Rollback
Revert the merge commit. Data rollback (optional, this order) is in `docs/MY_BILLS.md`.
