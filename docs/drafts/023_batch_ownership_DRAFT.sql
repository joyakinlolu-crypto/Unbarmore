-- ============================================================================
-- DRAFT 023 (NOT APPLIED, NOT IN supabase/migrations): business ownership inside confirm_batch and undo_batch.
-- Today both functions act on a batch id alone; the bot checks ownership first (flows/ledger.ts canTouchBatch). This makes the database check it too.
--
-- Why it was not done in the staff-permissions change: it must be ordered with a bot deploy.
--  * The old functions must be DROPPED first. Leaving them beside the new ones makes a call with only p_batch_id ambiguous ("function is not unique").
--  * The new second argument defaults to NULL, so the CURRENT bot (which passes only p_batch_id) keeps working unchanged after this runs.
--  * Then deploy a bot that passes p_business_id (src/db/supabase.ts confirmBatch/undoBatch), and only then (optionally) make it required.
-- Run in ONE transaction. After it, run supabase/tests/021_privileges_test.sql: the REVOKE below matters (new functions are executable by PUBLIC otherwise).
-- ============================================================================
BEGIN;
DROP FUNCTION IF EXISTS confirm_batch(UUID);
DROP FUNCTION IF EXISTS undo_batch(UUID);

CREATE FUNCTION confirm_batch(p_batch_id UUID, p_business_id UUID DEFAULT NULL)
RETURNS INT LANGUAGE plpgsql AS $$
DECLARE t RECORD; n INT := 0;
BEGIN
  FOR t IN SELECT * FROM transactions WHERE batch_id = p_batch_id AND status = 'pending_confirm' AND (p_business_id IS NULL OR business_id = p_business_id) FOR UPDATE LOOP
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

CREATE FUNCTION undo_batch(p_batch_id UUID, p_business_id UUID DEFAULT NULL)
RETURNS BOOLEAN LANGUAGE plpgsql AS $$
DECLARE t RECORD; touched INT := 0;
BEGIN
  FOR t IN SELECT * FROM transactions WHERE batch_id = p_batch_id AND (p_business_id IS NULL OR business_id = p_business_id)
            AND (status = 'pending_confirm' OR (status = 'confirmed' AND confirmed_at > NOW() - INTERVAL '5 minutes'))
           FOR UPDATE LOOP
    touched := touched + 1;
    IF t.status = 'confirmed' THEN
      IF t.product_id IS NOT NULL THEN
        IF t.tx_type = 'sale' THEN
          UPDATE products SET stock_qty = stock_qty + t.quantity WHERE id = t.product_id;
        ELSIF t.tx_type = 'restock' THEN
          UPDATE products SET stock_qty = stock_qty - t.quantity,
                 cost_price_ngn = COALESCE(previous_cost_price_ngn, cost_price_ngn) WHERE id = t.product_id;
        END IF;
      END IF;
      IF t.customer_id IS NOT NULL THEN
        IF t.tx_type = 'sale' THEN
          UPDATE customers SET total_spent_ngn = GREATEST(0, total_spent_ngn - t.total_amount_ngn),
                 outstanding_debt_ngn = GREATEST(0, outstanding_debt_ngn - GREATEST(0, t.balance_due_ngn))
           WHERE id = t.customer_id;
        ELSIF t.tx_type = 'debt_repayment' THEN
          UPDATE customers SET outstanding_debt_ngn = outstanding_debt_ngn + t.amount_paid_ngn,
                 debt_since = COALESCE(debt_since, NOW()) WHERE id = t.customer_id;
        END IF;
      END IF;
    END IF;
    UPDATE transactions SET status = 'undone' WHERE id = t.id;
  END LOOP;
  RETURN touched > 0;
END $$;

REVOKE EXECUTE ON FUNCTION confirm_batch(UUID, UUID), undo_batch(UUID, UUID) FROM PUBLIC, anon, authenticated;
COMMIT;
