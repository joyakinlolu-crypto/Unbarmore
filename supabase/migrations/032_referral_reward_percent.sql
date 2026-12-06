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
