-- ============================================================================
-- 021: close every function to the public API roles.
-- Why: the revokes in 001 and 002 removed access from anon/authenticated but NOT from PUBLIC, and the revoke lines at the end of 018 and 019
-- were never applied in production, so 12 functions stayed callable by anyone holding the project's anon key. Found in the Stage 1A audit and fixed by
-- hand on production; this file makes a fresh setup match. Safe to run twice. Run AFTER 001-020.
-- The bot and the website use the service role, which keeps its own access, so nothing about how they work changes.
-- ============================================================================

-- refund_flyer (from 018) was also missing in production. Without it a failed flyer drawing could not give the shop its flyer back.
CREATE OR REPLACE FUNCTION refund_flyer(p_business_id UUID, p_period TEXT)
RETURNS VOID LANGUAGE sql AS $$
  UPDATE businesses SET flyers_used_this_month = GREATEST(0, flyers_used_this_month - 1) WHERE id = p_business_id AND flyers_period = p_period;
$$;

-- Every existing function: nobody but the service role (and the database owner) may call it.
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;

-- New functions created by the SQL editor or a migration start closed to anon/authenticated.
-- NOTE: PostgreSQL still grants new functions to PUBLIC by default, so every future migration that creates a function must also run
--   REVOKE EXECUTE ON FUNCTION name(args) FROM PUBLIC, anon, authenticated;
-- supabase/tests/021_privileges_test.sql fails if one is forgotten.
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon, authenticated;
