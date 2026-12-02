-- STAGING ONLY (project unbarmore-staging, ref kotqgajdvcnmidjzxngi). Never paste into any other project.
-- Bootstrap part 2 of 4: builds the same tables and functions as production, from migrations 002 to 007. Run parts 1,2,3,4 in order, each once. Generated; do not edit.

-- ======================= 002_web_magic_links.sql =======================
-- ============================================================================
-- 002 — Web companion (app.unbarmore.com): magic-link auth + advisor chat history
-- Spec tables from WEB_PWA_SPEC.md §3, plus atomic helpers (tagged PATCH).
-- ============================================================================

-- 1. SINGLE-USE WHATSAPP MAGIC LOGIN TOKENS
CREATE TABLE web_magic_tokens (
    token_hash TEXT PRIMARY KEY, -- SHA-256 hash of the random 32-byte URL token (raw token never stored)
    business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES business_users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '15 minutes'),
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_magic_user_recent ON web_magic_tokens(user_id, created_at DESC); -- PATCH: throttle lookups

-- 2. WEB AI BUSINESS ADVISOR CHAT HISTORY
CREATE TABLE web_chat_messages (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES business_users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_web_chat_business ON web_chat_messages(business_id, created_at DESC);

-- PATCH: issue a token, but refuse if this user already requested 3 in the last 10 minutes
-- (stops anyone spamming a stranger's WhatsApp with login links through /login).
CREATE OR REPLACE FUNCTION issue_magic_token(p_token_hash TEXT, p_business_id UUID, p_user_id UUID)
RETURNS BOOLEAN LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT COUNT(*) FROM web_magic_tokens WHERE user_id = p_user_id AND created_at > NOW() - INTERVAL '10 minutes') >= 3 THEN
    RETURN FALSE;
  END IF;
  INSERT INTO web_magic_tokens (token_hash, business_id, user_id) VALUES (p_token_hash, p_business_id, p_user_id);
  RETURN TRUE;
END $$;

-- PATCH: atomic single-use redemption. Two concurrent taps → exactly one row returned.
-- Also re-checks the user is still active and still the owner.
CREATE OR REPLACE FUNCTION consume_magic_token(p_token_hash TEXT)
RETURNS TABLE (user_id UUID, business_id UUID, role TEXT) LANGUAGE sql AS $$
  WITH t AS (
    UPDATE web_magic_tokens SET used_at = NOW()
     WHERE token_hash = p_token_hash AND used_at IS NULL AND expires_at > NOW()
    RETURNING web_magic_tokens.user_id AS uid, web_magic_tokens.business_id AS bid
  )
  SELECT u.id, u.business_id, u.role FROM t JOIN business_users u ON u.id = t.uid
   WHERE u.is_active AND u.role = 'owner';
$$;

-- PATCH: advisor usage + the free-tier limit, in ONE place so the API route and the UI can never disagree.
-- Free limit applies to trial & free_limited (calendar month, Lagos time). To change it, edit free_limit here.
CREATE OR REPLACE FUNCTION advisor_usage(p_business_id UUID)
RETURNS TABLE (used INT, free_limit INT) LANGUAGE sql STABLE AS $$
  SELECT COUNT(*)::INT, 3 FROM web_chat_messages
   WHERE business_id = p_business_id AND role = 'user'
     AND created_at >= date_trunc('month', NOW() AT TIME ZONE 'Africa/Lagos') AT TIME ZONE 'Africa/Lagos';
$$;

-- PATCH: compact chart series (Lagos-time buckets) → ~30 rows to the phone instead of every transaction.
CREATE OR REPLACE FUNCTION ledger_series(p_business_id UUID, p_from TIMESTAMPTZ, p_to TIMESTAMPTZ, p_bucket TEXT DEFAULT 'day')
RETURNS TABLE (bucket DATE, revenue_ngn NUMERIC, spend_ngn NUMERIC) LANGUAGE sql STABLE AS $$
  SELECT date_trunc(CASE WHEN p_bucket = 'week' THEN 'week' ELSE 'day' END, transaction_date AT TIME ZONE 'Africa/Lagos')::date,
         COALESCE(SUM(total_amount_ngn) FILTER (WHERE tx_type = 'sale'), 0),
         COALESCE(SUM(total_amount_ngn) FILTER (WHERE tx_type IN ('expense','restock')), 0)
    FROM transactions
   WHERE business_id = p_business_id AND status = 'confirmed' AND transaction_date >= p_from AND transaction_date < p_to
   GROUP BY 1 ORDER BY 1;
$$;

-- PATCH: housekeeping for the hourly cron.
CREATE OR REPLACE FUNCTION purge_old_magic_tokens() RETURNS INT LANGUAGE sql AS $$
  WITH d AS (DELETE FROM web_magic_tokens WHERE created_at < NOW() - INTERVAL '2 days' RETURNING 1) SELECT COUNT(*)::INT FROM d;
$$;

ALTER TABLE web_magic_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE web_chat_messages ENABLE ROW LEVEL SECURITY;
REVOKE EXECUTE ON FUNCTION issue_magic_token, consume_magic_token, advisor_usage, ledger_series, purge_old_magic_tokens FROM anon, authenticated, PUBLIC;

-- ======================= 003_referral_payouts.sql =======================
-- ============================================================================
-- 003 — Referral cash payouts
--   • Wallet ≥ ₦1,000 can discount the owner's own renewal (app logic, unchanged here).
--   • CASH payout unlocks at ₦5,000 (= 5 paid referrals at ₦1,000 each).
--   • A payout is PENDING in referral_ledger until the admin marks it paid, or rejected (wallet refunded).
--   • Double withdrawal is blocked in the DATABASE, three ways:
--       1. the wallet row is locked (FOR UPDATE) and zeroed in the same transaction as the request,
--       2. a UNIQUE partial index allows at most ONE pending cash payout per business,
--       3. a CHECK constraint refuses anything but a 10-digit NUBAN account number.
-- Run AFTER 001 and 002. Safe to run once.
-- ============================================================================

-- 1. Lifecycle status on the wallet ledger. Existing rows are history → 'completed'.
ALTER TABLE referral_ledger
  ADD COLUMN status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('pending', 'completed', 'rejected'));

