-- ============================================================================
-- 036: price inquiries (the inquiry notebook).   Run AFTER 001-035.   Safe to run twice.
--
-- An owner tells the bot "Chinedu asked for 3 bags of rice, I said 30k each"; it is kept here, followed up in the morning note, and closed when the person buys.
-- Nothing else reads or changes money: this table never touches the ledger. The bot says "needs a quick update" (and the admin is told) until it exists.
--
-- Rollback: DROP TABLE IF EXISTS inquiries;
-- ============================================================================
CREATE TABLE IF NOT EXISTS inquiries (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    customer_name TEXT,                               -- NULL = the owner did not know (or has not said) who it is: nobody is forced to give a name
    customer_key TEXT,                                -- lower-case, single spaces: how a later sale to the same person is matched (NULL when unnamed)
    customer_phone TEXT CHECK (customer_phone IS NULL OR customer_phone ~ '^[0-9]{10,15}$'),
    item TEXT NOT NULL,                               -- what they asked about, in the owner's words
    quoted_ngn NUMERIC(14, 2) CHECK (quoted_ngn IS NULL OR quoted_ngn >= 0),   -- the price the owner gave, if any
    note TEXT,
    snippet TEXT,                                     -- what the customer actually wrote (a forwarded message), first 300 characters
    forwarded BOOLEAN NOT NULL DEFAULT FALSE,         -- came in as a forwarded message or a chat screenshot, not told by the owner
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'won', 'lost')),
    source TEXT NOT NULL DEFAULT 'text' CHECK (source IN ('text', 'voice')),
    next_follow_up_on DATE,                           -- the morning a follow-up is due (Lagos date)
    nudges_sent INT NOT NULL DEFAULT 0,
    won_ngn NUMERIC(14, 2),                           -- what the sale was worth when it closed as won
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    closed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_inquiries_open ON inquiries (business_id, next_follow_up_on) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_inquiries_biz_created ON inquiries (business_id, created_at DESC);
ALTER TABLE inquiries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON inquiries FROM anon, authenticated;
