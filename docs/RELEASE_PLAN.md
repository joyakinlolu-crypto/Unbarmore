# Unbarmore controlled release: recovery work, charges ledger, staff/web (already live), bulk import (later)

Status: **prepared, not executed.** Nothing in this plan has been applied to production, merged into `main` or deployed. Each step below needs the owner's written go-ahead.

## 1. What is being released

| Part | Where it stands |
|---|---|
| Web sessions, PWA, per-device logout (migration 027) | **Already live** (merged to `main`, 027 applied in production on 2026-12-01) |
| Inbound recovery (S1/S7), usage ledger, settlement policy, Redis start-up check (migrations 024, 025, 026) | **This release** |
| Bulk import of customers and products | **Not built.** Design in `docs/BULK_IMPORT_DESIGN.md`. Separate release after this one |

### Exact commits to merge: `phase2-inbound-recovery` @ `4e3b3c2` (9 commits, clean merge into current `main` `1a012c4`; no conflicts)
```
529eb92 Inbound recovery: never lose a claimed message (S1) or a popped photo batch (S7)
b5664f9 Phase 1 (interim): charges whose work fails are given back; test queues are namespaced
dfc0f76 Phase 2: S1 ownership - processed_messages.claimed_by (migration 024) and stable per-delivery claim tokens
e5a6289 Phase 3: usage ledger (migrations 025 + 026): charge once, reuse on retry, settle on success, refund on permanent failure
5593425 Phase 4+5: durable in-flight photo batches, drain scheduling, idempotent invoices; full recovery/financial test matrix
49e3c32 Settlement policy: no automatic refund by age; unresolved charges stay charged and are reconciled by evidence
16905ac Staging: bootstrap pastes for a brand-new empty project (unbarmore-staging), guide updated
de06793 Staging: one-paste undo-and-redo drill with a refuse-if-data guard
4e3b3c2 Bot checks its own Redis at start-up and WhatsApps the admin if it would lose or delete queued data
```
Not part of the merge (tooling only, branch `release-prep`): the read-only audit/readiness/monitoring SQL and their tests.

## 2. Migration plan (the exact changes production needs)

Production needs **024, 025, 026 only** (027 is already applied). They are additive: 3 nullable columns, 1 new table (`usage_ops`), 8 new functions, 4 indexes. No existing function, column, constraint or index is changed (proved by `src/tests/migrationBackCompat.pg.test.ts`). No data is rewritten.

One file does it: `supabase/staging/70_production_release_024_026.sql`.
1. A **safety gate** runs first. It stops with a plain message and changes nothing if: a required table is missing; any of the six functions the new ledger calls (`consume_quota`, `consume_video_credit`, `consume_flyer`, `refund_quota`, `refund_video_credit`, `refund_flyer`) has different code from the tested one (line endings/spacing ignored) or is missing; or any object the migrations add already exists in a different shape.
2. Then 024, 025, 026 (each idempotent: safe to run again).
3. The last statement is a completeness check that must show `all_three_fully_applied: true`.

Before it: run `supabase/staging/60_release_readiness_readonly.sql` (read-only, one result) on production. Its verdict decides GO / NO-GO.

### Migration history tracking
Migrations here are applied by hand in the SQL editor, so Supabase's own history table does not exist and is not used. Tracking is: (a) the readiness check reads what is actually present, which is more reliable than a list that can drift; (b) the table below is updated by whoever applies a migration. A database table for this was considered and rejected: one more moving part that can disagree with reality.

| Migration | staging (`unbarmore-staging`) | production |
|---|---|---|
| 001-022 | built from files 2026-12-01 | live (hand-applied over time; hand fixes exist, see 021) |
| 024, 025, 026 | applied, 28 checks PASS, undo/redo drill PASS (2026-12-01) | **not applied** (pending approval) |
| 027 | applied via bootstrap | applied 2026-12-01 (confirmed by owner: table and 4 functions present) |

## 3. Backup and recovery

**Not verified by me: I have no access to the Supabase dashboard.** What is required from the owner, once, before step 4 of section 4:
1. Supabase → project → Database → Backups: note the plan, and the timestamp of the most recent backup (must be < 24 h old; take a manual one if the plan allows). On a free-plan project there are **no automatic backups**: in that case do not proceed until the owner accepts that.
2. Know what a restore means: it replaces the whole database with the older copy and loses everything written since; it does not restore uploaded files.

**Recovery is layered, and a backup restore is the last resort, not the plan:**
1. *Bot misbehaves after deploy* → redeploy the previous Railway deployment. The old bot works on the new schema (proved by test), so the database is left alone. Minutes.
2. *A migration problem* → `supabase/staging/30_rollback.sql` removes exactly 024-026 (tested, including re-apply on real Supabase staging). The old bot keeps working (it never used those objects). Note: while the new bot was running, any charge it left open loses its automatic tracking; counters stay as they are.
3. *Data damage nobody foresaw* → restore the backup (data written since the backup is lost). Never rehearsed here; it should be rehearsed on a throw-away project before it is ever needed.

## 4. Deployment procedure (each step needs approval; "me" = Claude, "you" = owner)

