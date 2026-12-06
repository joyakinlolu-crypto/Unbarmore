-- Unbarmore: apply referral 30/20 reward (032) and the withdrawal hold + refund protection (033). Paste ALL of this into Supabase > SQL Editor > Run. Safe to run twice.

-- 033 changes what this function returns, so a second run of 032 would fail unless it is removed first. This line makes the whole file safe to run again.
DROP FUNCTION IF EXISTS apply_subscription_payment(UUID, UUID, TEXT, TEXT, NUMERIC, NUMERIC);

-- ============================================================================
-- 032: Referral reward is a share of the friend's first payment: 30% if they pay monthly, 20% if they pay yearly.
--   Starter ₦10,000/month → ₦3,000; Growth ₦25,000/month → ₦7,500; Starter ₦100,000/year → ₦20,000; Growth ₦250,000/year → ₦50,000.
--   Replaces ONLY the reward line of apply_subscription_payment (everything else is exactly as in 020). Same signature, so CREATE OR REPLACE is enough.
--   Keep in sync with REFERRAL.REWARD_PCT in src/config/plans.ts and web/src/lib/referral.ts. Safe to run twice. Run AFTER 001-031.
--   Rewards already paid are not touched. Rollback: run migration 020 again (it restores the old fixed amounts).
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
    -- 30% of the first payment when the friend pays monthly, 20% when they pay yearly. The base is what the plan was worth (cash paid + any wallet used),
    -- so a founding or discounted price scales the reward down by itself. Only the two paid plans earn a reward.
    reward := CASE WHEN p_tier IN ('growth_15k', 'starter_5k')
                   THEN ROUND((p_amount_ngn + p_wallet_applied) * CASE WHEN p_cycle = 'annual' THEN 0.20 ELSE 0.30 END)
                   ELSE 0 END;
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


-- ============================================================================
-- 033: Referral reward HOLD + reversal protection.   Run AFTER 001-032.   Safe to run twice.
--
--  • A referral reward is no longer withdrawable the moment the friend pays. It is recorded as HELD in referral_ledger
--    (hold_state = 'held', available_at = payment time + 14 days for a monthly plan, + 30 days for a yearly plan). It is NOT in
--    businesses.referral_wallet_ngn, which stays the AVAILABLE balance: request_payout and the renewal discount keep reading only that column,
--    so nothing about withdrawing changed. When the hold ends, release_due_referral_rewards() moves the amount into the wallet, once.
--  • A refund, chargeback or reversal of the qualifying payment cancels a held reward, or takes an available reward back out of the wallet.
--    It never makes the wallet negative: if the money has already been withdrawn (or spent on a renewal) the reward is flagged 'review' for a person.
--  • Existing wallet balances and rewards already paid are not touched: no UPDATE of any existing row, only new columns, a new table, new functions.
--    Old rewards keep hold_state NULL and count as already available.
--  • Replaces apply_subscription_payment (adds available_at to what it returns; the reward line is the 30%/20% rule from 032, now held).
--
-- Rollback: run 032 again to restore the pre-hold function (rewards credited straight to the wallet), after releasing any held rewards:
--   SELECT release_due_referral_rewards(NULL, 'infinity');   -- moves every held reward to its wallet first, so nothing is left stranded
-- ============================================================================

