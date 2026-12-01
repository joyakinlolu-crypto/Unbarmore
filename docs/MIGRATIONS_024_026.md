# Migrations 024, 025, 026: deployment order, checks and rollback

Status: **written and tested on a throw-away PostgreSQL. NOT applied to production.** You apply them by hand in the Supabase SQL editor, as before.

| # | File | What it adds | Needed by |
|---|---|---|---|
| 024 | `024_processed_messages_claimed_by.sql` | `processed_messages.claimed_by` (nullable text) | stable claim tokens (a crashed job recovers its own claim; a duplicate is recognised) |
| 025 | `025_usage_ledger.sql` | table `usage_ops` + 8 functions (`consume_*_op`, `refund_op`, `refund_scope`, `settle_scope`, `settle_scope_keep`, `usage_op_begin`) | the charge-once / reuse / settle / refund-when-non-completion-is-established lifecycle. **There is no automatic refund by age.** |
| 026 | `026_operation_keys.sql` | `video_jobs.op_key`, `quotes.op_key` (+ unique indexes that ignore NULL) | one video job and one invoice per request, however often it is retried |

All three are **additive** and safe to run twice. Rows that exist today are not changed (the new columns are NULL for them).

## Deployment order (one at a time; the bot keeps working at every step)

1. **Apply 024, then 025, then 026** in the Supabase SQL editor (paste the files in that order).
2. Run the checks below. If they all pass:
3. **Deploy the code** (Railway). Do not deploy the code before the migrations *if you can avoid it*; if you do, nothing breaks, because the code detects each missing piece and falls back (see "Mixed states").
4. After the deploy, watch the alerts for an hour. Send `ALERTS`. The first hourly cron run prints `[cron] gave back N stale charge(s)` only if a charge was ever left open.

### Checks after applying (paste in the SQL editor)

```sql
-- 024
SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = 'processed_messages' AND column_name = 'claimed_by';           -- 1 row: text / YES
-- 025
SELECT count(*) FROM pg_proc WHERE proname IN ('usage_op_begin','consume_quota_op','consume_video_credit_op','consume_flyer_op','refund_op','refund_scope','settle_scope','settle_scope_keep');   -- 8
SELECT has_function_privilege('anon', 'consume_quota_op(text,text,uuid,text,integer,integer)', 'EXECUTE');                                                    -- false
SELECT has_function_privilege('authenticated', 'refund_scope(text)', 'EXECUTE');                                                                              -- false
SELECT relrowsecurity FROM pg_class WHERE relname = 'usage_ops';                                                                                              -- true
-- 026
SELECT table_name FROM information_schema.columns WHERE column_name = 'op_key' AND table_name IN ('video_jobs', 'quotes');                                   -- 2 rows
```
Then re-run `supabase/tests/021_privileges_test.sql` (it fails if any new function is callable by the public roles).

## Mixed states (what the code does if only some of this is applied)

| Applied | Behaviour |
|---|---|
| none | exactly the previous version (charges use the older counters; the in-job marker protects a claim; the interim refunds give a charge back on any failure) |
| 024 only | claims carry an owner |
| 025 only | charges go through the ledger; video jobs and invoices are NOT made idempotent (the code checks for migration 026 first and uses the older path for those two) |
| 025 + 026 | everything |

## Rollback (each is independent; the code falls back automatically after each one)

```sql
-- 026
DROP INDEX IF EXISTS video_jobs_op_key_uniq; DROP INDEX IF EXISTS quotes_op_key_uniq;
ALTER TABLE video_jobs DROP COLUMN IF EXISTS op_key; ALTER TABLE quotes DROP COLUMN IF EXISTS op_key;
-- 025   (the counters on businesses stay as they are: they are the source of truth. Only the ability to refund open charges automatically is lost.)
DROP FUNCTION IF EXISTS settle_scope_keep(TEXT, TEXT[]), settle_scope(TEXT), refund_scope(TEXT), refund_op(TEXT, BOOLEAN),
  consume_flyer_op(TEXT,TEXT,UUID,INT,TEXT), consume_video_credit_op(TEXT,TEXT,UUID), consume_quota_op(TEXT,TEXT,UUID,TEXT,INT,INT), usage_op_begin(TEXT,TEXT,UUID,TEXT,TEXT,INT);
DROP TABLE IF EXISTS usage_ops;
-- 024
ALTER TABLE processed_messages DROP COLUMN IF EXISTS claimed_by;
```
Before rolling back 025, note that charges made through the ledger while it was live and not yet settled would stay charged. List them first (`SELECT scope, count(*) FROM usage_ops WHERE state = 'charged' GROUP BY scope;`) and settle or refund each deliberately (`SELECT settle_scope('...')` / `SELECT refund_scope('...')`); nothing refunds them by age.

## Staging

The whole sequence has a ready-made, tested pack: `docs/STAGING_VALIDATION.md` (inspect, apply, check, privileges test, rollback, re-apply).

## What the tests establish (and what they do not)

See the phase reports. In short: the SQL is tested against a real PostgreSQL 16 including concurrent sessions, rollback, re-run and a 50,000-row table; the application code is tested end to end against that same real database with real BullMQ and a real killed process. **They do not test Supabase's PostgREST layer, Supabase's role defaults, or your production data.** Run the checks above on production after applying.
