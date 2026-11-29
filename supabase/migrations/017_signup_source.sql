-- ============================================================================
-- 017: where each shop came from. A WhatsApp link like  wa.me/<bot>?text=Hi%20%23fb  tags the signup "fb".
-- Admin commands: LINKS (ready-made tagged links) and SOURCES (signups, active and paid, by source). Safe to run twice. Run AFTER 001-016.
-- ============================================================================
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS signup_source TEXT;