-- 1. Ledger: hold state, release time, and the payment a reward came from.
ALTER TABLE referral_ledger ADD COLUMN IF NOT EXISTS hold_state TEXT;
ALTER TABLE referral_ledger ADD COLUMN IF NOT EXISTS available_at TIMESTAMPTZ;
ALTER TABLE referral_ledger ADD COLUMN IF NOT EXISTS payment_reference TEXT;        -- the Paystack reference of the qualifying payment
ALTER TABLE referral_ledger ADD COLUMN IF NOT EXISTS source_billing_event_id UUID REFERENCES billing_events(id);
ALTER TABLE referral_ledger ADD COLUMN IF NOT EXISTS review_note TEXT;
ALTER TABLE referral_ledger DROP CONSTRAINT IF EXISTS referral_ledger_hold_state_check;
ALTER TABLE referral_ledger ADD CONSTRAINT referral_ledger_hold_state_check CHECK (hold_state IS NULL OR hold_state IN ('held', 'released', 'reversed', 'review'));
ALTER TABLE referral_ledger DROP CONSTRAINT IF EXISTS referral_ledger_entry_type_check;
ALTER TABLE referral_ledger ADD CONSTRAINT referral_ledger_entry_type_check
  CHECK (entry_type IN ('signup_bonus', 'referrer_bonus', 'subscription_discount', 'cash_payout', 'reward_reversal'));

-- One reward per qualifying payment and one per referred shop, enforced by the database (new rows only: old rows have NULLs here).
CREATE UNIQUE INDEX IF NOT EXISTS uniq_reward_per_payment ON referral_ledger (payment_reference) WHERE entry_type = 'referrer_bonus' AND payment_reference IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uniq_reward_per_referred_shop ON referral_ledger (related_business_id) WHERE entry_type = 'referrer_bonus' AND hold_state IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_referral_held_due ON referral_ledger (available_at) WHERE hold_state = 'held';

-- 2. What we know about refunds / disputes of a payment, by the payment's Paystack reference. `rank` makes late or repeated events harmless.
CREATE TABLE IF NOT EXISTS payment_reversals (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    transaction_reference TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('refund', 'dispute')),
    state TEXT NOT NULL CHECK (state IN ('open', 'confirmed', 'cancelled', 'needs_decision')),
    rank INT NOT NULL DEFAULT 0,
    last_event TEXT,
    amount_ngn NUMERIC(14, 2),
    billing_event_id UUID REFERENCES billing_events(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (transaction_reference, kind)
);
ALTER TABLE payment_reversals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON payment_reversals FROM anon, authenticated;

-- 3. The qualifying payment function: same as 032, but the reward is HELD (not in the wallet) and the payment's reference is kept on it.
DROP FUNCTION IF EXISTS apply_subscription_payment(UUID, UUID, TEXT, TEXT, NUMERIC, NUMERIC);
CREATE FUNCTION apply_subscription_payment(
  p_billing_event_id UUID, p_business_id UUID, p_tier TEXT, p_cycle TEXT,
  p_amount_ngn NUMERIC, p_wallet_applied NUMERIC DEFAULT 0)
RETURNS TABLE (processed BOOLEAN, referrer_id UUID, referral_credited BOOLEAN, reward_ngn NUMERIC, available_at TIMESTAMPTZ)
LANGUAGE plpgsql AS $$
#variable_conflict use_column
DECLARE
  b businesses%ROWTYPE;
  credited BOOLEAN := FALSE;
  reward NUMERIC := 0;
  v_ref TEXT;
  v_avail TIMESTAMPTZ;
