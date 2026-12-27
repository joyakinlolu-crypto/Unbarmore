-- ============================================================================
-- 059: one product video, several sizes.   Run AFTER 001-058.   Safe to run twice.
--
-- "Palm oil, 1L 2500, 2L 4800, 3L 7000": the video shows each size with its price on the badge, and the voiceover says "from N2,500".
-- Each size is also saved as its own product ("Palm oil 1L") so a later "sold 2 palm oil 2L" records the right price.
-- Until this is run, a size list still makes a video, with the lowest price shown as "from".
--
-- Rollback: ALTER TABLE video_jobs DROP COLUMN IF EXISTS price_options;
-- ============================================================================
ALTER TABLE video_jobs ADD COLUMN IF NOT EXISTS price_options JSONB;
