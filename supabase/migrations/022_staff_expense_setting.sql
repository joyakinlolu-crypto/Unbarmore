-- ============================================================================
-- 022: one owner-controlled switch: may this shop's STAFF record expenses and restock (stock purchases) on WhatsApp?
-- Default FALSE. The bot treats a missing or unreadable column as "no", so running this later is safe. Safe to run twice. Run AFTER 001-021.
-- Only the owner can change it (the STAFF EXPENSES ON / OFF command, refused to staff in the bot).
-- ============================================================================
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS staff_can_record_expenses_and_restock BOOLEAN NOT NULL DEFAULT FALSE;