-- Payouts requested through the OLD function (notes = 'requested') are still awaiting the admin → keep them pending.
UPDATE referral_ledger l SET status = 'pending'
  FROM payout_requests p
 WHERE l.entry_type = 'cash_payout' AND l.notes = 'requested' AND p.business_id = l.business_id AND p.status = 'requested';

-- 2. At most ONE pending cash payout per business, enforced by the database itself.
CREATE UNIQUE INDEX uniq_pending_cash_payout ON referral_ledger (business_id)
  WHERE entry_type = 'cash_payout' AND status = 'pending';

-- 3. Structured bank details + a human reference the admin quotes (WD-XXXXXX).
ALTER TABLE payout_requests
  ADD COLUMN ref TEXT UNIQUE,
  ADD COLUMN bank_name TEXT,
  ADD COLUMN account_number TEXT CHECK (account_number IS NULL OR account_number ~ '^[0-9]{10}$'), -- NUBAN
  ADD COLUMN ledger_id UUID REFERENCES referral_ledger(id) ON DELETE SET NULL,
  ADD COLUMN decided_at TIMESTAMPTZ;

-- Deleting a business must not be blocked by (or orphan) its payout history.
ALTER TABLE payout_requests DROP CONSTRAINT payout_requests_business_id_fkey,
  ADD CONSTRAINT payout_requests_business_id_fkey FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE;

