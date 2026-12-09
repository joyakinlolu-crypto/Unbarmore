-- ============================================================================
-- 038: your own brand colour.   Run AFTER 001-037.   Safe to run twice.
--
-- One nullable column: the shop's brand colour on receipts, invoices and template flyers (Starter and Growth only; the bot checks the plan when it draws).
-- NULL = the default green. Only the nine pre-checked colours are allowed, so a bad value can never reach a document.
-- Nothing else changes. If the column is missing, "BRAND COLOUR" says it is not ready yet and documents stay green.
--
-- Rollback: ALTER TABLE businesses DROP COLUMN IF EXISTS brand_color;
-- ============================================================================
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS brand_color TEXT;
ALTER TABLE businesses DROP CONSTRAINT IF EXISTS businesses_brand_color_check;
ALTER TABLE businesses ADD CONSTRAINT businesses_brand_color_check
    CHECK (brand_color IS NULL OR brand_color IN ('royal_blue', 'navy', 'gold', 'red', 'green', 'wine', 'orange', 'purple', 'black'));
