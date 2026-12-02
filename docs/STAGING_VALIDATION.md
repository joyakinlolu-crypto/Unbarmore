# Staging validation: step by step

**Everything here is for the STAGING Supabase project and the STAGING Railway Redis. Never run it on production.**
Before anything: open the Supabase project you are about to use and confirm in *Project Settings → General* that its name is **unbarmore-staging** (reference `kotqgajdvcnmidjzxngi`). It was created on 2026-12-01 for this purpose only and is empty. The two older projects (`vtnc…` and `mkge…`) are NOT staging: one of them serves real customers (10 businesses, messages today). Do not paste anything into them.

A brand-new project has no tables, so **Step 0 builds them first** (the same tables and functions production has, from migrations 001-022 and 027). It is four pastes because the SQL editor drops long pastes on weak connections. The pack tests the whole path from an empty database (`src/tests/stagingBootstrap.pg.test.ts`). A staging built from the migrations is cleaner than production, which has had hand-made fixes (see the note in migration 021): that difference is a known limit of this staging.

The pack in `supabase/staging/` was tested on a scratch PostgreSQL (`src/tests/stagingPack.pg.test.ts`): the checks fail before the migrations, pass after, catch a deliberately opened function, and the rollback and re-apply work. That proves the pack, not your project: the point of running it is to find where Supabase differs.

## A. Database (about 15 minutes, SQL editor, one paste per step)

| Step | Paste this file | You should see | Send back |
|---|---|---|---|
| 0a | `supabase/staging/00_inspect_readonly.sql` (on the EMPTY project) | one row of JSON (it changes nothing) | the JSON |
| 0b | `supabase/staging/10_bootstrap_1_of_4.sql`, then `_2_of_4`, `_3_of_4`, `_4_of_4`, one at a time, in order | "Success" after each | the error text if any (stop at the first error) |
| 1 | `supabase/staging/00_inspect_readonly.sql` | one row of JSON (it changes nothing) | the JSON |
| 1b | `supabase/staging/01_migration_history_if_any.sql` | only if step 1 says `migration_history_table: present` | the rows |
| 2 | `supabase/migrations/024_processed_messages_claimed_by.sql` | "Success" | nothing, or the error text if any |
| 3 | `supabase/migrations/025_usage_ledger.sql` | "Success" | the error text if any |
| 4 | `supabase/migrations/026_operation_keys.sql` | "Success" | the error text if any |
| 5 | `supabase/staging/20_post_migration_checks.sql` | a table where **every row says PASS** (about 30 rows) | the whole table |
| 6 | `supabase/tests/021_privileges_test.sql` (leave out its last `\echo` line) | no error | "no error" or the error |
| 7 | `supabase/staging/30_rollback.sql` | "Success" | |
| 8 | `20_post_migration_checks.sql` again | it must now **fail or stop with an error** (the objects are gone) | what it says |
| 9 | paste 024, 025, 026 again, then `20_post_migration_checks.sql` | **every row PASS** again | the table |

If any step errors, **stop and send the error text**. Do not try to fix it on production. Step 5 also exercises the new functions on a throw-away business and deletes it.

## B. Redis on Railway (about 10 minutes)

1. In the staging Railway project open the Redis service → *Connect* and copy the **public** URL.
2. Anywhere with Node and this repository: `node scripts/redis-check.mjs "<that url>"`. Send back all lines. It must show `PASS persistence` (AOF on), `PASS eviction` (`noeviction`), `PASS role`. A `WARN persistence … snapshots only` means a crash loses the last few minutes: turn on **AOF** (`appendonly yes`, `appendfsync everysec`) in the Redis service's variables/settings.
3. Restart drill: add a test key (`redis-cli -u "<url>" SET drill:key hello`), restart the Redis service from Railway, then `redis-cli -u "<url>" GET drill:key` must still say `hello`. Do the same with a delayed job if you like: `node -e "…"` is not needed; the key test shows the same thing.
4. Failover: Railway's single Redis has no replica, so there is no automatic failover: a restart is a short outage during which the bot cannot queue messages (see "When Redis is unavailable" in `docs/OPERATIONS.md`). Tell me if you run a replicated Redis instead.

## C. What I do with the answers

Section A tells me whether Supabase's real role defaults, ownership and migration history differ from my scratch database (that is the likely source of a surprise). Section B tells me whether queued jobs, in-flight photos and "already sent" markers survive a restart.
