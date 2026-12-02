-- PRODUCTION RELEASE of migration 029 (a sale recorded for an EARLIER day must not drag a product's price or "last sold" date backwards). Run ONLY after the release is approved in writing.
-- 1. A safety gate runs first: if the database is not what this was tested against it stops with a message and changes NOTHING.
--    It also refuses if confirm_batch is not exactly the version this was written for (migration 005), so it can never overwrite somebody's newer version.
-- 2. Then migration 029: the body of ONE existing function (confirm_batch) is replaced. No table, column, row or permission is touched.
-- 3. The last statement shows the result: function_present, new_rule_installed, same_permissions_as_before and no_data_changed should all say true.
-- Safe to run again. ROLLBACK if ever needed: re-run the confirm_batch definition from supabase/migrations/005_true_profit.sql (sales already recorded are not affected either way).

DO $gate$
DECLARE problems text[] := ARRAY[]::text[]; r record; body text; n int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('transactions','id'),('transactions','batch_id'),('transactions','status'),('transactions','tx_type'),('transactions','product_id'),('transactions','customer_id'),
      ('transactions','quantity'),('transactions','unit_price_ngn'),('transactions','unit_cost_ngn'),('transactions','total_amount_ngn'),('transactions','amount_paid_ngn'),
      ('transactions','balance_due_ngn'),('transactions','transaction_date'),('transactions','confirmed_at'),
      ('products','id'),('products','stock_qty'),('products','last_sold_at'),('products','selling_price_ngn'),('products','cost_price_ngn'),('products','previous_cost_price_ngn'),('products','updated_at'),
      ('customers','id'),('customers','total_spent_ngn'),('customers','outstanding_debt_ngn'),('customers','debt_since')
    ) v(t, c) LOOP
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = r.t AND column_name = r.c) THEN
      problems := problems || ('column ' || r.t || '.' || r.c || ' is missing')::text;
    END IF;
  END LOOP;
  SELECT count(*) INTO n FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'confirm_batch';
  IF n <> 1 THEN
    problems := problems || ('expected exactly one function named confirm_batch, found ' || n)::text;
  ELSE
    SELECT p.prosrc INTO body FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'confirm_batch';
    IF (SELECT pg_get_function_identity_arguments(p.oid) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'confirm_batch') <> 'p_batch_id uuid' THEN
      problems := problems || 'confirm_batch has an unexpected signature'::text;
    ELSIF position('last_sold_at = t.transaction_date' IN body) = 0 AND position('GREATEST(COALESCE(last_sold_at, t.transaction_date), t.transaction_date)' IN body) = 0 THEN
      problems := problems || 'confirm_batch is not the version this release was written for (neither the 005 version nor the 029 version)'::text;
    END IF;
  END IF;
  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION E'RELEASE NOT APPLIED (nothing was changed). Send this message back:\n - %', array_to_string(problems, E'\n - ');
  END IF;
  -- remember who may run it now, to prove below that this release did not change that
  PERFORM set_config('unbarmore.confirm_batch_acl_before',
    (SELECT coalesce(p.proacl::text, 'default') FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'confirm_batch'), false);
  PERFORM set_config('unbarmore.rows_before',
    (SELECT (SELECT count(*) FROM transactions) || ',' || (SELECT count(*) FROM products) || ',' || (SELECT count(*) FROM customers) || ',' || (SELECT coalesce(sum(total_spent_ngn), 0) FROM customers)), false);
END $gate$;

-- ======================= 029_backdated_sales_keep_latest.sql =======================
-- ============================================================================
-- 029: a sale recorded for an EARLIER day must not drag a product backwards.
-- Why: confirm_batch set products.last_sold_at and products.selling_price_ngn from every confirmed sale, in the order they were CONFIRMED. That was harmless while
-- a sale was always dated "now". With catch-up recording ("Yesterday: sold 2 honey 6k") an older sale would overwrite the newer price and an older "last sold" date,
-- which makes a product that sold today look unsold for days (dead-stock list) and sets the wrong price on the next flyer, video and price check.
-- What changes (everything else in confirm_batch is byte-for-byte what 005 had):
--   - last_sold_at       = the LATER of what it was and this sale's date (it never goes backwards)
--   - selling_price_ngn  = this sale's price only when no confirmed sale of that product is dated later than it
-- Only the function body changes. No table, column or data is touched, and nothing is rewritten. Safe to run twice.
-- ROLLBACK: re-run the confirm_batch definition from 005_true_profit.sql.
-- ============================================================================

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
        UPDATE products SET stock_qty = stock_qty - t.quantity,
               last_sold_at = GREATEST(COALESCE(last_sold_at, t.transaction_date), t.transaction_date),
               selling_price_ngn = CASE WHEN EXISTS (SELECT 1 FROM transactions o WHERE o.product_id = t.product_id AND o.tx_type = 'sale' AND o.status = 'confirmed'
                                                       AND o.id <> t.id AND o.transaction_date > t.transaction_date)
                                        THEN selling_price_ngn ELSE COALESCE(t.unit_price_ngn, selling_price_ngn) END,
               updated_at = NOW()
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

-- ======================= check =======================
SELECT jsonb_pretty(jsonb_build_object(
  'migration', '029 backdated sales keep latest',
  'function_present', EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'confirm_batch' AND pronamespace = 'public'::regnamespace),
  'new_rule_installed', EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'confirm_batch' AND pronamespace = 'public'::regnamespace AND position('GREATEST(COALESCE(last_sold_at, t.transaction_date), t.transaction_date)' IN prosrc) > 0),
  'same_permissions_as_before', coalesce((SELECT coalesce(p.proacl::text, 'default') FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'confirm_batch') = current_setting('unbarmore.confirm_batch_acl_before', true), false),
  'no_data_changed', coalesce(current_setting('unbarmore.rows_before', true) = (SELECT (SELECT count(*) FROM transactions) || ',' || (SELECT count(*) FROM products) || ',' || (SELECT count(*) FROM customers) || ',' || (SELECT coalesce(sum(total_spent_ngn), 0) FROM customers)), false))) AS migration_029_check;
