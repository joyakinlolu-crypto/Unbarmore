-- ============================================================================
-- 045: a third paid plan, "lite" (5,000 naira a month).   Run AFTER 044.   Safe to run twice.
-- Nothing changes for anyone until Lite is switched on in the bot (LITE_ENABLED=true) and a shop pays for it. This migration only makes the database ACCEPT the plan:
--   1. the allowed plan names now include 'lite';
--   2. the hourly downgrade (paid plan lapsed more than 3 days ago -> free) now covers 'lite' too, so a lapsed Lite shop is never left on a paid plan;
--   3. the payment function (apply_subscription_payment, as in migration 033) lets a Lite shop's referrer earn the same share of the first payment (30% monthly, 20% yearly).
-- Rollback (only if no shop is on 'lite'): ALTER TABLE businesses DROP CONSTRAINT businesses_subscription_tier_check;
--   ALTER TABLE businesses ADD CONSTRAINT businesses_subscription_tier_check CHECK (subscription_tier IN ('trial','free_limited','starter_5k','growth_15k'));
--   then re-run the downgrade_expired() block of 001 and the apply_subscription_payment block of 033.
-- ============================================================================

-- 1. Allowed plan names.
ALTER TABLE businesses DROP CONSTRAINT IF EXISTS businesses_subscription_tier_check;
ALTER TABLE businesses ADD CONSTRAINT businesses_subscription_tier_check
  CHECK (subscription_tier IN ('trial', 'free_limited', 'lite', 'starter_5k', 'growth_15k'));

-- 2. Hourly downgrade: trial -> free when the trial ends; a lapsed paid plan (3-day grace for card retries) -> free. Never hard-lock.
CREATE OR REPLACE FUNCTION downgrade_expired()
RETURNS SETOF UUID LANGUAGE sql AS $$
  UPDATE businesses SET subscription_tier = 'free_limited',
         videos_used_this_month = 0, ocr_scans_used_this_month = 0, tx_logged_this_month = 0,
         pdf_receipts_used_this_month = 0, ceo_reports_used_this_month = 0,
         usage_period_start = CURRENT_DATE, updated_at = NOW()
   WHERE (subscription_tier = 'trial' AND trial_ends_at < NOW())
      OR (subscription_tier IN ('lite', 'starter_5k', 'growth_15k') AND subscription_expires_at < NOW() - INTERVAL '3 days')
  RETURNING id;
$$;

-- 3. The qualifying payment function: identical to migration 033, except that 'lite' also earns the referral reward.
CREATE OR REPLACE FUNCTION apply_subscription_payment(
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
    reward := CASE WHEN p_tier IN ('growth_15k', 'starter_5k', 'lite')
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