-- 4. Request a payout of the WHOLE wallet. One atomic step; every refusal says why.
DROP FUNCTION IF EXISTS request_payout(UUID, TEXT);
CREATE OR REPLACE FUNCTION request_payout(p_business_id UUID, p_bank_name TEXT, p_account_number TEXT)
RETURNS TABLE (ok BOOLEAN, reason TEXT, ref TEXT, amount_ngn NUMERIC)
LANGUAGE plpgsql AS $$
DECLARE
  min_payout CONSTANT NUMERIC := 5000;   -- keep in sync with WITHDRAW_MIN_NGN in src/config/plans.ts (a test checks this)
  bal NUMERIC; l_id UUID; v_ref TEXT; v_bank TEXT := trim(coalesce(p_bank_name, ''));
BEGIN
  IF p_account_number IS NULL OR p_account_number !~ '^[0-9]{10}$' THEN RETURN QUERY SELECT FALSE, 'bad_account', NULL::TEXT, 0::NUMERIC; RETURN; END IF;
  IF length(v_bank) < 2 OR length(v_bank) > 40 THEN RETURN QUERY SELECT FALSE, 'bad_bank', NULL::TEXT, 0::NUMERIC; RETURN; END IF;

  -- Lock the wallet row: two simultaneous requests are processed one after the other, never together.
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

-- 5. Admin decision: 'paid' (money was sent) or 'rejected' (wallet is refunded). Idempotent: a second decision is refused.
CREATE OR REPLACE FUNCTION decide_payout(p_ref TEXT, p_decision TEXT)
RETURNS TABLE (ok BOOLEAN, reason TEXT, business_id UUID, amount_ngn NUMERIC, bank_name TEXT, account_number TEXT)
LANGUAGE plpgsql AS $$
DECLARE pr payout_requests%ROWTYPE;
BEGIN
  IF p_decision NOT IN ('paid', 'rejected') THEN RETURN QUERY SELECT FALSE, 'bad_decision', NULL::UUID, 0::NUMERIC, NULL::TEXT, NULL::TEXT; RETURN; END IF;
  SELECT * INTO pr FROM payout_requests WHERE payout_requests.ref = upper(trim(p_ref)) FOR UPDATE;
  IF NOT FOUND THEN RETURN QUERY SELECT FALSE, 'not_found', NULL::UUID, 0::NUMERIC, NULL::TEXT, NULL::TEXT; RETURN; END IF;
  IF pr.status <> 'requested' THEN RETURN QUERY SELECT FALSE, 'already_decided', pr.business_id, pr.amount_ngn, pr.bank_name, pr.account_number; RETURN; END IF;

  UPDATE payout_requests SET status = p_decision, decided_at = NOW() WHERE id = pr.id;
  IF p_decision = 'paid' THEN
    UPDATE referral_ledger SET status = 'completed' WHERE id = pr.ledger_id;
  ELSE
    -- Rejected: the debit row is voided (status 'rejected' is excluded from the wallet total) and the money returns to the wallet.
    UPDATE referral_ledger SET status = 'rejected' WHERE id = pr.ledger_id;
    UPDATE businesses SET referral_wallet_ngn = referral_wallet_ngn + pr.amount_ngn, updated_at = NOW() WHERE id = pr.business_id;
  END IF;
  RETURN QUERY SELECT TRUE, 'ok', pr.business_id, pr.amount_ngn, pr.bank_name, pr.account_number;
END $$;

REVOKE EXECUTE ON FUNCTION request_payout(UUID, TEXT, TEXT), decide_payout(TEXT, TEXT) FROM anon, authenticated, PUBLIC;

-- ======================= 004_push_subscriptions.sql =======================
-- 004: Web-push subscriptions (the app's free, unlimited way to reach an owner, even outside WhatsApp's 24h window).
-- Safe to run more than once.

CREATE TABLE IF NOT EXISTS push_subscriptions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,                 -- one row per browser/phone; re-subscribing updates it
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    user_agent TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_sent_at TIMESTAMPTZ,
    fail_count INT NOT NULL DEFAULT 0              -- bumped on transient failures; row is deleted when the browser says it's gone
);

CREATE INDEX IF NOT EXISTS idx_push_subs_business ON push_subscriptions(business_id);

