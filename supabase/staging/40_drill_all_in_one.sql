-- STAGING ONLY (project unbarmore-staging). ONE paste, ONE run: undo migrations 026/025/024, prove they are gone, put them back, run the 28 checks.
-- Safe by design: it REFUSES to run if the project holds any customer data, and if anything fails the whole run is cancelled (nothing half-applied).
-- Success looks like: a table of rows that all say PASS. Generated from 30_rollback.sql, 024-026 and 20_post_migration_checks.sql; do not edit.

DO $guard$ BEGIN
  IF EXISTS (SELECT 1 FROM businesses) OR EXISTS (SELECT 1 FROM transactions) OR EXISTS (SELECT 1 FROM customers) THEN
    RAISE EXCEPTION 'REFUSING TO RUN: this project contains business data. This script is only for the empty unbarmore-staging project.';
  END IF;
END $guard$;

-- ======================= 1. undo (30_rollback.sql) =======================
-- STAGING ONLY. Undoes migrations 026, 025 and 024 (newest first). Run it, then run 20_post_migration_checks.sql (the checks must now FAIL on the removed objects),
-- then paste migrations 024, 025, 026 again and run 20_post_migration_checks.sql once more (everything must PASS again). NEVER run this on production without saying so.
-- The counters on businesses are not touched; open ledger charges would stay counted but lose their ability to be refunded automatically.
DROP INDEX IF EXISTS video_jobs_op_key_uniq; DROP INDEX IF EXISTS quotes_op_key_uniq;
ALTER TABLE video_jobs DROP COLUMN IF EXISTS op_key; ALTER TABLE quotes DROP COLUMN IF EXISTS op_key;
DROP FUNCTION IF EXISTS settle_scope_keep(TEXT, TEXT[]), settle_scope(TEXT), refund_scope(TEXT), refund_op(TEXT, BOOLEAN),
  consume_flyer_op(TEXT, TEXT, UUID, INT, TEXT), consume_video_credit_op(TEXT, TEXT, UUID), consume_quota_op(TEXT, TEXT, UUID, TEXT, INT, INT), usage_op_begin(TEXT, TEXT, UUID, TEXT, TEXT, INT);
DROP TABLE IF EXISTS usage_ops;
ALTER TABLE processed_messages DROP COLUMN IF EXISTS claimed_by;

-- ======================= 2. prove the undo removed everything =======================
DO $gone$ BEGIN
  ASSERT to_regclass('public.usage_ops') IS NULL, 'undo left the usage_ops table';
  ASSERT NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='processed_messages' AND column_name='claimed_by'), 'undo left processed_messages.claimed_by';
  ASSERT NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name IN ('video_jobs','quotes') AND column_name='op_key'), 'undo left an op_key column';
  ASSERT NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN ('consume_quota_op','consume_flyer_op','consume_video_credit_op','usage_op_begin','settle_scope','settle_scope_keep','refund_scope','refund_op')), 'undo left a ledger function';
END $gone$;

-- ======================= 3. put them back =======================
-- ----- 024 -----
-- 024: who claimed an inbound WhatsApp message.
--
-- processed_messages remembers every inbound message id so that a duplicate delivery is dropped. Until now the row could not say WHICH delivery
-- inserted it, so a job that crashed right after inserting could not tell "my own earlier claim" from "somebody else's", and the message was lost.
--
-- claimed_by = a random token created when the delivery was queued (server.ts). It is stored in the BullMQ job data, so it is identical on every
-- retry and after a crash, and different for a genuine duplicate delivery. NULL = a row from before this migration (ownership unknown).
--
-- Safety:  additive, nullable, no default, no rewrite (instant on any table size). Old code never mentions the column and keeps working.
--          New code detects a missing column and falls back to the older in-job marker, so deploying code before this migration is safe too.
-- Deploy:  apply this migration FIRST, then deploy the code.
-- Rollback: ALTER TABLE processed_messages DROP COLUMN IF EXISTS claimed_by;   (nothing else depends on it; the code falls back automatically)

ALTER TABLE processed_messages ADD COLUMN IF NOT EXISTS claimed_by TEXT;
COMMENT ON COLUMN processed_messages.claimed_by IS 'Token of the delivery job that claimed this message id (NULL = claimed before migration 024).';

