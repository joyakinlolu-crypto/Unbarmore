-- ============================================================================
-- 053 — Payment links that were opened (so the admin can see who tried to pay and did not)
--   One row each time a shop is given a plan payment link, from WhatsApp or from the website: which plan, which way to pay (card renews itself, transfer is a one-off),
--   how much, and Paystack's reference so a payment can be matched back to the link that produced it.
--   Nothing reads this to decide anything for a shop: it only feeds the admin "Revenue" page. Writing a row never blocks a payment.
--   Safe to run twice. Only the service role (the bot and the server side of the website) can touch it.
-- ============================================================================
CREATE TABLE IF NOT EXISTS checkout_attempts (
  id                 UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  business_id        UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  tier               TEXT NOT NULL,
  cycle              TEXT NOT NULL CHECK (cycle IN ('monthly', 'annual')),
  method             TEXT NOT NULL CHECK (method IN ('card', 'transfer')),
  source             TEXT NOT NULL CHECK (source IN ('whatsapp', 'web')),
  amount_ngn         NUMERIC(12, 2) NOT NULL,
  paystack_reference TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS checkout_attempts_created_idx ON checkout_attempts (created_at DESC);
CREATE INDEX IF NOT EXISTS checkout_attempts_business_idx ON checkout_attempts (business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS checkout_attempts_reference_idx ON checkout_attempts (paystack_reference);
ALTER TABLE checkout_attempts ENABLE ROW LEVEL SECURITY;   -- no policies: only the service role can read or write it
