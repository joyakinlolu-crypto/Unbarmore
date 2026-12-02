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
