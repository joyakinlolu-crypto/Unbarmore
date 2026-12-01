-- STAGING ONLY. Undoes migrations 026, 025 and 024 (newest first). Run it, then run 20_post_migration_checks.sql (the checks must now FAIL on the removed objects),
-- then paste migrations 024, 025, 026 again and run 20_post_migration_checks.sql once more (everything must PASS again). NEVER run this on production without saying so.
-- The counters on businesses are not touched; open ledger charges would stay counted but lose their ability to be refunded automatically.
DROP INDEX IF EXISTS video_jobs_op_key_uniq; DROP INDEX IF EXISTS quotes_op_key_uniq;
ALTER TABLE video_jobs DROP COLUMN IF EXISTS op_key; ALTER TABLE quotes DROP COLUMN IF EXISTS op_key;
DROP FUNCTION IF EXISTS settle_scope_keep(TEXT, TEXT[]), settle_scope(TEXT), refund_scope(TEXT), refund_op(TEXT, BOOLEAN),
  consume_flyer_op(TEXT, TEXT, UUID, INT, TEXT), consume_video_credit_op(TEXT, TEXT, UUID), consume_quota_op(TEXT, TEXT, UUID, TEXT, INT, INT), usage_op_begin(TEXT, TEXT, UUID, TEXT, TEXT, INT);
DROP TABLE IF EXISTS usage_ops;
ALTER TABLE processed_messages DROP COLUMN IF EXISTS claimed_by;
