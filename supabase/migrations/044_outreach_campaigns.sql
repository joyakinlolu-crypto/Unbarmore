-- ============================================================================
-- 044: outreach CAMPAIGNS.   Run AFTER 043.   Safe to run twice.
-- Lets a second brand (Acenook: Oyin Ado honey and EPO palm oil) use the same outreach engine WITHOUT mixing its leads, searches, spend or stats with Unbarmore's.
--   campaign: which brand a lead / a search run belongs to. Every existing row becomes 'unbarmore' (the column default), so nothing already there changes.
--   segment:  which product line a lead should hear about ('honey', 'palm' or 'both'); NULL for Unbarmore leads.
-- The phone number stays UNIQUE across all campaigns: a number that was messaged, opted out or flagged by one campaign is never queued by another.
-- Rollback: DROP INDEX IF EXISTS idx_outreach_leads_campaign, idx_outreach_runs_campaign;
--           ALTER TABLE outreach_leads DROP COLUMN IF EXISTS campaign, DROP COLUMN IF EXISTS segment; ALTER TABLE outreach_runs DROP COLUMN IF EXISTS campaign;
-- ============================================================================
ALTER TABLE outreach_leads ADD COLUMN IF NOT EXISTS campaign TEXT NOT NULL DEFAULT 'unbarmore';
ALTER TABLE outreach_leads ADD COLUMN IF NOT EXISTS segment  TEXT CHECK (segment IS NULL OR segment IN ('honey', 'palm', 'both'));
ALTER TABLE outreach_runs  ADD COLUMN IF NOT EXISTS campaign TEXT NOT NULL DEFAULT 'unbarmore';
CREATE INDEX IF NOT EXISTS idx_outreach_leads_campaign ON outreach_leads (campaign, status);
CREATE INDEX IF NOT EXISTS idx_outreach_runs_campaign  ON outreach_runs (campaign, started_at DESC);