BEGIN
  UPDATE billing_events SET processed_at = NOW() WHERE id = p_billing_event_id AND processed_at IS NULL;
  IF NOT FOUND THEN
    RETURN QUERY SELECT FALSE, NULL::UUID, FALSE, 0::NUMERIC, NULL::TIMESTAMPTZ; RETURN;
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
    -- 30% of the first payment's value when monthly, 20% when yearly (cash paid + any wallet used). Only the two paid plans earn.
    reward := CASE WHEN p_tier IN ('growth_15k', 'starter_5k')
                   THEN ROUND((p_amount_ngn + p_wallet_applied) * CASE WHEN p_cycle = 'annual' THEN 0.20 ELSE 0.30 END)
                   ELSE 0 END;
    IF reward > 0 THEN
      SELECT paystack_reference INTO v_ref FROM billing_events WHERE id = p_billing_event_id;
      v_avail := NOW() + CASE WHEN p_cycle = 'annual' THEN INTERVAL '30 days' ELSE INTERVAL '14 days' END;   -- keep in sync with REFERRAL.HOLD_DAYS (src/config/plans.ts)
      IF EXISTS (SELECT 1 FROM payment_reversals WHERE transaction_reference = v_ref AND state = 'confirmed') THEN
        -- The refund reached us BEFORE this payment was applied (webhooks can arrive in any order): the reward is born reversed and pays nothing.
        INSERT INTO referral_ledger (business_id, related_business_id, entry_type, amount_ngn, notes, hold_state, payment_reference, source_billing_event_id, review_note)
          VALUES (b.referred_by_business_id, p_business_id, 'referrer_bonus', reward, 'billing_event ' || p_billing_event_id, 'reversed', v_ref, p_billing_event_id, 'payment was refunded before the reward was created');
        reward := 0;
      ELSE
        INSERT INTO referral_ledger (business_id, related_business_id, entry_type, amount_ngn, notes, hold_state, available_at, payment_reference, source_billing_event_id)
          VALUES (b.referred_by_business_id, p_business_id, 'referrer_bonus', reward, 'billing_event ' || p_billing_event_id, 'held', v_avail, v_ref, p_billing_event_id);
        credited := TRUE;
      END IF;
      UPDATE businesses SET referral_reward_paid = TRUE WHERE id = p_business_id;
    END IF;
  END IF;

  RETURN QUERY SELECT TRUE, b.referred_by_business_id, credited, reward, CASE WHEN credited THEN v_avail ELSE NULL END;
END $$;