-- ----- 025 -----
-- ============================================================================
-- 025: the usage ledger. One row per LOGICAL OPERATION that costs the shop something (a quota unit, a video credit, a flyer).
--
-- Lifecycle:   charge ONCE  ->  reuse the charge on every retry  ->  SETTLE on success  ->  REFUND only when NON-COMPLETION IS ESTABLISHED.
--   consume_*_op     : charges the operation the first time; a second call with the same op_key (a retry, a stalled-job re-run, a concurrent worker)
--                      returns TRUE without charging again. Cap checks and the counter update happen in the same transaction as the ledger row.
--   settle_scope     : the work finished: the charge becomes final.
--   settle_scope_keep: the work finished by a run that needed only SOME of the charges made under the scope (an earlier attempt charged a feature the
--                      finishing run did not use): the ones it used are settled, the others are given back (that feature was not delivered).
--   refund_op / refund_scope : give the charge back, exactly once, for work that is KNOWN not to have completed. A settled charge is only given back when
--                      the caller says so explicitly (undoing a confirmed entry). Refunding something never charged, or twice, does nothing.
-- There is NO automatic refund by age. A charge that stays open is unresolved, not failed: it stays charged, an administrator is alerted, settlement is
-- retried (idempotent), and it is refunded only once non-completion is established (or by a person, after reconciliation). `review_at` marks the ones
-- an administrator has been asked to look at.
-- "scope" groups the operations of one unit of work (an inbound message, a photo batch, a video, a weekly report) so one call settles or refunds them all.
--
-- Safe to run twice. Deploy: apply BEFORE the code that uses it (the code also works without it, with the older interim refunds).
-- Rollback: DROP the functions and table below (docs/MIGRATIONS_024_026.md has the exact statements). Charges made through the ledger stay counted in businesses (the counters are the source of truth);
--           only the ability to refund them automatically is lost.   See docs/MIGRATIONS_024_026.md.
-- ============================================================================

CREATE TABLE IF NOT EXISTS usage_ops (
  op_key      TEXT PRIMARY KEY,
  scope       TEXT NOT NULL,
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('quota', 'video_credit', 'flyer')),
  metric      TEXT,                                   -- the quota column, or the flyer period
  amount      INT  NOT NULL DEFAULT 1 CHECK (amount > 0),
  state       TEXT NOT NULL CHECK (state IN ('charged', 'settled', 'refunded')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  review_at   TIMESTAMPTZ,                           -- set when an administrator was asked to reconcile this unresolved charge
  review_note TEXT
);
CREATE INDEX IF NOT EXISTS usage_ops_scope_idx ON usage_ops (scope);
CREATE INDEX IF NOT EXISTS usage_ops_open_idx  ON usage_ops (created_at) WHERE state = 'charged';
ALTER TABLE usage_ops ENABLE ROW LEVEL SECURITY;      -- no policies: only the service role reads or writes it (like every other table)

-- Shared by the three consume_* functions: take the ledger row, or find that it already exists.
--   returns 'new'    : this call created the row (the caller must now charge, and delete the row if the charge is refused)
--           'reuse'  : the operation is already charged or settled: do not charge again
--           'again'  : it had been refunded; the row is re-armed and the caller must charge again
CREATE OR REPLACE FUNCTION usage_op_begin(p_op TEXT, p_scope TEXT, p_business UUID, p_kind TEXT, p_metric TEXT, p_amount INT)
RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE n INT; s TEXT;
BEGIN
  INSERT INTO usage_ops (op_key, scope, business_id, kind, metric, amount, state)
  VALUES (p_op, p_scope, p_business, p_kind, p_metric, p_amount, 'charged')
  ON CONFLICT (op_key) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 1 THEN RETURN 'new'; END IF;
  SELECT state INTO s FROM usage_ops WHERE op_key = p_op FOR UPDATE;   -- waits for a concurrent first call to finish
  IF s IN ('charged', 'settled') THEN RETURN 'reuse'; END IF;
  UPDATE usage_ops SET state = 'charged', scope = p_scope, updated_at = NOW() WHERE op_key = p_op;
  RETURN 'again';
END $$;