| # | Who | Step | Pass condition |
|---|---|---|---|
| 1 | you | Backup check (section 3) | plan known, backup < 24 h |
| 2 | you | Paste `60_release_readiness_readonly.sql` into the **production** SQL editor, send the result | I read it |
| 3 | me | Verdict from the result: GO / NO-GO | no blockers; six dependency functions same code; no unexplained differences |
| 4 | you | **Written approval** to proceed | |
| 5 | you | Paste `70_production_release_024_026.sql` into production (one paste) | ends with `all_three_fully_applied: true`; if it refuses, send me the message, nothing changed |
| 6 | me | Merge `4e3b3c2` into `main` (`git merge --no-ff`), push | Railway builds and starts |
| 7 | you/me | Smoke tests (section 5) | all pass |
| 8 | me | Start 48 h monitoring (section 6) | |

Order matters and is safe either way for customers: step 5 before step 6 (schema first, then code). If step 6 were done first, the new bot would fail on the missing columns; do not.

**Rollback:** section 3, layers 1 then 2. Decide within the first hour: if smoke tests fail, redeploy the previous Railway build first, investigate after.

## 5. Smoke tests right after deploy (about 20 minutes, with a test business and the owner's own phone)

1. Railway logs: bot started; line `[redis-safety] ok (aof=true, policy=noeviction, role=master)`. If WhatsApp alert "Redis does NOT save to disk" / "only saves occasional snapshots" arrives: follow its fix, it is not a rollback reason by itself.
2. WhatsApp: `HI` → normal reply. `BALANCE` → statement. `LOGIN` → link works; website Settings lists the device.
3. Log a sale by text → confirm → receipt. `UNDO` within 5 minutes → undone. Log the same sale twice 1 minute apart on purpose → two records (that is correct behaviour; the duplicate protection is for the same *message*).
4. Send one product photo → studio picture (needs Gemini image quota; known to be exhausted on the current key: if so the original photo is used, which is the designed fallback).
5. Create one video: exactly **one** allowance is used (check the shop's counter before and after). Let it finish: the ledger row ends `settled`.
6. Quote → `Q-xxx PAID` → sale recorded once.
7. Website: dashboard loads, `LOGOUT` of another device works.
8. Admin alert path: the admin phone receives a test alert (`ALERTS`).

## 6. Monitoring for the first 48 hours

Primary channel: the bot's own WhatsApp alerts to the admin phone (Redis unsafe, settlement needing reconciliation, worker failures). **Keep the admin chat window open (message the bot once a day), or alerts queue instead of arriving.** Someone must own "needs reconciliation" alerts: the admin.

Secondary: `supabase/staging/80_monitoring_readonly.sql` (read-only, counts only) at +1 h, +6 h, +24 h, +48 h. Thresholds:

| Measure | Healthy | Act if |
|---|---|---|
| unresolved charges older than 6 h | 0 | any → reconcile by hand using the alert |
| unresolved charges older than 30 min | ≤ number of videos currently rendering | growing |
| videos stuck queued/processing > 30 min | 0 | any → check worker logs |
| suspected duplicate records, last 48 h vs the 48 h before | about equal | clearly higher → investigate before more traffic |
| handled by the new bot (`claimed_by` set) | rises to ~100 % of new messages | stays 0 → old code still running |
| Railway logs | no repeated `[redis-safety] PROBLEM`, no `could not` loops | |

## 7. What was tested, and how

**Proven and tested (automated, real components on the build machine):**
- Full automated suite on the exact merge result (`main` + `4e3b3c2`): 61 root test files / 1,286 tests and 109 web tests pass; both typechecks clean.
- Real PostgreSQL 16 (scratch): all migrations 001-027, concurrency (parallel charges, claims, revokes), rollback and re-apply, privileges test, release gate refusals, back-compat of the old bot on the new schema.
- Real Redis + BullMQ: queues, in-flight photo batches, hard kills (SIGKILL) of workers and the whole process, recovery.
- Real ffmpeg video render; real headless Chromium for the service-worker privacy rule.
- Mutation checks: every safety rule was deliberately broken and a test failed (counts in the commit messages).

**Tested on real Supabase (the `unbarmore-staging` project, by the owner pasting the files):** the schema builds from the bootstrap files; 024-026 apply; the 28 post-migration checks pass, including that outsiders cannot call the ledger functions despite Supabase's default grants; the undo-and-redo drill passes; the privileges test passes.

**Tested with limitations:**
- Staging was built from the migration files, production was not: hand-made fixes in production are exactly what the readiness check and the gate look for.
- The app code was never run against the real Supabase API (no key), only against real PostgreSQL behind a fake HTTP layer.
- The Redis start-up check was tested on real Redis servers with each setting, not on Railway's Redis.

**Not tested:** real WhatsApp/Meta traffic from this build; Paystack; Gemini under the current quota; Railway Redis restart behaviour; the production database itself; a backup restore; behaviour under real load.

## 8. Known residual risks

1. Production may differ from the expected schema in ways the readiness check does not look at (data, hand-made triggers). The gate covers the objects this release touches.
2. If Railway's Redis does not persist (no AOF/volume), a Redis restart loses queued messages and photo batches. The bot now says so on start-up; fixing it is a Railway setting.
3. Charges that cannot be proven failed stay charged and are alerted for manual reconciliation (by design: never refund delivered work). Someone has to read those alerts.
4. Gemini image quota is exhausted on the configured key: photos fall back to the original.
5. A leftover WhatsApp verify token is committed in `docs/RUN_LOCALLY.md`; rotate it when convenient (Meta + Railway setting).
6. The `RUN_LOCALLY.md` guide points a local run at a real project: do not run the bot locally against production.
7. The recovery branch has not been run against real customer traffic; the first hours are the real test, hence section 6.
