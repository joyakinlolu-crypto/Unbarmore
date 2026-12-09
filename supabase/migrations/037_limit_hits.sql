-- ============================================================================
-- 037: limit hits.   Run AFTER 001-036.   Safe to run twice.
--
-- One row each time a shop reaches a plan limit (videos, flyers, screenshot checks, receipts, entries, voice notes...), at most once per shop, limit and day.
-- It exists for ONE reason: to see how many shops hit a limit in their first 1-3 days and how many of those then paid (the WEEKLY report reads it).
-- It changes no behaviour. The bot works without it: if the table is missing, hits are simply not recorded.
--
-- Rollback: DROP TABLE IF EXISTS limit_hits;
-- To read it:  SELECT metric, COUNT(*) FROM limit_hits WHERE created_at > now() - interval '7 days' GROUP BY metric ORDER BY 2 DESC;
-- ============================================================================
CREATE TABLE IF NOT EXISTS limit_hits (
    business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    metric      TEXT NOT NULL,            -- videos_used_this_month | videos_per_day | flyers | ai_poster_credit | ocr_scans_used_this_month | ...
    day         DATE NOT NULL,            -- Nigerian calendar day of the first hit that day
    tier        TEXT NOT NULL,            -- the plan they were on
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (business_id, metric, day)
);
CREATE INDEX IF NOT EXISTS idx_limit_hits_created ON limit_hits (created_at DESC);
ALTER TABLE limit_hits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON limit_hits FROM anon, authenticated;
