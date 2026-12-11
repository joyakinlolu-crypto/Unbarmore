# Removing an older entry

**The gap.** UNDO only works for 5 minutes after an entry is saved. A duplicate or a wrong amount noticed the next day could not be removed by anyone, in WhatsApp or in the app, and the app's "Fix this record" link led to a dead end.

## What an owner can do now (owner only; staff never)
- **WhatsApp:** `REMOVE ENTRY` (also "delete the duplicate entry", "remove that wrong sale") shows the newest saved entries to pick from; `REMOVE ENTRY 6m` shows only entries of that amount. Picking one shows a card with what removing it will change, and nothing is removed until **Yes, remove**. UNDO's "nothing to undo" reply and the AI's "fix the last entry" reply now point here.
- **App:** each record in Money has **Remove this entry** (two steps: it asks first). The old "Something wrong? Tell me" link now leads to the same card in WhatsApp.
- Works for entries saved in the last **90 days**. Everything saved in the same message is removed together.

## What removing does (`void_batch`, migration 041)
| Entry | Put back |
|---|---|
| Sale | stock comes back; the customer's total spent and what they owe go down by this sale |
| Restock | stock goes back down (never below 0); the product's cost price is NOT restored (it may have changed since) |
| Customer payment | what the customer owes goes back up |
| Expense | nothing else to put back |
- Nothing is deleted: the row stays as `undone` with who removed it, when, and why, so the books keep a trail. Reports, statements, the app and MY BILLS already ignore `undone` entries (a removed bill payment reopens its bill).
- Money already received for a removed sale stays as its own entry (remove that separately if it was also a mistake).
- It only touches the signed-in shop, only `confirmed` entries, and refuses anything older than 90 days. A second tap finds nothing to remove.
- A Growth shop's Google Sheet keeps the old row (the owner is told to delete it there).

## Not included
- Editing an old entry in place (remove it, then send the right one).
- A duplicate-entry warning when saving (recommended next: "You already saved ₦6,000,000 today. Is this a duplicate?").
- Removing entries older than 90 days.

## Watch it (read-only SQL)
```sql
SELECT business_id, count(*) AS removed_entries, sum(total_amount_ngn) AS naira, max(voided_at) AS last_removed
FROM transactions WHERE voided_at IS NOT NULL AND voided_at > now() - interval '7 days' GROUP BY business_id ORDER BY 2 DESC;
```
A shop removing many entries a week is worth a conversation (a sign of a confusing flow or a habit of rewriting history).

## Rollback
Revert the merge commit (the buttons and commands disappear; removed entries stay removed). Data: see the header of `supabase/migrations/041_void_entries.sql`.
