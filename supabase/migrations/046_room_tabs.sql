-- ============================================================================
-- 046 — Room tabs and sections (for guest houses, and any shop that keeps a running bill)
--   • businesses.tabs_enabled: OFF for every shop; an admin turns it on for one shop (TABS ON 0801…). Nothing changes for any other shop.
--   • tabs: one running bill per guest ("Room 4"). Charges (tab_items) and deposits (tab_payments) are insert-only, so two staff members adding at once never overwrite each other.
--   • Nothing touches the money books until checkout: then the tab becomes ordinary ledger entries (transactions), each carrying its section, the tab and the room label.
--   • A deposit is money held, not income: it is counted when the tab is closed.
-- Written only by the bot (service role). Run AFTER 001–045. Safe to run twice.
-- ============================================================================

ALTER TABLE businesses ADD COLUMN IF NOT EXISTS tabs_enabled BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS tabs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  label TEXT NOT NULL CHECK (length(label) BETWEEN 2 AND 24),            -- "Room 4"
  label_key TEXT NOT NULL CHECK (length(label_key) BETWEEN 2 AND 24),    -- "room4": how a room is matched, whatever the capital letters or spaces
  guest_name TEXT CHECK (guest_name IS NULL OR length(guest_name) BETWEEN 2 AND 60),
  expected_end DATE,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'cancelled')),
  opened_by_user_id UUID REFERENCES business_users(id),
  closed_by_user_id UUID REFERENCES business_users(id),
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ,
  checkout_batch_id UUID
);
-- One OPEN tab per room: a second "open Room 4" while Room 4 is open is refused by the database itself, even if two phones send it together.
CREATE UNIQUE INDEX IF NOT EXISTS tabs_one_open_per_room ON tabs (business_id, label_key) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS tabs_by_business ON tabs (business_id, status, opened_at DESC);

CREATE TABLE IF NOT EXISTS tab_items (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tab_id UUID NOT NULL REFERENCES tabs(id) ON DELETE CASCADE,
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  item TEXT NOT NULL CHECK (length(item) BETWEEN 1 AND 80),
  qty NUMERIC(12, 2) NOT NULL CHECK (qty > 0),
  unit_ngn NUMERIC(14, 2) NOT NULL CHECK (unit_ngn >= 0),
  amount_ngn NUMERIC(14, 2) NOT NULL CHECK (amount_ngn >= 0),
  section TEXT NOT NULL CHECK (section IN ('Rooms', 'Food', 'Bar', 'Other')),
  added_by_user_id UUID REFERENCES business_users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  voided_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS tab_items_by_tab ON tab_items (tab_id, created_at);

CREATE TABLE IF NOT EXISTS tab_payments (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tab_id UUID NOT NULL REFERENCES tabs(id) ON DELETE CASCADE,
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  amount_ngn NUMERIC(14, 2) NOT NULL CHECK (amount_ngn > 0),
  method TEXT NOT NULL CHECK (method IN ('transfer', 'cash', 'pos')),
  added_by_user_id UUID REFERENCES business_users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS tab_payments_by_tab ON tab_payments (tab_id, created_at);

-- Each ledger entry made at checkout remembers its tab, its section and the room, for the section split and the accountant's Sheet.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS tab_id UUID REFERENCES tabs(id);
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS section TEXT CHECK (section IS NULL OR section IN ('Rooms', 'Food', 'Bar', 'Other'));
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS tab_label TEXT;
CREATE INDEX IF NOT EXISTS transactions_by_section ON transactions (business_id, section, transaction_date) WHERE section IS NOT NULL;

ALTER TABLE tabs ENABLE ROW LEVEL SECURITY;                  -- no policies: only the service role (the bot) can touch them
ALTER TABLE tab_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE tab_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tabs, tab_items, tab_payments FROM anon, authenticated, PUBLIC;
