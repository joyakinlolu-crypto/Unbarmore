-- STAGING ONLY (project unbarmore-staging, ref kotqgajdvcnmidjzxngi). Never paste into any other project.
-- Bootstrap part 4 of 4: builds the same tables and functions as production, from migrations 014 to 027. Run parts 1,2,3,4 in order, each once. Generated; do not edit.

-- ======================= 014_founding_price.sql =======================
-- ============================================================================
-- 014: Founding-shop price. A shop the admin marks as "founding" pays a locked monthly price for Growth until founding_until.
-- Admin sets it from WhatsApp: FOUNDING 08012345678. Safe to run twice. Run AFTER 001-013.
-- ============================================================================
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS founding_price_ngn INTEGER CHECK (founding_price_ngn IS NULL OR founding_price_ngn >= 1000);
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS founding_until TIMESTAMPTZ;

-- ======================= 015_video_results.sql =======================
-- ============================================================================
-- 015: "Did this video bring you a customer?" Three days after a video is made we ask once; the answer is stored here.
-- result: 'yes' (a customer came) | 'no' (posted it, nobody came) | 'unposted' (never posted it). Safe to run twice. Run AFTER 001-014.
-- ============================================================================
ALTER TABLE video_jobs ADD COLUMN IF NOT EXISTS followup_sent_at TIMESTAMPTZ;
ALTER TABLE video_jobs ADD COLUMN IF NOT EXISTS result TEXT CHECK (result IS NULL OR result IN ('yes', 'no', 'unposted'));
ALTER TABLE video_jobs ADD COLUMN IF NOT EXISTS result_at TIMESTAMPTZ;

