-- ============================================================================
-- 040: MY BILLS part 2 (payments).   Run AFTER 001-039.   Safe to run twice.
--
-- A bill's payments are ORDINARY expense rows in the existing transactions ledger. This migration only adds the link between a payment and the bill period
-- it pays, so there is no second ledger and no second set of numbers:
--   recurring_occurrences : one row per bill period that has been acted on (paid, part-paid, skipped, closed). Created lazily, never by a timer.
--   transactions.recurring_occurrence_id : NULL for every existing row and every ordinary entry; set only on an expense that pays a bill.
-- What a bill still owes is always COMPUTED from the confirmed payments linked to it, so undoing a payment reopens the bill by itself.
-- Reports, profit and cash read transactions exactly as before: an expense is counted once, whether or not it is linked.
--
-- Rollback (in this order):
--   ALTER TABLE transactions DROP COLUMN IF EXISTS recurring_occurrence_id;
--   DROP TABLE IF EXISTS recurring_occurrences;
--   ALTER TABLE recurring_bills DROP COLUMN IF EXISTS tracking_from;
-- ============================================================================
ALTER TABLE recurring_bills ADD COLUMN IF NOT EXISTS tracking_from DATE NOT NULL DEFAULT CURRENT_DATE;   -- no warnings about periods before the bill was set up

CREATE TABLE IF NOT EXISTS recurring_occurrences (
    id                   UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    bill_id              UUID NOT NULL REFERENCES recurring_bills(id) ON DELETE CASCADE,
    business_id          UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    due_date             DATE NOT NULL,
    expected_amount_ngn  NUMERIC(14, 2) NOT NULL CHECK (expected_amount_ngn > 0 AND expected_amount_ngn <= 1000000000),   -- what was expected when this period started (a later rent increase does not change it)
    status               TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'skipped')),
    closed               BOOLEAN NOT NULL DEFAULT FALSE,          -- the owner says this period is finished even if less was paid (an "about" bill, or a landlord who accepted less)
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (bill_id, due_date)
);
CREATE INDEX IF NOT EXISTS idx_recurring_occurrences_business ON recurring_occurrences (business_id, due_date);
ALTER TABLE recurring_occurrences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON recurring_occurrences FROM anon, authenticated;

ALTER TABLE transactions ADD COLUMN IF NOT EXISTS recurring_occurrence_id UUID REFERENCES recurring_occurrences(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_transactions_occurrence ON transactions (recurring_occurrence_id) WHERE recurring_occurrence_id IS NOT NULL;
