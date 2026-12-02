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
