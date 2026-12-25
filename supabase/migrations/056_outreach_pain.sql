-- ============================================================================
-- 056: which pain each outreach lead picked.   Run AFTER 042-044.   Safe to run twice.
--
-- When the founder records a lead's answer ("REPLY 31 1", "REPLY Jady 1 and 3"), the bot now keeps WHAT they picked, by meaning, not by number
-- (the same number means different things for shops and for order-based work, and for leads asked the older question):
--   alert, prices, debts (shops) · balance, asked, receipt (order-based work) · profit (the older question)
-- Several are kept with a comma, in the order they chose: 'alert,debts'. Send PAINS to the bot from the prospecting line to see the counts.
-- Until this is run, replies work exactly as before; only the saved answer waits.
--
-- Rollback: ALTER TABLE outreach_leads DROP COLUMN IF EXISTS pain_picked, DROP COLUMN IF EXISTS pain_at;
-- ============================================================================
ALTER TABLE outreach_leads ADD COLUMN IF NOT EXISTS pain_picked TEXT;
ALTER TABLE outreach_leads ADD COLUMN IF NOT EXISTS pain_at TIMESTAMPTZ;
