# Operations: alerts, health, backups, legal

## Failure alerts (WhatsApp → ADMIN_PHONE)
- Sent for: any video failure, Gemini 402 (credits gone) / 401 / 403 / 500, Gemini 429 and 503 when they keep happening, unhandled server or webhook errors, a customer message that could not be processed, a Paystack webhook failure, bot crashes, website-advisor failures, and DELETE MY DATA requests.
- The same problem alerts once per 10 minutes (30 for credits/key problems). At most 30 alerts an hour.
- WhatsApp only lets us message you first inside 24 hours of your last message to the bot. Outside it, alerts are HELD and delivered when you next message the bot. Send any message (e.g. `ALERTS`) once a day. The proper fix is an approved Meta utility template (needs business verification).
- Commands (admin number only): `ALERTS` = last 10 alerts; `TEST ALERT` = proves delivery.
- Variables: `ADMIN_PHONE` (digits, e.g. 2348107136951). `INTERNAL_ALERT_KEY` (same value on Railway and Vercel) lets the website report advisor failures to the bot (`BOT_URL` on Vercel).

## Health and uptime
- `/healthz` = liveness only (Railway restarts the bot if it stops answering; it deliberately does not touch the database).
- `/healthz/deep` = Redis + database + video backlog; 503 if anything is wrong. Used by `.github/workflows/uptime.yml` (every 10 min, emails you on failure). You can also point UptimeRobot / Better Stack at it.

## Backups
- Supabase Free has NO backups. Supabase Pro ($25/month) includes daily backups (7-day retention). Turn on: Dashboard → Project → Database → Backups. Point-in-time recovery is a paid add-on.
- Also test a restore once; an untested backup is a hope, not a backup.

## Legal pages
- `/privacy` and `/terms` are public. Set in Vercel: `NEXT_PUBLIC_LEGAL_NAME`, `NEXT_PUBLIC_LEGAL_RC`, `NEXT_PUBLIC_LEGAL_ADDRESS`, `NEXT_PUBLIC_PRIVACY_EMAIL`, `NEXT_PUBLIC_WHATSAPP_DISPLAY`. Unset values are not shown.
- Written to the NDPA 2023 and Meta's requirements, but NOT lawyer-reviewed: have a Nigerian lawyer read both before Meta Business Verification. They promise deletion within 30 days: `DELETE MY DATA` alerts the admin, who fulfils it by hand today.
- Not yet built: automatic retention (deleting old photos/videos on a schedule). The policy therefore says files are kept while the account is active.

## Website advisor time limit
- One hard 25 s budget across three models (primary, fallback, `gemini-2.5-flash`); the browser also stops waiting after 32 s. Answers cut short say so.

## Charges, retries and recovery (after migrations 024-026)

**How a charge lives.** Every quota unit, video credit or flyer allowance taken for a piece of work is one row in `usage_ops` (`state`: `charged` → `settled` on success, or `refunded` on permanent failure). A retry, a re-run after a crash or a second worker reuses the same row, so nothing is charged twice. The `scope` column groups one unit of work: `msg:<whatsapp message id>`, `batch:<photo batch id>`, `video:<video job id>`.

**Reconcile a shop** (the counters on `businesses` must equal the ledger):
```sql
SELECT metric, SUM(amount) FILTER (WHERE state IN ('charged','settled')) AS counted
FROM usage_ops WHERE business_id = '<id>' AND kind = 'quota' GROUP BY metric;      -- compare with the *_used_this_month columns
SELECT op_key, scope, state, created_at FROM usage_ops WHERE business_id = '<id>' ORDER BY created_at DESC LIMIT 50;
```
**Unresolved charges are never refunded because time passed.** A charge that is still `charged` after 30 minutes is unresolved, not failed. The reconciler (every 5 minutes, `jobs/ledgerReconcile.ts`) decides by EVIDENCE: the video's own status, or the message job's BullMQ state. Work that completed is settled; work known not to have completed is refunded; work still running is left; if nobody can tell it is AMBIGUOUS: it stays charged, is marked (`review_at`), and you are alerted ("N charge(s) need reconciliation"). A settle or refund that could not be written because the database was down is queued in Redis (`ledger:pending`) and applied when it returns; delivered work always wins over a queued refund. Resolve an ambiguous one yourself once you know what happened: `SELECT settle_scope('<scope>');` or `SELECT refund_scope('<scope>');`. List them: `SELECT scope, count(*), min(created_at) FROM usage_ops WHERE state = 'charged' AND review_at IS NOT NULL GROUP BY scope;`

**Photo batches.** A batch being worked on lives in Redis `img_inflight:<phone>` (owner in `img_inflight_meta:<phone>`) until it is finished. If a worker dies, the retry adopts the same batch. A batch is only ever taken from an owner whose job is gone: a job that is delayed, waiting, active, or that Redis cannot answer about is never treated as gone (looked at twice before any discard). A batch whose job is really lost is adopted if younger than 15 minutes; older, it is discarded, its charge is NOT refunded (nobody can tell whether it was finished) and is marked for reconciliation, and the owner is told neutrally to resend. Nothing is kept after a final failure: the owner is asked to resend.

**What the alerts mean:** "Settlement delayed for finished work" = the database refused `settle_scope`; it is queued and applied automatically, the work is NOT refunded. "A settle/refund has been waiting over an hour for the database" = a long outage. "Discarded a photo batch whose job was lost" = a worker died and nothing picked the batch up within 15 minutes.

**Redis must persist its data** (AOF/RDB) and use `maxmemory-policy noeviction`: queued jobs, photo batches and "already sent" markers live there. Check this on the Railway Redis service.

### When Redis is unavailable (what duplicates, what is lost)
- **Inbound duplicate protection does not use Redis**: it is the `processed_messages` table in Postgres (with the claim token), so Meta re-deliveries are still dropped.
- **Notifications fail open.** "Send at most once" (`lib/sendOnce.ts`) needs Redis; if it cannot be reached the message is SENT anyway. A retry during the same outage can therefore deliver the same reply, apology or video message twice. This is deliberate (a duplicate beats silence) and tested (`redisUnavailable.test.ts`).
- **The queues stop.** Nothing can be queued or processed while Redis is down. WhatsApp is told 200 before queueing (known gap, audit H3), so a message that arrives during the outage can be LOST; Meta does not re-send it. This is not fixed in this change.
- **Settlements are never guessed**: with the database and Redis both down, finishing a job throws, so it retries (all work is idempotent) and nothing is refunded.
- **After a restart without persistence, everything above in Redis is gone** (`redisDurability.local.test.ts` shows it): queued jobs, photos in flight, "already sent" markers, pending settlements. Hence AOF and `noeviction` (`scripts/redis-check.mjs`).

## The bot checks its own Redis at every start
`src/lib/redisSafety.ts` reads (never changes) the Redis settings when the bot starts and WhatsApps the admin, in plain words, if: Redis does not save to disk (or only takes snapshots), its eviction policy can silently delete queued jobs, or the bot is connected to a replica. Each problem alerts at most once a day. A Redis service that forbids reading settings is logged as "not readable", never alerted. Fix for the usual cause (Railway Redis without AOF): Redis service → turn on `appendonly yes`, `appendfsync everysec`, attach a volume. Tested against real Redis servers started with each setting (`src/tests/redisSafety.local.test.ts`), not against Railway itself.
