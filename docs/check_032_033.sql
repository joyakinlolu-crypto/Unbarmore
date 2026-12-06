-- Run AFTER apply_032_033.sql. Every row should say ok = true.
SELECT 'hold columns exist' AS check, count(*) = 5 AS ok FROM information_schema.columns
  WHERE table_name = 'referral_ledger' AND column_name IN ('hold_state', 'available_at', 'payment_reference', 'source_billing_event_id', 'review_note')
UNION ALL SELECT 'payment_reversals table exists', to_regclass('public.payment_reversals') IS NOT NULL
UNION ALL SELECT 'all 7 functions exist', count(*) = 7 FROM pg_proc WHERE proname IN
  ('apply_subscription_payment', 'release_due_referral_rewards', 'reverse_referral_reward', 'apply_payment_reversal', 'settle_payment_reversal', 'close_referral_review', 'referral_summary')
UNION ALL SELECT 'no wallet is negative', count(*) = 0 FROM businesses WHERE referral_wallet_ngn < 0
UNION ALL SELECT 'old rewards untouched (none were marked held)', count(*) = 0 FROM referral_ledger WHERE hold_state IS NOT NULL;