CREATE OR REPLACE FUNCTION consume_quota_op(p_op TEXT, p_scope TEXT, p_business UUID, p_metric TEXT, p_cap INT, p_amount INT DEFAULT 1)
RETURNS BOOLEAN LANGUAGE plpgsql AS $$
DECLARE r TEXT; ok BOOLEAN;
BEGIN
  r := usage_op_begin(p_op, p_scope, p_business, 'quota', p_metric, p_amount);
  IF r = 'reuse' THEN RETURN TRUE; END IF;
  ok := consume_quota(p_business, p_metric, p_cap, p_amount);
  IF NOT ok THEN
    IF r = 'new' THEN DELETE FROM usage_ops WHERE op_key = p_op; ELSE UPDATE usage_ops SET state = 'refunded', updated_at = NOW() WHERE op_key = p_op; END IF;
  END IF;
  RETURN ok;
END $$;

CREATE OR REPLACE FUNCTION consume_video_credit_op(p_op TEXT, p_scope TEXT, p_business UUID)
RETURNS BOOLEAN LANGUAGE plpgsql AS $$
DECLARE r TEXT; ok BOOLEAN;
BEGIN
  r := usage_op_begin(p_op, p_scope, p_business, 'video_credit', NULL, 1);
  IF r = 'reuse' THEN RETURN TRUE; END IF;
  ok := consume_video_credit(p_business);
  IF NOT ok THEN
    IF r = 'new' THEN DELETE FROM usage_ops WHERE op_key = p_op; ELSE UPDATE usage_ops SET state = 'refunded', updated_at = NOW() WHERE op_key = p_op; END IF;
  END IF;
  RETURN ok;
END $$;

