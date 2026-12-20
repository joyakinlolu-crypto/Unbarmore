-- ============================================================================
-- 047 — Entries made in the web app
--   Adds 'web_form' to the places an entry can come from, so the app can show "via app" and "via WhatsApp" and count both the same way.
--   Only widens a rule: every existing entry stays valid. Safe to run twice.
-- ============================================================================
ALTER TABLE transactions DROP CONSTRAINT IF EXISTS transactions_source_channel_check;
ALTER TABLE transactions ADD CONSTRAINT transactions_source_channel_check
  CHECK (source_channel IN ('whatsapp_text', 'whatsapp_voice', 'whatsapp_image', 'sms_forward', 'web_form'));
