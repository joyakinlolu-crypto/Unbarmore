-- ============================================================================
-- 039: MY BILLS (recurring bills, part 1).   Run AFTER 001-038.   Safe to run twice.
--
-- A "bill" is a TEMPLATE the owner sets up: shop rent, a salary, the generator fuel. It says what is expected and how often.
-- It is NEVER money spent. Nothing here is an expense, nothing here touches the transactions ledger, and no report reads it:
-- profit, cash and every statement are exactly what they were. (Paying a bill, which records a normal expense, comes in part 2.)
--
-- Rollback: DROP TABLE IF EXISTS recurring_bills;
-- To read it:  SELECT name, expected_amount_ngn, frequency, next_due_date, status FROM recurring_bills WHERE business_id = '<id>' ORDER BY next_due_date;
-- ============================================================================
CREATE TABLE IF NOT EXISTS recurring_bills (
    id                   UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    business_id          UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    name                 TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 60),
    name_key             TEXT GENERATED ALWAYS AS (lower(regexp_replace(trim(name), '\s+', ' ', 'g'))) STORED,
    category             TEXT NOT NULL DEFAULT 'Other' CHECK (category IN ('Fuel/Diesel','Logistics/Dispatch','Rent/Utilities','Salaries','Data/Airtime','Packaging','Marketing','Food','Bank/POS charges','Repairs','Taxes/Levies','Other')),
    expected_amount_ngn  NUMERIC(14, 2) NOT NULL CHECK (expected_amount_ngn > 0 AND expected_amount_ngn <= 1000000000),
    amount_is_estimate   BOOLEAN NOT NULL DEFAULT FALSE,          -- "about 20k" (electricity): the real payment records the real amount
    frequency            TEXT NOT NULL CHECK (frequency IN ('weekly', 'monthly', 'quarterly', 'half_yearly', 'yearly')),
    next_due_date        DATE NOT NULL,
    anchor_day           SMALLINT NOT NULL CHECK (anchor_day BETWEEN 1 AND 31),   -- the day of the month it falls on, so 31 Jan -> 28 Feb -> 31 Mar
    ends_on              DATE,                                    -- last day of a lease/contract, if there is one
    status               TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'cancelled')),
    created_by_user_id   UUID REFERENCES business_users(id),
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- One live bill per name per shop (a cancelled one does not block the name being used again).
CREATE UNIQUE INDEX IF NOT EXISTS uq_recurring_bills_active_name ON recurring_bills (business_id, name_key) WHERE status <> 'cancelled';
CREATE INDEX IF NOT EXISTS idx_recurring_bills_due ON recurring_bills (business_id, status, next_due_date);
ALTER TABLE recurring_bills ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON recurring_bills FROM anon, authenticated;
