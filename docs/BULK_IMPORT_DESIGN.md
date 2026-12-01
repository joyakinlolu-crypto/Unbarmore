# Bulk import of customers and products: what exists, what is missing, the smallest safe build

Status: **investigation and design only. Nothing built, nothing deployed.** To be released after the recovery release, and only with approval.

## 1. What already exists
- **No import feature.** No CSV/Excel parsing code or dependency in the bot or the website (`googleapis` is used only to *write* the Growth-tier Google Sheet).
- **`customers`** (migration 001): `id, business_id, name, name_key (generated, lower-cased), phone_number (text, optional, NOT unique), total_spent_ngn, outstanding_debt_ngn, debt_since, debt_due_date, last_reminder_sent_at, created_at`. `UNIQUE (business_id, name_key)`: the database already refuses two customers with the same name in one business.
- **`products`**: `id, business_id, sku_code (required, unique per business, bot makes "UNB-XXX"), name, name_key (generated, unique per business), cost_price_ngn, selling_price_ngn, stock_qty (decimal), last_sold_at (default now, drives "dead stock"), created_at, updated_at`.
- **What points at them:** `transactions.customer_id` and `transactions.product_id`, `video_jobs.product_id` (all plain foreign keys): the database itself refuses to delete a customer or product that a transaction or video uses.
- **How the bot creates them:** `upsertCustomer` / `upsertProduct` in `src/db/supabase.ts` (name only; products get a random SKU, retried on clash).
- **Phone format:** the website has `waNumber()` (E.164 digits, `234…`); the bot displays numbers with `displayPhone`.

## 2. Can this be done without schema changes to customers and products? **Yes.**
The existing tables already hold everything needed, and the unique keys already prevent duplicates. **No column is added to `customers` or `products`, and no second customer or product store is created.**

The one thing missing is *history and undo*: where did a record come from, and has it been touched since. That needs one small new log, not a copy of the data:
- `import_batches` (id, business_id, kind customers|products, file name, row counts, status, created_at, undone_at)
- `import_batch_rows` (batch_id, business_id, line number, action created|skipped_duplicate|skipped_invalid|failed, reason, entity_id for created rows, and a snapshot of the values written)
Both locked like every other table (row-level security on, service role only). Rows are capped per batch.

## 3. Smallest safe implementation
**Where:** the website (Settings → "Import your records"), owner only, read-only admin view blocked. Never the bot: no WhatsApp message is sent or queued by any import code (a test will assert the import code imports nothing from the WhatsApp service).

**Flow (nothing is saved until step 5):**
1. *Choose type* (customers or products) and a file (`.csv`, `.xlsx`; limit 2 MB / 3,000 rows to start). The file is read **in the browser**; only the parsed rows are sent to the server, never stored.
2. *Mapping.* Headers are matched to fields by a synonym list (e.g. "Customer Name / Full name / Name", "Phone / Mobile / Tel / WhatsApp", "Price / Selling price / Amount", "Qty / Stock / Quantity", "Cost / Cost price"). The user sees the suggestion and can change every column or ignore it.
3. *Validation (server, always re-run on confirm; the browser is never trusted):* required fields; phone → Nigerian mobile via the same normaliser the web app uses (invalid → "needs correction"); prices and quantities must be numbers ≥ 0 (₦, commas and spaces stripped; "5k" is **not** guessed); names trimmed.
4. *Preview.* Three lists with counts: **will be imported**, **will be skipped** (duplicate in the file; duplicate of an existing record by name or, for customers, the same phone as an existing customer; shown with *which* record), **needs correction** (with the reason, editable inline or left out). Nothing is overwritten: existing records are never changed.
5. *Explicit confirm* ("Import 412 customers, skip 31, leave out 6") → server inserts in chunks with `ON CONFLICT DO NOTHING` (so a race or a second click cannot overwrite or duplicate), records a batch with every row's outcome. A second confirm of the same preview is refused (batch already used).
6. *History page:* every batch with imported / skipped / failed counts and the reasons; downloadable list of skipped and failed rows.
7. *Undo (per batch):* a database function in one transaction deletes **only** rows that are (a) still exactly what the import wrote (compared to the snapshot), (b) not referenced by any transaction, video or quote, and (c) for customers, carry no debt and no spending. Everything else is **kept and reported** ("23 removed, 4 kept because they have been used or edited"). Undo can be done once.

**Isolation:** every server call takes `business_id` from the verified session, never from the request; every insert, history row and undo is filtered by it; tests with two businesses prove one cannot see, preview against, or undo the other's batch.

**Deliberately left out of version 1 (and why):**
- *Opening balances / debts / total spent.* Writing a debt without a matching transaction would make the books disagree with the ledger, and the bot's debt-reminder job would start chasing people. Version 2 can import "who owes me" properly as opening-balance transactions with the owner's confirmation.
- *Updating existing records from a file.* Silent overwrite is the thing to avoid; a later, explicit "update matching records" mode can be added.
- *Sending any message to imported customers.* None, ever, from the import.

**Things to decide / watch:**
- Imported products start their "unsold" clock at the import time (existing default). After 21 days the Sunday report's dead-stock list could show a whole imported catalogue: the report's size limits should be confirmed before releasing, or imported products flagged to be excluded for 60 days.
- Free-plan limits: the same file limit for every plan, or a smaller one on the free plan (owner's call).
- Libraries: a small CSV parser plus `read-excel-file` for `.xlsx` (the popular `xlsx` package on npm has had security advisories and is not recommended); both to be reviewed before adding.

**Tests that will be written first:** parser and mapping (messy headers, BOMs, quoted commas, Excel serial dates and numbers), validation tables, duplicate detection (in file, against existing, case/space variants), real-PostgreSQL tests for insert-without-overwrite, concurrency (two confirms at once), isolation between two businesses, undo (kept when edited, used in a sale, owing money; removed when untouched), history counts; plus mutation checks on each rule.

**Size:** one migration (two tables, one function), about 5 files in the web app, about 40 tests. A separate release after this one, so a problem in one cannot block the other.
