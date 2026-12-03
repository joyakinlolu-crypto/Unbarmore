-- ============================================================================
-- 030: what each shop sells and how it heard about us, collected in the first minute (3 onboarding questions).
-- The bot works without it (it skips these writes quietly until this is run). Shown to the team by the admin command NEW SHOPS.
-- Additive and safe to run twice. Run AFTER 001-029.
-- ============================================================================
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS about_business TEXT;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS heard_from TEXT;