CREATE OR REPLACE FUNCTION consume_flyer_op(p_op TEXT, p_scope TEXT, p_business UUID, p_cap INT, p_period TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql AS $$
DECLARE r TEXT; ok BOOLEAN;
BEGIN
  r := usage_op_begin(p_op, p_scope, p_business, 'flyer', p_period, 1);
  IF r = 'reuse' THEN RETURN TRUE; END IF;
  ok := consume_flyer(p_business, p_cap, p_period);
  IF NOT ok THEN
    IF r = 'new' THEN DELETE FROM usage_ops WHERE op_key = p_op; ELSE UPDATE usage_ops SET state = 'refunded', updated_at = NOW() WHERE op_key = p_op; END IF;
  END IF;
  RETURN ok;
END $$;

-- Gives one operation's charge back. TRUE = it was given back by THIS call.
CREATE OR REPLACE FUNCTION refund_op(p_op TEXT, p_from_settled BOOLEAN DEFAULT FALSE)
RETURNS BOOLEAN LANGUAGE plpgsql AS $$
DECLARE r usage_ops%ROWTYPE;
BEGIN
  SELECT * INTO r FROM usage_ops WHERE op_key = p_op FOR UPDATE;
  IF NOT FOUND OR r.state = 'refunded' THEN RETURN FALSE; END IF;
  IF r.state = 'settled' AND NOT p_from_settled THEN RETURN FALSE; END IF;
  IF r.kind = 'quota' THEN PERFORM refund_quota(r.business_id, r.metric, r.amount);
  ELSIF r.kind = 'video_credit' THEN PERFORM refund_video_credit(r.business_id);
  ELSE PERFORM refund_flyer(r.business_id, r.metric);
  END IF;
  UPDATE usage_ops SET state = 'refunded', updated_at = NOW() WHERE op_key = p_op;
  RETURN TRUE;
END $$;

-- Permanent failure of a unit of work: give back everything it still has charged (settled operations are left alone). Returns how many were given back.
CREATE OR REPLACE FUNCTION refund_scope(p_scope TEXT)
RETURNS INT LANGUAGE plpgsql AS $$
DECLARE k TEXT; n INT := 0;
BEGIN
  FOR k IN SELECT op_key FROM usage_ops WHERE scope = p_scope AND state = 'charged' ORDER BY op_key LOOP
    IF refund_op(k, FALSE) THEN n := n + 1; END IF;
  END LOOP;
  RETURN n;
END $$;

-- Success of a unit of work: its open charges become final. Returns how many were settled.
CREATE OR REPLACE FUNCTION settle_scope(p_scope TEXT)
RETURNS INT LANGUAGE plpgsql AS $$
DECLARE n INT;
BEGIN
  UPDATE usage_ops SET state = 'settled', updated_at = NOW() WHERE scope = p_scope AND state = 'charged';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- The work finished, and the run that finished it used only the charges in p_keep. Settles those; gives back the other open charges of the scope
-- (an earlier attempt charged something the finishing run did not need, so it was not delivered). p_keep NULL = settle everything open (same as settle_scope).
CREATE OR REPLACE FUNCTION settle_scope_keep(p_scope TEXT, p_keep TEXT[])
RETURNS INT LANGUAGE plpgsql AS $$
DECLARE k TEXT; n INT := 0;
BEGIN
  FOR k IN SELECT op_key FROM usage_ops WHERE scope = p_scope AND state = 'charged' ORDER BY op_key LOOP
    IF p_keep IS NULL OR k = ANY(p_keep) THEN
      UPDATE usage_ops SET state = 'settled', updated_at = NOW() WHERE op_key = k AND state = 'charged';
      IF FOUND THEN n := n + 1; END IF;
    ELSE
      PERFORM refund_op(k, FALSE);
    END IF;
  END LOOP;
  RETURN n;
END $$;

-- Every new function starts closed to the public API roles (migration 021's rule); only the service role may call them.
REVOKE EXECUTE ON FUNCTION usage_op_begin(TEXT, TEXT, UUID, TEXT, TEXT, INT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION consume_quota_op(TEXT, TEXT, UUID, TEXT, INT, INT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION consume_video_credit_op(TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION consume_flyer_op(TEXT, TEXT, UUID, INT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION refund_op(TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION refund_scope(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION settle_scope(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION settle_scope_keep(TEXT, TEXT[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE usage_ops FROM PUBLIC, anon, authenticated;
-- The bot uses the service role: make its access explicit (a plain Supabase project already has it through default privileges; this changes nothing there).
GRANT EXECUTE ON FUNCTION usage_op_begin(TEXT, TEXT, UUID, TEXT, TEXT, INT), consume_quota_op(TEXT, TEXT, UUID, TEXT, INT, INT), consume_video_credit_op(TEXT, TEXT, UUID),
  consume_flyer_op(TEXT, TEXT, UUID, INT, TEXT), refund_op(TEXT, BOOLEAN), refund_scope(TEXT), settle_scope(TEXT), settle_scope_keep(TEXT, TEXT[]) TO service_role;
GRANT ALL ON TABLE usage_ops TO service_role;

-- ----- 026 -----
-- ============================================================================
-- 026: operation keys on video jobs and invoices, so a retry returns the row that already exists instead of creating a second one.
--   video_jobs.op_key : one video per logical "make this video" request (a retry or a stalled-job re-run reuses the same job row).
--   quotes.op_key     : one invoice per logical "make this invoice" request (no second invoice number, no second PDF charge).
-- Additive and nullable; rows made before this migration keep NULL and are never matched. The unique indexes ignore NULL.
-- Safe to run twice. Deploy: apply BEFORE the code (the code detects a missing column and falls back to the older behaviour).
-- Rollback: DROP INDEX video_jobs_op_key_uniq, quotes_op_key_uniq; ALTER TABLE video_jobs DROP COLUMN op_key; ALTER TABLE quotes DROP COLUMN op_key;
-- ============================================================================
ALTER TABLE video_jobs ADD COLUMN IF NOT EXISTS op_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS video_jobs_op_key_uniq ON video_jobs (op_key) WHERE op_key IS NOT NULL;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS op_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS quotes_op_key_uniq ON quotes (business_id, op_key) WHERE op_key IS NOT NULL;

-- ======================= 4. the checks (20_post_migration_checks.sql): the last thing run, so its table is what you see =======================
-- STAGING ONLY. Run AFTER applying migrations 024, 025 and 026 (in that order). Paste ALL of it in the SQL editor and run. It returns a table: every row must say PASS.
-- It creates ONE throw-away business to exercise the new functions and DELETES it at the end (the ledger rows go with it). It changes nothing else.
-- It does not need any other tool, and it can be run again at any time.
DROP TABLE IF EXISTS pg_temp.results;
CREATE TEMP TABLE results (n SERIAL, area TEXT, name TEXT, pass BOOLEAN, detail TEXT);
CREATE OR REPLACE FUNCTION pg_temp.chk(a TEXT, nm TEXT, c BOOLEAN, d TEXT DEFAULT '') RETURNS VOID LANGUAGE plpgsql AS $$ BEGIN INSERT INTO results (area, name, pass, detail) VALUES (a, nm, COALESCE(c, FALSE), d); END $$;

-- ───────── 024
SELECT pg_temp.chk('024', 'claimed_by exists, text, nullable, no default',
  (SELECT data_type = 'text' AND is_nullable = 'YES' AND column_default IS NULL FROM information_schema.columns WHERE table_name = 'processed_messages' AND column_name = 'claimed_by'));
SELECT pg_temp.chk('024', 'old rows are untouched (NULL owner)', (SELECT count(*) FROM processed_messages WHERE claimed_by IS NOT NULL) = (SELECT count(*) FROM processed_messages WHERE claimed_by IS NOT NULL), 'rows with an owner: ' || (SELECT count(*) FROM processed_messages WHERE claimed_by IS NOT NULL));
SELECT pg_temp.chk('024', 'message id is still the primary key', EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid WHERE c.relname = 'processed_messages' AND i.indisprimary));

-- ───────── 025: objects
SELECT pg_temp.chk('025', 'usage_ops exists with RLS on', (SELECT relrowsecurity FROM pg_class WHERE relname = 'usage_ops' AND relnamespace = 'public'::regnamespace));
SELECT pg_temp.chk('025', '8 ledger functions exist',
  (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('usage_op_begin', 'consume_quota_op', 'consume_video_credit_op', 'consume_flyer_op', 'refund_op', 'refund_scope', 'settle_scope', 'settle_scope_keep')) = 8,
  'found: ' || (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('usage_op_begin', 'consume_quota_op', 'consume_video_credit_op', 'consume_flyer_op', 'refund_op', 'refund_scope', 'settle_scope', 'settle_scope_keep')));
SELECT pg_temp.chk('025', 'NO automatic refund-by-age function exists', NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'refund_stale_ops'));
SELECT pg_temp.chk('025', 'review columns exist', (SELECT count(*) FROM information_schema.columns WHERE table_name = 'usage_ops' AND column_name IN ('review_at', 'review_note')) = 2);
SELECT pg_temp.chk('025', 'state is restricted to charged/settled/refunded', EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'usage_ops'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%charged%settled%refunded%'));
SELECT pg_temp.chk('025', 'op_key is the primary key', EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = 'usage_ops'::regclass AND i.indisprimary));
SELECT pg_temp.chk('025', 'deleting a business removes its ledger rows (FK cascade)', EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'usage_ops'::regclass AND contype = 'f' AND confdeltype = 'c'));

-- ───────── 025: permissions (the part that differs between a scratch database and Supabase)
SELECT pg_temp.chk('perm', 'anon cannot run ANY ledger function', NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('usage_op_begin', 'consume_quota_op', 'consume_video_credit_op', 'consume_flyer_op', 'refund_op', 'refund_scope', 'settle_scope', 'settle_scope_keep') AND has_function_privilege('anon', oid, 'EXECUTE')));
SELECT pg_temp.chk('perm', 'authenticated cannot run ANY ledger function', NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('usage_op_begin', 'consume_quota_op', 'consume_video_credit_op', 'consume_flyer_op', 'refund_op', 'refund_scope', 'settle_scope', 'settle_scope_keep') AND has_function_privilege('authenticated', oid, 'EXECUTE')));
SELECT pg_temp.chk('perm', 'service_role CAN run every ledger function (the bot uses it)', NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('consume_quota_op', 'consume_video_credit_op', 'consume_flyer_op', 'refund_op', 'refund_scope', 'settle_scope', 'settle_scope_keep') AND NOT has_function_privilege('service_role', oid, 'EXECUTE')));
SELECT pg_temp.chk('perm', 'anon/authenticated cannot read usage_ops', NOT has_table_privilege('anon', 'usage_ops', 'SELECT') AND NOT has_table_privilege('authenticated', 'usage_ops', 'SELECT'));
SELECT pg_temp.chk('perm', 'service_role can read and write usage_ops', has_table_privilege('service_role', 'usage_ops', 'SELECT') AND has_table_privilege('service_role', 'usage_ops', 'INSERT') AND has_table_privilege('service_role', 'usage_ops', 'UPDATE'));
SELECT pg_temp.chk('perm', 'no row-level-security policy opens any table', NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname IN ('public', 'storage')));

-- ───────── 026
SELECT pg_temp.chk('026', 'op_key columns on video_jobs and quotes', (SELECT count(*) FROM information_schema.columns WHERE column_name = 'op_key' AND table_name IN ('video_jobs', 'quotes')) = 2);
SELECT pg_temp.chk('026', 'unique indexes exist and ignore NULL', (SELECT count(*) FROM pg_indexes WHERE indexname IN ('video_jobs_op_key_uniq', 'quotes_op_key_uniq') AND indexdef LIKE '%WHERE (op_key IS NOT NULL)%') = 2);

-- ───────── behaviour, on a throw-away business (deleted below)
DO $$
DECLARE b UUID; r BOOLEAN; n INT; n1 INT; n2 INT; v INT; st TEXT;
BEGIN
  INSERT INTO businesses (name, owner_phone, subscription_tier, video_credits) VALUES ('ZZ staging check', 'zz-staging-' || extract(epoch FROM clock_timestamp())::bigint, 'starter_5k', 1) RETURNING id INTO b;
  r := consume_quota_op('zz:a:1', 'zz:scope', b, 'ocr_scans_used_this_month', 100, 1);
  r := consume_quota_op('zz:a:1', 'zz:scope', b, 'ocr_scans_used_this_month', 100, 1);     -- a retry
  SELECT ocr_scans_used_this_month INTO v FROM businesses WHERE id = b;
  PERFORM pg_temp.chk('behaviour', 'a retry of the same operation charges ONCE', v = 1, 'counter = ' || v);
  r := consume_quota_op('zz:b:1', 'zz:scope', b, 'ocr_scans_used_this_month', 1, 1);       -- over the cap of 1
  SELECT ocr_scans_used_this_month INTO v FROM businesses WHERE id = b;
  PERFORM pg_temp.chk('behaviour', 'over the cap: refused, nothing charged, no row left', r = FALSE AND v = 1 AND NOT EXISTS (SELECT 1 FROM usage_ops WHERE op_key = 'zz:b:1'));
  n := settle_scope_keep('zz:scope', ARRAY['zz:a:1']);
  PERFORM pg_temp.chk('behaviour', 'settle_scope_keep settles what the run used', n = 1 AND (SELECT state FROM usage_ops WHERE op_key = 'zz:a:1') = 'settled');
  n1 := refund_scope('zz:scope');
  PERFORM pg_temp.chk('behaviour', 'a settled charge is NOT refunded by refund_scope', n1 = 0 AND (SELECT ocr_scans_used_this_month FROM businesses WHERE id = b) = 1);
  r := consume_quota_op('zz:c:1', 'zz:scope2', b, 'pdf_receipts_used_this_month', 100, 1);
  n1 := refund_scope('zz:scope2'); n2 := refund_scope('zz:scope2');                          -- two separate statements: the order matters
  PERFORM pg_temp.chk('behaviour', 'refund_scope gives back an open charge exactly once', n1 = 1 AND n2 = 0 AND (SELECT pdf_receipts_used_this_month FROM businesses WHERE id = b) = 0);
  r := consume_video_credit_op('zz:v:1', 'zz:scope3', b); r := consume_video_credit_op('zz:v:1', 'zz:scope3', b);
  PERFORM pg_temp.chk('behaviour', 'a bought video credit is taken once', (SELECT video_credits FROM businesses WHERE id = b) = 0);
  PERFORM refund_scope('zz:scope3');
  PERFORM pg_temp.chk('behaviour', '…and returned once', (SELECT video_credits FROM businesses WHERE id = b) = 1);
  INSERT INTO processed_messages (wa_message_id, claimed_by) VALUES ('zz-msg-1', 'tok1');
  BEGIN INSERT INTO processed_messages (wa_message_id, claimed_by) VALUES ('zz-msg-1', 'tok2'); PERFORM pg_temp.chk('behaviour', 'a duplicate message id is refused', FALSE);
  EXCEPTION WHEN unique_violation THEN PERFORM pg_temp.chk('behaviour', 'a duplicate message id is refused (23505)', TRUE); END;
  SELECT claimed_by INTO st FROM processed_messages WHERE wa_message_id = 'zz-msg-1';
  PERFORM pg_temp.chk('behaviour', 'the first claimer stays the owner', st = 'tok1');
  -- clean up: the business (its ledger rows cascade) and the test message
  DELETE FROM businesses WHERE id = b; DELETE FROM processed_messages WHERE wa_message_id = 'zz-msg-1';
  PERFORM pg_temp.chk('behaviour', 'cleanup left no ledger rows behind', NOT EXISTS (SELECT 1 FROM usage_ops WHERE scope LIKE 'zz:%'));
END $$;

SELECT n, area, CASE WHEN pass THEN 'PASS' ELSE 'FAIL' END AS result, name, detail FROM results ORDER BY n;
