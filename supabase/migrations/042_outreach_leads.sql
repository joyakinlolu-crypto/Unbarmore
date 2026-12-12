-- ============================================================================
-- 042: outreach leads (internal growth engine, V1).   Run AFTER 001-041.   Safe to run twice.
--
-- INTERNAL ONLY. Nothing in the product reads these tables, and no customer-facing feature depends on them. They hold business contacts found on Google Maps, the
-- state of a 3-step manual WhatsApp sequence (the founder taps each message; the bot never messages a lead), and what Apify cost.
--   outreach_leads : one row per business phone number. phone_e164 is UNIQUE, so a number is never queued twice. An opted-out number stays on the table forever
--                    (status 'opted_out') so a later scrape can never put it back in the queue.
--   outreach_runs  : one row per Apify run, with what it cost, so the monthly spend cap is a real number and not a guess.
--
-- Rollback: DROP TABLE IF EXISTS outreach_runs; DROP TABLE IF EXISTS outreach_leads;
-- To read it:  SELECT status, count(*) FROM outreach_leads GROUP BY 1 ORDER BY 2 DESC;
-- ============================================================================
CREATE TABLE IF NOT EXISTS outreach_leads (
    id                   UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    code                 TEXT NOT NULL UNIQUE CHECK (code ~ '^[a-z2-9]{8}$'),         -- unguessable short code used in the /o/<code> link
    business_name        TEXT NOT NULL,
    category             TEXT,
    city_area            TEXT,
    phone_e164           TEXT NOT NULL UNIQUE CHECK (phone_e164 ~ '^234[0-9]{10}$'),
    source_platform      TEXT NOT NULL DEFAULT 'google_maps' CHECK (source_platform IN ('google_maps', 'instagram')),
    source_ref           TEXT,                                                           -- the place id: the same place found twice is one lead
    last_active_signal   TIMESTAMPTZ,                                                    -- newest review/post time, when the source gave one
    is_whatsapp_valid    BOOLEAN,                                                        -- NULL = not known yet (we do not check automatically)
    sequence_step        INT NOT NULL DEFAULT 0 CHECK (sequence_step BETWEEN 0 AND 3),   -- 0 queued, 1 day-1 sent, 2 day-3 sent, 3 day-6 sent
    status               TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'active', 'replied', 'converted', 'opted_out', 'no_whatsapp', 'completed')),
    dropped_on           DATE,                                                           -- the day this lead was put in a daily drop
    dropped_step         INT CHECK (dropped_step BETWEEN 1 AND 3),                       -- which message that drop asked for
    drop_no              INT,                                                            -- its number in that drop (so "REPLIED 3" works)
    opened_at            TIMESTAMPTZ,                                                    -- first time the link was opened
    last_opened_at       TIMESTAMPTZ,
    last_contacted_at    TIMESTAMPTZ,
    next_followup_at     TIMESTAMPTZ,
    opt_out_reason       TEXT,
    converted_user_id    UUID REFERENCES business_users(id) ON DELETE SET NULL,
    converted_business_id UUID REFERENCES businesses(id) ON DELETE SET NULL,
    converted_at         TIMESTAMPTZ,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_outreach_leads_source ON outreach_leads (source_platform, source_ref) WHERE source_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_outreach_leads_queue ON outreach_leads (status, created_at);
CREATE INDEX IF NOT EXISTS idx_outreach_leads_followup ON outreach_leads (status, next_followup_at) WHERE next_followup_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_outreach_leads_drop ON outreach_leads (dropped_on, drop_no);
ALTER TABLE outreach_leads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON outreach_leads FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS outreach_runs (
    id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    query         TEXT NOT NULL,
    apify_run_id  TEXT,
    status        TEXT NOT NULL DEFAULT 'started',
    items_found   INT NOT NULL DEFAULT 0,
    leads_added   INT NOT NULL DEFAULT 0,
    usd           NUMERIC(8, 4) NOT NULL DEFAULT 0,
    started_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_outreach_runs_started ON outreach_runs (started_at DESC);
ALTER TABLE outreach_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON outreach_runs FROM anon, authenticated;
