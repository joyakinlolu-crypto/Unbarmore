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
