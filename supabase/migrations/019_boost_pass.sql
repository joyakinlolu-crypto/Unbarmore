-- ============================================================================
-- 019: Boost pass. A free-plan shop can pay a small amount (₦1,000 / ₦2,000) for a few days of Starter-style features, then pay again when it ends.
-- boost_until is the end of the pass. extend_boost adds days (stacking on any time already left). Safe to run twice. Run AFTER 001-018.
-- ============================================================================
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS boost_until TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION extend_boost(p_business_id UUID, p_days INTEGER)
RETURNS TIMESTAMPTZ LANGUAGE plpgsql AS $$
DECLARE v TIMESTAMPTZ;
BEGIN
  UPDATE businesses SET boost_until = GREATEST(COALESCE(boost_until, NOW()), NOW()) + make_interval(days => p_days)
  WHERE id = p_business_id RETURNING boost_until INTO v;
  RETURN v;
END $$;

REVOKE EXECUTE ON FUNCTION extend_boost(UUID, INTEGER) FROM anon, authenticated, PUBLIC;
