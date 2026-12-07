-- ============================================================================
-- 034: remember whether an owner said they have staff who sell for them.   Run AFTER 001-033.   Safe to run twice.
--
-- One nullable column on businesses: 'yes' = someone else records sales, 'solo' = just the owner. NULL = never asked / never answered.
-- Used to show the right plan first (Growth carries the staff numbers) and to learn how many shops have staff. Nothing reads it for money or access.
-- The bot works WITHOUT this column (the question is still asked and answered, the answer just is not stored), so the code can go live before or after.
--
-- Rollback: ALTER TABLE businesses DROP COLUMN IF EXISTS has_staff;
-- To see the answers:  SELECT has_staff, count(*) FROM businesses GROUP BY 1 ORDER BY 2 DESC;
-- ============================================================================
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS has_staff TEXT;
ALTER TABLE businesses DROP CONSTRAINT IF EXISTS businesses_has_staff_check;
ALTER TABLE businesses ADD CONSTRAINT businesses_has_staff_check CHECK (has_staff IS NULL OR has_staff IN ('yes', 'solo'));
