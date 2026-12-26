-- ============================================================================
-- 057: follow-ups the owner sends from their own WhatsApp.   Run AFTER 001-056.   Safe to run twice.
--
-- The morning note gives each person who owes money (or went quiet 30-60 days ago) a ready message and a tap link. The link passes through the bot server
-- once (/f/<token>) so we know the owner sent it: that person is then not suggested again for a few days (3 for a debt, 14 for a quiet customer).
-- The message is sent BY THE OWNER, from their own WhatsApp: Unbarmore never messages a shop's customer. No template, no Meta charge.
-- Until this is run, the morning note still shows the links (plain WhatsApp links), it just can not remember who was messaged.
--
-- Rollback: DROP TABLE IF EXISTS follow_ups;
-- ============================================================================
CREATE TABLE IF NOT EXISTS follow_ups (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    customer_id UUID REFERENCES customers(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('debt', 'winback')),
    token TEXT NOT NULL UNIQUE,
    phone TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    tapped_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_follow_ups_recent ON follow_ups (business_id, tapped_at DESC);
ALTER TABLE follow_ups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON follow_ups FROM anon, authenticated;