-- 4. Release: move rewards whose hold has ended into the available wallet. Once per reward, safe to run any number of times, at the same moment as a
--    withdrawal (both lock the referrer's row first). A reward with an open refund or dispute stays held until it is settled.
CREATE OR REPLACE FUNCTION release_due_referral_rewards(p_business_id UUID DEFAULT NULL, p_now TIMESTAMPTZ DEFAULT NOW())
RETURNS INT LANGUAGE plpgsql AS $$
#variable_conflict use_column
#variable_conflict use_column
DECLARE r RECORD; n INT := 0; got UUID;
BEGIN
  FOR r IN
    SELECT l.id, l.business_id FROM referral_ledger l
     WHERE l.entry_type = 'referrer_bonus' AND l.hold_state = 'held' AND l.available_at <= p_now
       AND (p_business_id IS NULL OR l.business_id = p_business_id)
       AND NOT EXISTS (SELECT 1 FROM payment_reversals pr WHERE pr.transaction_reference = l.payment_reference AND pr.state IN ('open', 'needs_decision'))
     ORDER BY l.business_id, l.created_at
  LOOP
    PERFORM 1 FROM businesses WHERE id = r.business_id FOR UPDATE;                  -- same lock order as request_payout and the reversal
    UPDATE referral_ledger SET hold_state = 'released' WHERE id = r.id AND hold_state = 'held'
       AND NOT EXISTS (SELECT 1 FROM payment_reversals pr WHERE pr.transaction_reference = payment_reference AND pr.state IN ('open', 'needs_decision'))
    RETURNING id INTO got;
    IF got IS NOT NULL THEN
      UPDATE businesses SET referral_wallet_ngn = referral_wallet_ngn + (SELECT amount_ngn FROM referral_ledger WHERE id = r.id), updated_at = NOW() WHERE id = r.business_id;
      n := n + 1; got := NULL;
    END IF;
  END LOOP;
  RETURN n;
END $$;

-- 5. Take back the reward of a payment that was refunded / reversed. Never negative: not enough in the wallet → 'review' for a person.
CREATE OR REPLACE FUNCTION reverse_referral_reward(p_reference TEXT)
RETURNS TABLE (outcome TEXT, referrer_id UUID, amount_ngn NUMERIC, detail TEXT)
LANGUAGE plpgsql AS $$
#variable_conflict use_column
DECLARE l referral_ledger%ROWTYPE; bal NUMERIC;
BEGIN
  SELECT * INTO l FROM referral_ledger WHERE payment_reference = p_reference AND entry_type = 'referrer_bonus' LIMIT 1;
  IF NOT FOUND THEN RETURN QUERY SELECT 'no_reward'::TEXT, NULL::UUID, 0::NUMERIC, NULL::TEXT; RETURN; END IF;
  PERFORM 1 FROM businesses WHERE id = l.business_id FOR UPDATE;
  SELECT * INTO l FROM referral_ledger WHERE id = l.id FOR UPDATE;                  -- read again, now that nobody else can change it
  IF l.hold_state = 'held' THEN
    UPDATE referral_ledger SET hold_state = 'reversed', review_note = 'payment reversed while the reward was still held' WHERE id = l.id;
    RETURN QUERY SELECT 'reversed_held'::TEXT, l.business_id, l.amount_ngn, 'the reward was still held, so nothing had reached the wallet'::TEXT; RETURN;
  ELSIF l.hold_state = 'released' THEN
    SELECT referral_wallet_ngn INTO bal FROM businesses WHERE id = l.business_id;
    IF bal >= l.amount_ngn THEN
      UPDATE businesses SET referral_wallet_ngn = referral_wallet_ngn - l.amount_ngn, updated_at = NOW() WHERE id = l.business_id;
      UPDATE referral_ledger SET hold_state = 'reversed', review_note = 'payment reversed after the reward became available; taken back from the wallet' WHERE id = l.id;
      INSERT INTO referral_ledger (business_id, related_business_id, entry_type, amount_ngn, notes, payment_reference)
        VALUES (l.business_id, l.related_business_id, 'reward_reversal', -l.amount_ngn, 'reversal of ledger ' || l.id, NULL);
      RETURN QUERY SELECT 'reversed_available'::TEXT, l.business_id, l.amount_ngn, 'taken back from the available wallet'::TEXT; RETURN;
    END IF;
    UPDATE referral_ledger SET hold_state = 'review',
      review_note = 'payment reversed but the wallet holds only ₦' || bal || ' of the ₦' || l.amount_ngn || ' reward: the rest was withdrawn or used on a renewal'
      WHERE id = l.id;
    RETURN QUERY SELECT 'needs_review'::TEXT, l.business_id, l.amount_ngn, ('wallet ₦' || bal || ', reward ₦' || l.amount_ngn)::TEXT; RETURN;
  END IF;
  RETURN QUERY SELECT 'already_handled'::TEXT, l.business_id, l.amount_ngn, l.hold_state; 
END $$;

-- 6. A refund or dispute event for a payment (from the Paystack webhook). Idempotent and order-proof: each event has a rank and only a higher
--    rank changes anything, so a duplicate, a late "pending" after "processed", or a failed-then-processed mix-up cannot undo a decision.
CREATE OR REPLACE FUNCTION apply_payment_reversal(p_billing_event_id UUID, p_reference TEXT, p_kind TEXT, p_event TEXT, p_amount_ngn NUMERIC DEFAULT NULL)
RETURNS TABLE (outcome TEXT, referrer_id UUID, amount_ngn NUMERIC, detail TEXT)
LANGUAGE plpgsql AS $$
#variable_conflict use_column
DECLARE rk INT; target TEXT; cur payment_reversals%ROWTYPE; paid NUMERIC; got UUID;
BEGIN
  IF p_kind NOT IN ('refund', 'dispute') OR coalesce(trim(p_reference), '') = '' THEN RETURN QUERY SELECT 'ignored'::TEXT, NULL::UUID, 0::NUMERIC, 'bad input'::TEXT; RETURN; END IF;
  rk := CASE p_event WHEN 'refund.pending' THEN 1 WHEN 'refund.needs-attention' THEN 1 WHEN 'refund.processing' THEN 2 WHEN 'refund.processed' THEN 3 WHEN 'refund.failed' THEN 3
                     WHEN 'charge.dispute.create' THEN 1 WHEN 'charge.dispute.remind' THEN 1 WHEN 'charge.dispute.resolve' THEN 3 ELSE 0 END;
  IF rk = 0 THEN RETURN QUERY SELECT 'ignored'::TEXT, NULL::UUID, 0::NUMERIC, 'not a reversal event'::TEXT; RETURN; END IF;
  target := CASE p_event WHEN 'refund.processed' THEN 'confirmed' WHEN 'refund.failed' THEN 'cancelled' WHEN 'charge.dispute.resolve' THEN 'needs_decision' ELSE 'open' END;

  INSERT INTO payment_reversals (transaction_reference, kind, state, rank, last_event, amount_ngn, billing_event_id)
    VALUES (p_reference, p_kind, target, rk, p_event, p_amount_ngn, p_billing_event_id)
    ON CONFLICT (transaction_reference, kind) DO UPDATE SET state = EXCLUDED.state, rank = EXCLUDED.rank, last_event = EXCLUDED.last_event,
        amount_ngn = coalesce(EXCLUDED.amount_ngn, payment_reversals.amount_ngn), billing_event_id = EXCLUDED.billing_event_id, updated_at = NOW()
      WHERE payment_reversals.rank < EXCLUDED.rank
    RETURNING id INTO got;
  IF got IS NULL THEN RETURN QUERY SELECT 'stale'::TEXT, NULL::UUID, 0::NUMERIC, 'an older or repeated event: nothing changed'::TEXT; RETURN; END IF;

  IF target = 'open' THEN RETURN QUERY SELECT 'frozen'::TEXT, NULL::UUID, 0::NUMERIC, 'the reward cannot be released while this is open'::TEXT; RETURN; END IF;
  IF target = 'cancelled' THEN RETURN QUERY SELECT 'unfrozen'::TEXT, NULL::UUID, 0::NUMERIC, 'the refund failed'::TEXT; RETURN; END IF;
  IF target = 'needs_decision' THEN RETURN QUERY SELECT 'needs_decision'::TEXT, NULL::UUID, 0::NUMERIC, 'a dispute was resolved: a person decides'::TEXT; RETURN; END IF;

  -- A refund that has been PROCESSED. Only a refund of everything the customer paid in cash removes the reward by itself; a partial refund waits for a person.
  SELECT amount_ngn INTO paid FROM billing_events WHERE paystack_reference = p_reference AND event_type = 'charge.success' LIMIT 1;
  IF p_amount_ngn IS NOT NULL AND paid IS NOT NULL AND p_amount_ngn < paid THEN
    UPDATE payment_reversals SET state = 'needs_decision' WHERE transaction_reference = p_reference AND kind = p_kind;
    RETURN QUERY SELECT 'partial_refund_review'::TEXT, NULL::UUID, p_amount_ngn, ('refunded ₦' || p_amount_ngn || ' of ₦' || paid)::TEXT; RETURN;
  END IF;
  RETURN QUERY SELECT * FROM reverse_referral_reward(p_reference);
END $$;

-- 7. A person's decision on something the system would not decide alone (a resolved dispute, a partial refund).
CREATE OR REPLACE FUNCTION settle_payment_reversal(p_reference TEXT, p_outcome TEXT)
RETURNS TABLE (outcome TEXT, referrer_id UUID, amount_ngn NUMERIC, detail TEXT)
LANGUAGE plpgsql AS $$
#variable_conflict use_column
BEGIN
  IF p_outcome NOT IN ('reverse', 'dismiss') THEN RETURN QUERY SELECT 'ignored'::TEXT, NULL::UUID, 0::NUMERIC, 'use reverse or dismiss'::TEXT; RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM payment_reversals WHERE transaction_reference = p_reference AND state IN ('open', 'needs_decision')) THEN
    RETURN QUERY SELECT 'nothing_open'::TEXT, NULL::UUID, 0::NUMERIC, 'no open refund or dispute for that reference'::TEXT; RETURN;
  END IF;
  IF p_outcome = 'dismiss' THEN
    UPDATE payment_reversals SET state = 'cancelled', updated_at = NOW() WHERE transaction_reference = p_reference AND state IN ('open', 'needs_decision');
    RETURN QUERY SELECT 'dismissed'::TEXT, NULL::UUID, 0::NUMERIC, 'the reward continues'::TEXT; RETURN;
  END IF;
  UPDATE payment_reversals SET state = 'confirmed', updated_at = NOW() WHERE transaction_reference = p_reference AND state IN ('open', 'needs_decision');
  RETURN QUERY SELECT * FROM reverse_referral_reward(p_reference);
