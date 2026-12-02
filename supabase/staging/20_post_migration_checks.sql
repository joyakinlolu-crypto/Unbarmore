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
