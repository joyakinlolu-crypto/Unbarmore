-- ============================================================================
-- 018: monthly flyer allowance per shop (flyers_used_this_month), reset by calendar month without needing the monthly cron.
-- consume_flyer returns TRUE (and counts one) while the shop is under its cap; cap < 0 = unlimited. Safe to run twice. Run AFTER 001-017.
-- ============================================================================
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS flyers_used_this_month INTEGER NOT NULL DEFAULT 0;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS flyers_period TEXT;

CREATE OR REPLACE FUNCTION consume_flyer(p_business_id UUID, p_cap INTEGER, p_period TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql AS $$
BEGIN
  UPDATE businesses SET
    flyers_used_this_month = CASE WHEN flyers_period = p_period THEN flyers_used_this_month + 1 ELSE 1 END,
    flyers_period = p_period
  WHERE id = p_business_id
    AND (p_cap < 0 OR (CASE WHEN flyers_period = p_period THEN flyers_used_this_month ELSE 0 END) < p_cap);
  RETURN FOUND;
END $$;

CREATE OR REPLACE FUNCTION refund_flyer(p_business_id UUID, p_period TEXT)
RETURNS VOID LANGUAGE sql AS $$
  UPDATE businesses SET flyers_used_this_month = GREATEST(0, flyers_used_this_month - 1) WHERE id = p_business_id AND flyers_period = p_period;
$$;

REVOKE EXECUTE ON FUNCTION consume_flyer(UUID, INTEGER, TEXT), refund_flyer(UUID, TEXT) FROM anon, authenticated, PUBLIC;