-- Same lock-down as every other table: only the server (service role) can read or write.
ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON push_subscriptions FROM anon, authenticated;

-- ======================= 005_true_profit.sql =======================
-- 005: TRUE PROFIT.
-- Before: "profit" = sales − (expenses + stock bought). That is cash left, not profit: a sale of stock bought last month looked like
-- 100% profit, and buying stock looked like a loss. Now:
--   profit = sales − cost of the goods sold − running costs
-- Stock bought is an asset (shown separately), not a cost. Each sale remembers what the item cost at that moment.
-- Safe to run more than once.

-- 1. What one unit cost when it was sold (NULL = we did not know the cost price yet).
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS unit_cost_ngn NUMERIC(12, 2);

-- 2. confirm_batch: same as before, plus the cost snapshot on every sale line.
CREATE OR REPLACE FUNCTION confirm_batch(p_batch_id UUID)
RETURNS INT LANGUAGE plpgsql AS $$
DECLARE t RECORD; n INT := 0;
BEGIN
  FOR t IN SELECT * FROM transactions WHERE batch_id = p_batch_id AND status = 'pending_confirm' FOR UPDATE LOOP
    UPDATE transactions SET status = 'confirmed', confirmed_at = NOW() WHERE id = t.id;
    n := n + 1;

    IF t.product_id IS NOT NULL THEN
      IF t.tx_type = 'sale' THEN
        UPDATE transactions SET unit_cost_ngn = (SELECT NULLIF(cost_price_ngn, 0) FROM products WHERE id = t.product_id)
         WHERE id = t.id AND unit_cost_ngn IS NULL;
        UPDATE products SET stock_qty = stock_qty - t.quantity, last_sold_at = t.transaction_date,
               selling_price_ngn = COALESCE(t.unit_price_ngn, selling_price_ngn), updated_at = NOW()
         WHERE id = t.product_id;
      ELSIF t.tx_type = 'restock' THEN
        UPDATE products SET stock_qty = stock_qty + t.quantity,
               previous_cost_price_ngn = CASE WHEN t.unit_price_ngn IS NOT NULL THEN cost_price_ngn ELSE previous_cost_price_ngn END,
               cost_price_ngn = COALESCE(t.unit_price_ngn, cost_price_ngn), updated_at = NOW()
         WHERE id = t.product_id;
      END IF;
    END IF;

    IF t.customer_id IS NOT NULL THEN
      IF t.tx_type = 'sale' THEN
        UPDATE customers SET total_spent_ngn = total_spent_ngn + t.total_amount_ngn,
               outstanding_debt_ngn = outstanding_debt_ngn + GREATEST(0, t.balance_due_ngn),
               debt_since = CASE WHEN t.balance_due_ngn > 0 THEN COALESCE(debt_since, t.transaction_date) ELSE debt_since END
         WHERE id = t.customer_id;
      ELSIF t.tx_type = 'debt_repayment' THEN
        UPDATE customers SET outstanding_debt_ngn = GREATEST(0, outstanding_debt_ngn - t.amount_paid_ngn),
               debt_since = CASE WHEN outstanding_debt_ngn - t.amount_paid_ngn <= 0 THEN NULL ELSE debt_since END
         WHERE id = t.customer_id;
      END IF;
    END IF;
  END LOOP;
  RETURN n;
END $$;

-- 3. Old sales: use the product's current cost price as the best available estimate.
UPDATE transactions t SET unit_cost_ngn = NULLIF(p.cost_price_ngn, 0)
  FROM products p
 WHERE t.product_id = p.id AND t.tx_type = 'sale' AND t.unit_cost_ngn IS NULL AND p.cost_price_ngn > 0;

