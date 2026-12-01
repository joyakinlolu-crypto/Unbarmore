-- STAGING ONLY (project unbarmore-staging, ref kotqgajdvcnmidjzxngi). Never paste into any other project.
-- Bootstrap part 3 of 4: builds the same tables and functions as production, from migrations 008 to 013. Run parts 1,2,3,4 in order, each once. Generated; do not edit.

-- ======================= 008_usage_and_video_credits.sql =======================
-- 008: (1) per-shop AI usage log so you can see what each shop REALLY costs; (2) pay-as-you-go video credits.
-- Safe to run more than once. The bot keeps working if this has not been run yet (it just skips these features).

-- 1. AI usage: one row per shop, per day, per kind of AI work. Costs are ESTIMATES in naira (check against Google AI Studio).
CREATE TABLE IF NOT EXISTS ai_usage (
    business_id   UUID    NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    day           DATE    NOT NULL,
    kind          TEXT    NOT NULL,            -- message | voice | screenshot | script | voiceover | photo_cleanup
    calls         INT     NOT NULL DEFAULT 0,
    input_tokens  BIGINT  NOT NULL DEFAULT 0,
    output_tokens BIGINT  NOT NULL DEFAULT 0,
    images        INT     NOT NULL DEFAULT 0,  -- photos cleaned
    est_cost_ngn  NUMERIC(12, 4) NOT NULL DEFAULT 0,
    PRIMARY KEY (business_id, day, kind)
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_day ON ai_usage(day);
ALTER TABLE ai_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ai_usage FROM anon, authenticated;

CREATE OR REPLACE FUNCTION log_ai_usage(p_business_id UUID, p_day DATE, p_kind TEXT, p_calls INT, p_in BIGINT, p_out BIGINT, p_images INT, p_cost NUMERIC)
RETURNS VOID LANGUAGE sql AS $$
  INSERT INTO ai_usage AS u (business_id, day, kind, calls, input_tokens, output_tokens, images, est_cost_ngn)
  VALUES (p_business_id, p_day, p_kind, p_calls, p_in, p_out, p_images, p_cost)
  ON CONFLICT (business_id, day, kind) DO UPDATE SET
    calls = u.calls + EXCLUDED.calls,
    input_tokens = u.input_tokens + EXCLUDED.input_tokens,
    output_tokens = u.output_tokens + EXCLUDED.output_tokens,
    images = u.images + EXCLUDED.images,
    est_cost_ngn = u.est_cost_ngn + EXCLUDED.est_cost_ngn;
$$;

-- 2. Video credits (pay-as-you-go extra videos) and which videos were paid for with one.
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS video_credits INT NOT NULL DEFAULT 0 CHECK (video_credits >= 0);
ALTER TABLE video_jobs ADD COLUMN IF NOT EXISTS credit_funded BOOLEAN NOT NULL DEFAULT FALSE;

CREATE OR REPLACE FUNCTION consume_video_credit(p_business_id UUID) RETURNS BOOLEAN LANGUAGE plpgsql AS $$
DECLARE ok BOOLEAN;
BEGIN
  UPDATE businesses SET video_credits = video_credits - 1 WHERE id = p_business_id AND video_credits > 0 RETURNING TRUE INTO ok;
  RETURN COALESCE(ok, FALSE);
END $$;

CREATE OR REPLACE FUNCTION add_video_credits(p_business_id UUID, p_qty INT) RETURNS INT LANGUAGE plpgsql AS $$
DECLARE bal INT;
BEGIN
  IF p_qty IS NULL OR p_qty < 1 OR p_qty > 100 THEN RAISE EXCEPTION 'credits must be between 1 and 100'; END IF;
  UPDATE businesses SET video_credits = video_credits + p_qty WHERE id = p_business_id RETURNING video_credits INTO bal;
  RETURN bal;
END $$;

CREATE OR REPLACE FUNCTION refund_video_credit(p_business_id UUID) RETURNS VOID LANGUAGE sql AS $$
  UPDATE businesses SET video_credits = video_credits + 1 WHERE id = p_business_id;
$$;

REVOKE EXECUTE ON FUNCTION log_ai_usage(UUID, DATE, TEXT, INT, BIGINT, BIGINT, INT, NUMERIC) FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION consume_video_credit(UUID) FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION add_video_credits(UUID, INT) FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION refund_video_credit(UUID) FROM anon, authenticated, PUBLIC;

-- ======================= 009_referral_v2.sql =======================
-- ============================================================================
-- 009 — Referral v2
--   • Only the REFERRER is paid. The new shop gets its free trial (paying both sides doubled the cost and invited fake accounts).
--   • The reward scales with the plan the referred shop buys: Starter ₦1,000 · Growth ₦3,000 (keep in sync with REFERRAL in src/config/plans.ts).
--   • Cash payout unlocks at ₦1,000 (one Starter referral), down from ₦5,000.
--   • Wallet money only discounts the owner's own renewal if the owner chooses it (businesses.referral_apply_to_renewal).
-- Run AFTER 001–008. Safe to run twice.
-- ============================================================================

ALTER TABLE businesses ADD COLUMN IF NOT EXISTS referral_apply_to_renewal BOOLEAN NOT NULL DEFAULT FALSE;

-- payout_requests carried its OWN hidden ₦5,000 floor (from 001): without this, every ₦1,000 payout would be refused by the table itself.
ALTER TABLE payout_requests DROP CONSTRAINT IF EXISTS payout_requests_amount_ngn_check;
ALTER TABLE payout_requests ADD CONSTRAINT payout_requests_amount_ngn_check CHECK (amount_ngn >= 1000);

-- The return shape gains reward_ngn, so the old function must be dropped first.
DROP FUNCTION IF EXISTS apply_subscription_payment(UUID, UUID, TEXT, TEXT, NUMERIC, NUMERIC);
CREATE FUNCTION apply_subscription_payment(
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

  -- First paid conversion ≥ ₦5,000 list price (a wallet discount still qualifies). Only the REFERRER is rewarded.
  IF b.referred_by_business_id IS NOT NULL AND NOT b.referral_reward_paid AND (p_amount_ngn + p_wallet_applied) >= 5000 THEN
    reward := CASE p_tier WHEN 'growth_15k' THEN 3000 WHEN 'starter_5k' THEN 1000 ELSE 0 END;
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

-- Cash payout minimum: ₦1,000 (was ₦5,000). Same body as 003 otherwise.
CREATE OR REPLACE FUNCTION request_payout(p_business_id UUID, p_bank_name TEXT, p_account_number TEXT)
RETURNS TABLE (ok BOOLEAN, reason TEXT, ref TEXT, amount_ngn NUMERIC)
LANGUAGE plpgsql AS $$
DECLARE
  min_payout CONSTANT NUMERIC := 1000;   -- keep in sync with WITHDRAW_MIN_NGN in src/config/plans.ts (a test checks this)
  bal NUMERIC; l_id UUID; v_ref TEXT; v_bank TEXT := trim(coalesce(p_bank_name, ''));
BEGIN
  IF p_account_number IS NULL OR p_account_number !~ '^[0-9]{10}$' THEN RETURN QUERY SELECT FALSE, 'bad_account', NULL::TEXT, 0::NUMERIC; RETURN; END IF;
  IF length(v_bank) < 2 OR length(v_bank) > 40 THEN RETURN QUERY SELECT FALSE, 'bad_bank', NULL::TEXT, 0::NUMERIC; RETURN; END IF;

  SELECT referral_wallet_ngn INTO bal FROM businesses WHERE id = p_business_id FOR UPDATE;
  IF bal IS NULL THEN RETURN QUERY SELECT FALSE, 'no_business', NULL::TEXT, 0::NUMERIC; RETURN; END IF;

  IF EXISTS (SELECT 1 FROM referral_ledger WHERE business_id = p_business_id AND entry_type = 'cash_payout' AND status = 'pending') THEN
    RETURN QUERY SELECT FALSE, 'already_pending', NULL::TEXT, bal; RETURN;
  END IF;
  IF bal < min_payout THEN RETURN QUERY SELECT FALSE, 'below_minimum', NULL::TEXT, bal; RETURN; END IF;

  v_ref := 'WD-' || upper(substr(md5(random()::TEXT || clock_timestamp()::TEXT), 1, 6));
  UPDATE businesses SET referral_wallet_ngn = 0, updated_at = NOW() WHERE id = p_business_id;
  INSERT INTO referral_ledger (business_id, entry_type, amount_ngn, notes, status)
    VALUES (p_business_id, 'cash_payout', -bal, v_ref, 'pending') RETURNING id INTO l_id;
  INSERT INTO payout_requests (business_id, amount_ngn, bank_details, bank_name, account_number, ref, ledger_id)
    VALUES (p_business_id, bal, v_bank || ' · ' || p_account_number, v_bank, p_account_number, v_ref, l_id);
  RETURN QUERY SELECT TRUE, 'ok', v_ref, bal;
END $$;

REVOKE EXECUTE ON FUNCTION apply_subscription_payment(UUID, UUID, TEXT, TEXT, NUMERIC, NUMERIC), request_payout(UUID, TEXT, TEXT) FROM anon, authenticated, PUBLIC;

-- ======================= 010_cash_counts_and_split.sql =======================
-- ============================================================================
-- 010 — Cash count + profit split
--   • cash_counts: what the owner actually counted in the drawer each evening ("COUNT 85000"), the cash we expected, and the gap.
--     This is how a cash leak shows up. Written only by the bot (service role); no API role can read or write it.
--   • businesses.setaside_split: the owner's evening profit split as "restock/reserve/pay" (e.g. 50/20/30). NULL = the default.
-- Run AFTER 001–009. Safe to run twice.
-- ============================================================================

CREATE TABLE IF NOT EXISTS cash_counts (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  counted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  counted_ngn NUMERIC(14, 2) NOT NULL CHECK (counted_ngn >= 0),
  expected_ngn NUMERIC(14, 2),            -- NULL on the very first count (nothing to compare with yet)
  variance_ngn NUMERIC(14, 2)             -- counted − expected: negative = money missing
);
CREATE INDEX IF NOT EXISTS idx_cash_counts_business_time ON cash_counts (business_id, counted_at DESC);
ALTER TABLE cash_counts ENABLE ROW LEVEL SECURITY;   -- no policies: only the service role (the bot) can touch it
REVOKE ALL ON cash_counts FROM anon, authenticated, PUBLIC;

ALTER TABLE businesses ADD COLUMN IF NOT EXISTS setaside_split TEXT CHECK (setaside_split IS NULL OR setaside_split ~ '^[0-9]{1,3}/[0-9]{1,3}/[0-9]{1,3}$');

-- ======================= 011_quotes_and_pay_details.sql =======================
-- ============================================================================
-- 011 — Quotes (branded quotations / invoices) + the owner's pay-to details
--   • quotes: what the owner promised a customer. NOT a sale: nothing hits the books until "Q-014 PAID".
--     valid_until is NULL on plans without a validity window (free), a date on Starter/Growth/trial.
--   • businesses.pay_details: "GTBank 0123456789 Ada Fabrics", printed on every quote so the customer can pay at once.
-- Written only by the bot (service role). Run AFTER 001–010. Safe to run twice.
-- ============================================================================

CREATE TABLE IF NOT EXISTS quotes (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  quote_no INT NOT NULL CHECK (quote_no > 0),
  customer_name TEXT,
  lines JSONB NOT NULL,                                    -- [{ item, qty, unit }]
  delivery_fee_ngn NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (delivery_fee_ngn >= 0),
  total_ngn NUMERIC(14, 2) NOT NULL CHECK (total_ngn >= 0),
  valid_until DATE,
  note TEXT CHECK (note IS NULL OR length(note) <= 160),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid', 'cancelled')),
  paid_at TIMESTAMPTZ,
  paid_method TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (business_id, quote_no)
);
CREATE INDEX IF NOT EXISTS idx_quotes_open ON quotes (business_id, status, valid_until);
ALTER TABLE quotes ENABLE ROW LEVEL SECURITY;              -- no policies: only the service role (the bot) can touch it
REVOKE ALL ON quotes FROM anon, authenticated, PUBLIC;

ALTER TABLE businesses ADD COLUMN IF NOT EXISTS pay_details TEXT CHECK (pay_details IS NULL OR length(pay_details) <= 160);

-- ======================= 012_admin_console.sql =======================
-- ============================================================================
-- 012 — Admin console
--   • admin_tokens: single-use, 10-minute login links for the platform owner, issued by the bot when ADMIN_PHONE sends "ADMIN LINK".
--     Only a SHA-256 hash is stored. Redeemed atomically (two taps = one login).
--   • admin_audit: every admin action and every "view as shop" is recorded (who looked at whose books, who changed what).
-- Written/read only by the server (service role). Run AFTER 001–011. Safe to run twice.
-- ============================================================================

CREATE TABLE IF NOT EXISTS admin_tokens (
  token_hash TEXT PRIMARY KEY,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '10 minutes'),
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE admin_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON admin_tokens FROM anon, authenticated, PUBLIC;

-- Issue a token, but never more than 5 in 10 minutes (a stuck loop must not spam the admin's WhatsApp or the table).
CREATE OR REPLACE FUNCTION issue_admin_token(p_token_hash TEXT) RETURNS BOOLEAN LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT COUNT(*) FROM admin_tokens WHERE created_at > NOW() - INTERVAL '10 minutes') >= 5 THEN RETURN FALSE; END IF;
  INSERT INTO admin_tokens (token_hash) VALUES (p_token_hash);
  RETURN TRUE;
END $$;

-- Atomic single-use redemption: returns TRUE exactly once, only before expiry.
CREATE OR REPLACE FUNCTION consume_admin_token(p_token_hash TEXT) RETURNS BOOLEAN LANGUAGE plpgsql AS $$
DECLARE n INT;
BEGIN
  UPDATE admin_tokens SET used_at = NOW() WHERE token_hash = p_token_hash AND used_at IS NULL AND expires_at > NOW();
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END $$;

CREATE TABLE IF NOT EXISTS admin_audit (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  action TEXT NOT NULL,                                  -- 'login' | 'view_as' | 'grant_videos' | 'extend_trial' | 'comp_plan' ...
  business_id UUID REFERENCES businesses(id) ON DELETE SET NULL,
  business_name TEXT,                                    -- kept even if the shop is later deleted
  detail JSONB NOT NULL DEFAULT '{}'::JSONB
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_at ON admin_audit (at DESC);
ALTER TABLE admin_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON admin_audit FROM anon, authenticated, PUBLIC;

REVOKE EXECUTE ON FUNCTION issue_admin_token(TEXT), consume_admin_token(TEXT) FROM anon, authenticated, PUBLIC;

-- ======================= 013_invoice_customer_plan_address.sql =======================
-- ============================================================================
-- 013 — Invoice customer phone + payment plan; the business's address
--   • quotes (the invoices table): customer_phone, payment_plan (the instalments printed on the invoice)
--   • businesses.address: printed under the business name on receipts and invoices ("MY ADDRESS 12 Bode St, Ibadan")
-- Run AFTER 001–012. Safe to run twice.
-- ============================================================================
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS customer_phone TEXT CHECK (customer_phone IS NULL OR customer_phone ~ '^[0-9]{10,15}$');
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS payment_plan JSONB;           -- [{ "no": 1, "amount": 53500, "due": "2026-11-28", "label": "Deposit" }, ...]
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS address TEXT CHECK (address IS NULL OR length(address) <= 120);
