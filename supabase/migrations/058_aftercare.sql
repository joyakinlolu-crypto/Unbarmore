-- ============================================================================
-- 058: aftercare follow-ups.   Run AFTER 057.   Safe to run twice.
--
-- Two more kinds of owner-sent follow-up (the same tap links in the morning note, sent from the owner's own WhatsApp):
--   aftercare  3 days after a named customer (with a number) bought: "Thank you for buying the ... We hope you are enjoying it!" (once per customer per 60 days)
--   referral   only after the owner forwards a HAPPY reply from that customer: "So glad you love it! If a friend needs ..., please send them to us."
-- Until this is run, those two simply do not appear (debt and quiet-customer follow-ups keep working).
--
-- Rollback: DELETE FROM follow_ups WHERE kind IN ('aftercare', 'referral'); then put back the check with only 'debt' and 'winback'.
-- ============================================================================
ALTER TABLE follow_ups DROP CONSTRAINT IF EXISTS follow_ups_kind_check;
ALTER TABLE follow_ups ADD CONSTRAINT follow_ups_kind_check CHECK (kind IN ('debt', 'winback', 'aftercare', 'referral'));