-- ======================= 016_help_events.sql =======================
-- ============================================================================
-- 016: what people get stuck on. One row each time someone opens a help topic or asks for a person.
-- Lets the admin see the top problems (SCORECARD) so the product can fix them. Safe to run twice. Run AFTER 001-015.
-- ============================================================================
CREATE TABLE IF NOT EXISTS help_events (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  business_id UUID REFERENCES businesses(id) ON DELETE CASCADE,
  topic TEXT NOT NULL,
  escalated BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_help_events_day ON help_events (created_at DESC);
ALTER TABLE help_events ENABLE ROW LEVEL SECURITY;   -- server (service role) only; no public policy

-- ======================= 017_signup_source.sql =======================
-- ============================================================================
-- 017: where each shop came from. A WhatsApp link like  wa.me/<bot>?text=Hi%20%23fb  tags the signup "fb".
-- Admin commands: LINKS (ready-made tagged links) and SOURCES (signups, active and paid, by source). Safe to run twice. Run AFTER 001-016.
-- ============================================================================
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS signup_source TEXT;

-- ======================= 018_flyer_limits.sql =======================
-- ============================================================================
-- 018: monthly flyer allowance per shop (flyers_used_this_month), reset by calendar month without needing the monthly cron.
-- consume_flyer returns TRUE (and counts one) while the shop is under its cap; cap < 0 = unlimited. Safe to run twice. Run AFTER 001-017.
-- ============================================================================
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS flyers_used_this_month INTEGER NOT NULL DEFAULT 0;
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS flyers_period TEXT;

CREATE OR REPLACE FUNCTION consume_flyer(p_business_id UUID, p_cap INTEGER, p_period TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql AS $$
BEGIN
  UPDATE businesses SET
    flyers_used_this_month = CASE WHEN flyers_period = p_period THEN flyers_used_this_month + 1 ELSE 1 END,
    flyers_period = p_period
  WHERE id = p_business_id
    AND (p_cap < 0 OR (CASE WHEN flyers_period = p_period THEN flyers_used_this_month ELSE 0 END) < p_cap);
  RETURN FOUND;
END $$;

CREATE OR REPLACE FUNCTION refund_flyer(p_business_id UUID, p_period TEXT)
RETURNS VOID LANGUAGE sql AS $$
  UPDATE businesses SET flyers_used_this_month = GREATEST(0, flyers_used_this_month - 1) WHERE id = p_business_id AND flyers_period = p_period;
$$;

REVOKE EXECUTE ON FUNCTION consume_flyer(UUID, INTEGER, TEXT), refund_flyer(UUID, TEXT) FROM anon, authenticated, PUBLIC;

-- ======================= 019_boost_pass.sql =======================
-- ============================================================================
-- 019: Boost pass. A free-plan shop can pay a small amount (₦1,000 / ₦2,000) for a few days of Starter-style features, then pay again when it ends.
-- boost_until is the end of the pass. extend_boost adds days (stacking on any time already left). Safe to run twice. Run AFTER 001-018.
-- ============================================================================
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS boost_until TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION extend_boost(p_business_id UUID, p_days INTEGER)
RETURNS TIMESTAMPTZ LANGUAGE plpgsql AS $$
DECLARE v TIMESTAMPTZ;
BEGIN
  UPDATE businesses SET boost_until = GREATEST(COALESCE(boost_until, NOW()), NOW()) + make_interval(days => p_days)
  WHERE id = p_business_id RETURNING boost_until INTO v;
  RETURN v;
END $$;

REVOKE EXECUTE ON FUNCTION extend_boost(UUID, INTEGER) FROM anon, authenticated, PUBLIC;

-- ======================= 020_referral_rewards.sql =======================
-- ============================================================================
-- 020: Referral reward follows the new prices (about 20% of the first payment).
--   Starter (₦10,000) referral pays the referrer ₦2,000; Growth (₦25,000) pays ₦5,000. Keep in sync with REFERRAL.REWARD_BY_TIER in src/config/plans.ts.
--   Same function signature as 009, so CREATE OR REPLACE is enough. Safe to run twice. Run AFTER 001-019.
-- ============================================================================
CREATE OR REPLACE FUNCTION apply_subscription_payment(
  p_billing_event_id UUID, p_business_id UUID, p_tier TEXT, p_cycle TEXT,
  p_amount_ngn NUMERIC, p_wallet_applied NUMERIC DEFAULT 0)
RETURNS TABLE (processed BOOLEAN, referrer_id UUID, referral_credited BOOLEAN, reward_ngn NUMERIC)
LANGUAGE plpgsql AS $$
DECLARE
  b businesses%ROWTYPE;
  credited BOOLEAN := FALSE;
  reward NUMERIC := 0;
BEGIN
  UPDATE billing_events SET processed_at = NOW() WHERE id = p_billing_event_id AND processed_at IS NULL;
  IF NOT FOUND THEN
    RETURN QUERY SELECT FALSE, NULL::UUID, FALSE, 0::NUMERIC; RETURN;
  END IF;

  SELECT * INTO b FROM businesses WHERE id = p_business_id FOR UPDATE;

  UPDATE businesses SET
    subscription_tier = p_tier,
    billing_cycle = p_cycle,
    subscription_expires_at = GREATEST(subscription_expires_at, NOW())
                              + CASE WHEN p_cycle = 'annual' THEN INTERVAL '365 days' ELSE INTERVAL '30 days' END,
    videos_used_this_month = 0, ocr_scans_used_this_month = 0, tx_logged_this_month = 0,
    pdf_receipts_used_this_month = 0, ceo_reports_used_this_month = 0, usage_period_start = CURRENT_DATE,
    updated_at = NOW()
  WHERE id = p_business_id;

  IF p_wallet_applied > 0 THEN
    UPDATE businesses SET referral_wallet_ngn = GREATEST(0, referral_wallet_ngn - p_wallet_applied) WHERE id = p_business_id;
    INSERT INTO referral_ledger (business_id, entry_type, amount_ngn, notes)
      VALUES (p_business_id, 'subscription_discount', -p_wallet_applied, 'billing_event ' || p_billing_event_id);
  END IF;
  IF b.referred_by_business_id IS NOT NULL AND NOT b.referral_reward_paid AND (p_amount_ngn + p_wallet_applied) >= 5000 THEN
    reward := CASE p_tier WHEN 'growth_15k' THEN 5000 WHEN 'starter_5k' THEN 2000 ELSE 0 END;
    IF reward > 0 THEN
      UPDATE businesses SET referral_wallet_ngn = referral_wallet_ngn + reward, updated_at = NOW() WHERE id = b.referred_by_business_id;
      UPDATE businesses SET referral_reward_paid = TRUE WHERE id = p_business_id;
      INSERT INTO referral_ledger (business_id, related_business_id, entry_type, amount_ngn, notes)
        VALUES (b.referred_by_business_id, p_business_id, 'referrer_bonus', reward, 'billing_event ' || p_billing_event_id);
      credited := TRUE;
    END IF;
  END IF;

  RETURN QUERY SELECT TRUE, b.referred_by_business_id, credited, reward;
END $$;

REVOKE EXECUTE ON FUNCTION apply_subscription_payment(UUID, UUID, TEXT, TEXT, NUMERIC, NUMERIC) FROM anon, authenticated, PUBLIC;

-- ======================= 021_lock_down_functions.sql =======================
-- ============================================================================
-- 021: close every function to the public API roles.
-- Why: the revokes in 001 and 002 removed access from anon/authenticated but NOT from PUBLIC, and the revoke lines at the end of 018 and 019
-- were never applied in production, so 12 functions stayed callable by anyone holding the project's anon key. Found in the Stage 1A audit and fixed by
-- hand on production; this file makes a fresh setup match. Safe to run twice. Run AFTER 001-020.
-- The bot and the website use the service role, which keeps its own access, so nothing about how they work changes.
-- ============================================================================

-- refund_flyer (from 018) was also missing in production. Without it a failed flyer drawing could not give the shop its flyer back.
CREATE OR REPLACE FUNCTION refund_flyer(p_business_id UUID, p_period TEXT)
RETURNS VOID LANGUAGE sql AS $$
  UPDATE businesses SET flyers_used_this_month = GREATEST(0, flyers_used_this_month - 1) WHERE id = p_business_id AND flyers_period = p_period;
$$;

-- Every existing function: nobody but the service role (and the database owner) may call it.
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;

-- New functions created by the SQL editor or a migration start closed to anon/authenticated.
-- NOTE: PostgreSQL still grants new functions to PUBLIC by default, so every future migration that creates a function must also run
--   REVOKE EXECUTE ON FUNCTION name(args) FROM PUBLIC, anon, authenticated;
-- supabase/tests/021_privileges_test.sql fails if one is forgotten.
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon, authenticated;

-- ======================= 022_staff_expense_setting.sql =======================
-- ============================================================================
-- 022: one owner-controlled switch: may this shop's STAFF record expenses and restock (stock purchases) on WhatsApp?
-- Default FALSE. The bot treats a missing or unreadable column as "no", so running this later is safe. Safe to run twice. Run AFTER 001-021.
-- Only the owner can change it (the STAFF EXPENSES ON / OFF command, refused to staff in the bot).
-- ============================================================================
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS staff_can_record_expenses_and_restock BOOLEAN NOT NULL DEFAULT FALSE;

-- ======================= 027_web_sessions.sql =======================
-- ============================================================================
-- 027: website sessions you can see and end, one per device.
-- Until now a login was only a signed cookie: it could not be ended from the server, so "log out" only removed it from the phone that pressed the button.
-- This adds a row per login (web_sessions). The cookie carries the row's id; every request checks the row, so ending a row ends that device at once.
-- `business_users.sessions_valid_after` is for cookies issued BEFORE this migration (they have no row): "log out everywhere" sets it, and the app refuses
-- older cookies. Safe to run twice. Run AFTER 001-022 (does not depend on 024-026).
-- ROLLBACK (see docs/WEB_SESSIONS.md): DROP FUNCTION ...; DROP TABLE web_sessions; ALTER TABLE business_users DROP COLUMN sessions_valid_after;
--   then redeploy the previous web build. Anyone holding a session-id cookie must log in again (a cookie with a session id is refused when the table is gone).
-- ============================================================================

ALTER TABLE business_users ADD COLUMN IF NOT EXISTS sessions_valid_after TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS web_sessions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES business_users(id) ON DELETE CASCADE,
  business_id   UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL,            -- the absolute cap (login + 90 days): sliding renewal never goes past this
  revoked_at    TIMESTAMPTZ,
  revoked_reason TEXT,
  device_label  TEXT                              -- e.g. "Chrome on Android phone". No IP address, no raw user-agent.
);
CREATE INDEX IF NOT EXISTS web_sessions_user_idx ON web_sessions (user_id, revoked_at, expires_at);

-- Only the service role (the website's server) may touch it. RLS on with no policies = nobody else can read a row.
ALTER TABLE web_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE web_sessions FROM PUBLIC, anon, authenticated;

-- Start a session. Only for an active owner of that business. Keeps at most 20 live sessions per user (the oldest is ended) and deletes rows
-- that ended more than 30 days ago.
CREATE OR REPLACE FUNCTION create_web_session(p_user_id UUID, p_business_id UUID, p_device_label TEXT, p_absolute_days INT DEFAULT 90)
RETURNS UUID LANGUAGE plpgsql AS $$
DECLARE v_id UUID;
BEGIN
  PERFORM 1 FROM business_users WHERE id = p_user_id AND business_id = p_business_id AND is_active AND role = 'owner' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not an active owner of this business'; END IF;
  DELETE FROM web_sessions WHERE user_id = p_user_id AND (expires_at < now() - interval '30 days' OR revoked_at < now() - interval '30 days');
  UPDATE web_sessions SET revoked_at = now(), revoked_reason = 'too_many_devices'
   WHERE id IN (SELECT id FROM web_sessions WHERE user_id = p_user_id AND revoked_at IS NULL AND expires_at > now() ORDER BY last_seen_at DESC OFFSET 19);
  INSERT INTO web_sessions (user_id, business_id, expires_at, device_label)
  VALUES (p_user_id, p_business_id, now() + make_interval(days => LEAST(GREATEST(p_absolute_days, 1), 180)), LEFT(p_device_label, 80))
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- End one session. Scoped to the user, so one customer can never end another customer's session. True = something was ended now.
CREATE OR REPLACE FUNCTION revoke_web_session(p_user_id UUID, p_session_id UUID, p_reason TEXT DEFAULT 'user')
RETURNS BOOLEAN LANGUAGE plpgsql AS $$
DECLARE n INT;
BEGIN
  UPDATE web_sessions SET revoked_at = now(), revoked_reason = p_reason WHERE id = p_session_id AND user_id = p_user_id AND revoked_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END $$;

-- "Log out everywhere": ends every session of the user (except p_except when given: "log out my OTHER devices") and also invalidates every
-- cookie issued before this migration. Returns how many sessions were ended.
CREATE OR REPLACE FUNCTION revoke_all_web_sessions(p_user_id UUID, p_except UUID DEFAULT NULL, p_reason TEXT DEFAULT 'logout_all')
RETURNS INT LANGUAGE plpgsql AS $$
DECLARE n INT;
BEGIN
  UPDATE business_users SET sessions_valid_after = now() WHERE id = p_user_id;
  UPDATE web_sessions SET revoked_at = now(), revoked_reason = p_reason
   WHERE user_id = p_user_id AND revoked_at IS NULL AND (p_except IS NULL OR id <> p_except);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- Marks a session as used. The website calls it at most once an hour per device.
CREATE OR REPLACE FUNCTION touch_web_session(p_session_id UUID)
RETURNS VOID LANGUAGE sql AS $$
  UPDATE web_sessions SET last_seen_at = now() WHERE id = p_session_id AND revoked_at IS NULL AND last_seen_at < now() - interval '30 minutes';
$$;

REVOKE EXECUTE ON FUNCTION create_web_session(UUID, UUID, TEXT, INT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION revoke_web_session(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION revoke_all_web_sessions(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION touch_web_session(UUID) FROM PUBLIC, anon, authenticated;
