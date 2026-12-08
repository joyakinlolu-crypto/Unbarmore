-- ============================================================================
-- 035: owner feedback.   Run AFTER 001-034.   Safe to run twice.
--
-- One row per answer an owner gives when the bot asks "how is it going?" (day 7), "what stopped you?" (a shop that has not started), "what would make you pay?"
-- (day 21), or when they type FEEDBACK. Every answer is ALSO sent to the admin phone at once, so nothing waits on this table: the bot works without it
-- (answers are still forwarded; only the history list, FEEDBACK LIST, needs it).
--
-- Rollback: DROP TABLE IF EXISTS feedback;
-- To read it:  SELECT created_at, stage, rating, choice, message, tier FROM feedback ORDER BY created_at DESC LIMIT 50;
-- ============================================================================
CREATE TABLE IF NOT EXISTS feedback (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    stage TEXT NOT NULL CHECK (stage IN ('d7', 'd7_why', 'stuck', 'stuck_why', 'd21', 'd21_why', 'free')),
    rating TEXT,           -- d7: good | ok | bad
    choice TEXT,           -- stuck: time | how | fit;  d21: voice | debts | videos | staff | invoices | nothing
    message TEXT,          -- what they typed or said
    tier TEXT,             -- their plan when they answered
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback (created_at DESC);
ALTER TABLE feedback ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON feedback FROM anon, authenticated;
