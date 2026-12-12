-- ============================================================================
-- 043: remember which search found each outreach lead.   Run AFTER 042.   Safe to run twice.
-- One nullable column. It lets OUTREACH STATS show, per search ("fashion designers in Bodega"), how many leads it found and how many replied and signed up,
-- so the next searches go where it works. Leads saved before this keep NULL.
-- Rollback: ALTER TABLE outreach_leads DROP COLUMN IF EXISTS search_query;
-- ============================================================================
ALTER TABLE outreach_leads ADD COLUMN IF NOT EXISTS search_query TEXT;
CREATE INDEX IF NOT EXISTS idx_outreach_leads_search ON outreach_leads (search_query) WHERE search_query IS NOT NULL;