END $$;

-- 8. Close a flagged reward after the money was dealt with outside the system (recovered from later rewards, or written off).
CREATE OR REPLACE FUNCTION close_referral_review(p_ledger_id UUID, p_note TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql AS $$
#variable_conflict use_column
#variable_conflict use_column
BEGIN
  UPDATE referral_ledger SET hold_state = 'reversed', review_note = coalesce(review_note, '') || ' | closed: ' || coalesce(p_note, '') WHERE id = p_ledger_id AND hold_state = 'review';
  RETURN FOUND;
END $$;

-- 9. What the referrer sees. available = the wallet; pending = held rewards; the rest are history. Read-only.
CREATE OR REPLACE FUNCTION referral_summary(p_business_id UUID)
RETURNS JSON LANGUAGE sql STABLE AS $$
  SELECT json_build_object(
    'available', (SELECT referral_wallet_ngn FROM businesses WHERE id = p_business_id),
    'pending', coalesce((SELECT sum(amount_ngn) FROM referral_ledger WHERE business_id = p_business_id AND entry_type = 'referrer_bonus' AND hold_state = 'held'), 0),
    'disputed', coalesce((SELECT sum(l.amount_ngn) FROM referral_ledger l WHERE l.business_id = p_business_id AND l.entry_type = 'referrer_bonus' AND l.hold_state = 'held'
                  AND EXISTS (SELECT 1 FROM payment_reversals pr WHERE pr.transaction_reference = l.payment_reference AND pr.state IN ('open', 'needs_decision'))), 0),
    'next_release_at', (SELECT min(available_at) FROM referral_ledger WHERE business_id = p_business_id AND entry_type = 'referrer_bonus' AND hold_state = 'held'),
    'withdrawn', coalesce((SELECT -sum(amount_ngn) FROM referral_ledger WHERE business_id = p_business_id AND entry_type = 'cash_payout' AND status = 'completed'), 0),
    'payout_pending', coalesce((SELECT -sum(amount_ngn) FROM referral_ledger WHERE business_id = p_business_id AND entry_type = 'cash_payout' AND status = 'pending'), 0),
    'reversed', coalesce((SELECT sum(amount_ngn) FROM referral_ledger WHERE business_id = p_business_id AND entry_type = 'referrer_bonus' AND hold_state = 'reversed'), 0),
    'review', coalesce((SELECT sum(amount_ngn) FROM referral_ledger WHERE business_id = p_business_id AND entry_type = 'referrer_bonus' AND hold_state = 'review'), 0),
    'held', coalesce((SELECT json_agg(json_build_object('amount', amount_ngn, 'available_at', available_at) ORDER BY available_at) FROM referral_ledger
                      WHERE business_id = p_business_id AND entry_type = 'referrer_bonus' AND hold_state = 'held'), '[]'::json)
  );
$$;

-- Nothing here may be called by an app user: only the server (service role).
REVOKE EXECUTE ON FUNCTION apply_subscription_payment(UUID, UUID, TEXT, TEXT, NUMERIC, NUMERIC) FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION release_due_referral_rewards(UUID, TIMESTAMPTZ), reverse_referral_reward(TEXT), apply_payment_reversal(UUID, TEXT, TEXT, TEXT, NUMERIC),
  settle_payment_reversal(TEXT, TEXT), close_referral_review(UUID, TEXT), referral_summary(UUID) FROM anon, authenticated, PUBLIC;