-- 4. Totals for a window. New columns are APPENDED so older code keeps working.
--    net_profit_ngn = revenue − cost of goods sold − running costs (stock bought is NOT a cost).
--    unpriced_revenue_ngn = sales whose cost price we don't know: true profit is at most what is shown.
DROP FUNCTION IF EXISTS ledger_summary(UUID, TIMESTAMPTZ, TIMESTAMPTZ);
CREATE FUNCTION ledger_summary(p_business_id UUID, p_from TIMESTAMPTZ, p_to TIMESTAMPTZ)
RETURNS TABLE (revenue_ngn NUMERIC, cash_in_ngn NUMERIC, expenses_ngn NUMERIC, restock_ngn NUMERIC,
               debt_collected_ngn NUMERIC, net_profit_ngn NUMERIC, tx_count BIGINT,
               cogs_ngn NUMERIC, gross_profit_ngn NUMERIC, unpriced_revenue_ngn NUMERIC)
LANGUAGE sql STABLE AS $$
  WITH s AS (
    SELECT
      COALESCE(SUM(total_amount_ngn) FILTER (WHERE tx_type = 'sale'), 0)                                   AS revenue,
      COALESCE(SUM(amount_paid_ngn)  FILTER (WHERE tx_type IN ('sale','debt_repayment')), 0)               AS cash_in,
      COALESCE(SUM(total_amount_ngn) FILTER (WHERE tx_type = 'expense'), 0)                                AS expenses,
      COALESCE(SUM(total_amount_ngn) FILTER (WHERE tx_type = 'restock'), 0)                                AS restock,
      COALESCE(SUM(amount_paid_ngn)  FILTER (WHERE tx_type = 'debt_repayment'), 0)                         AS debt_collected,
      COALESCE(SUM(quantity * unit_cost_ngn) FILTER (WHERE tx_type = 'sale' AND unit_cost_ngn IS NOT NULL), 0) AS cogs,
      COALESCE(SUM(total_amount_ngn) FILTER (WHERE tx_type = 'sale' AND unit_cost_ngn IS NULL), 0)         AS unpriced,
      COUNT(*)                                                                                             AS n
    FROM transactions
    WHERE business_id = p_business_id AND status = 'confirmed' AND transaction_date >= p_from AND transaction_date < p_to
  )
  SELECT revenue, cash_in, expenses, restock, debt_collected, revenue - cogs - expenses, n, cogs, revenue - cogs, unpriced FROM s;
$$;
REVOKE EXECUTE ON FUNCTION ledger_summary(UUID, TIMESTAMPTZ, TIMESTAMPTZ) FROM anon, authenticated, PUBLIC;

-- ======================= 006_sales_phone.sql =======================
-- 006: (1) the WhatsApp number a shop wants customers to message (shown on its videos);
--      (2) allow a Yoruba voice on videos.
-- NULL sales_phone = use the owner's own number (owner_phone). Safe to run more than once.
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS sales_phone TEXT;

ALTER TABLE video_jobs DROP CONSTRAINT IF EXISTS video_jobs_voice_language_check;
ALTER TABLE video_jobs ADD CONSTRAINT video_jobs_voice_language_check CHECK (voice_language IN ('en-NG', 'pidgin', 'yoruba'));

-- ======================= 007_backfill_cost.sql =======================
-- 007: When a cost price is given AFTER the sales (the usual order for a shop that just started),
-- fill it into that product's earlier sales so profit and the dashboard update at once.
-- Only sales that had NO cost yet are touched. Safe to run more than once.
CREATE OR REPLACE FUNCTION backfill_unit_cost() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.cost_price_ngn IS NOT NULL AND NEW.cost_price_ngn > 0 AND NEW.cost_price_ngn IS DISTINCT FROM OLD.cost_price_ngn THEN
    UPDATE transactions SET unit_cost_ngn = NEW.cost_price_ngn
     WHERE product_id = NEW.id AND tx_type = 'sale' AND status = 'confirmed' AND unit_cost_ngn IS NULL;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_backfill_unit_cost ON products;
CREATE TRIGGER trg_backfill_unit_cost AFTER UPDATE OF cost_price_ngn ON products
  FOR EACH ROW EXECUTE FUNCTION backfill_unit_cost();
