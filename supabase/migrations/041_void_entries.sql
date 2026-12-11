-- ============================================================================
-- 041: remove an OLDER entry.   Run AFTER 001-040.   Safe to run twice.
--
-- Until now an entry could only be undone for 5 minutes after it was saved. A mistake noticed the next day (a duplicate, a wrong amount) could not be
-- removed by anyone. void_batch() takes a whole saved message (batch) out of the books, up to 90 days after it was saved, and puts back what saving it changed:
--   sale            : the stock comes back; the customer's total spent and what they owe go down by this sale
--   restock         : the stock goes back down (never below 0). The product's cost price is NOT restored: it may have been changed since
--   debt payment    : what the customer owes goes back up
--   expense         : nothing else to put back
-- Nothing is deleted. The rows stay with status 'undone' plus who removed them, when, and why, so the books keep a trail. Reports already ignore 'undone'.
-- Money already received against a removed sale is NOT removed (a payment entry is its own entry; remove it separately if it was also a mistake).
-- A bill payment that is removed reopens its bill by itself (MY BILLS counts only confirmed payments).
-- It only touches the business it is called for, and only entries that are still 'confirmed'.
--
-- Rollback: DROP FUNCTION IF EXISTS void_batch(UUID, UUID, UUID, TEXT, INT);
--           ALTER TABLE transactions DROP COLUMN IF EXISTS voided_at, DROP COLUMN IF EXISTS voided_by_user_id, DROP COLUMN IF EXISTS void_reason;
--           (entries already removed stay removed: set their status back to 'confirmed' by hand only after checking stock and balances)
-- ============================================================================
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS voided_by_user_id UUID;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS void_reason TEXT;

CREATE OR REPLACE FUNCTION void_batch(p_business_id UUID, p_batch_id UUID, p_user_id UUID DEFAULT NULL, p_reason TEXT DEFAULT NULL, p_max_age_days INT DEFAULT 90)
RETURNS INT LANGUAGE plpgsql AS $$
DECLARE t RECORD; n INT := 0;
BEGIN
  FOR t IN SELECT * FROM transactions
            WHERE batch_id = p_batch_id AND business_id = p_business_id AND status = 'confirmed'
              AND COALESCE(confirmed_at, created_at) > NOW() - make_interval(days => p_max_age_days)
              FOR UPDATE LOOP
    n := n + 1;
    IF t.tx_type = 'sale' THEN
      IF t.product_id IS NOT NULL THEN
        UPDATE products SET stock_qty = stock_qty + t.quantity, updated_at = NOW() WHERE id = t.product_id AND business_id = p_business_id;
      END IF;
      IF t.customer_id IS NOT NULL THEN
        UPDATE customers SET total_spent_ngn = GREATEST(0, total_spent_ngn - t.total_amount_ngn),
               outstanding_debt_ngn = GREATEST(0, outstanding_debt_ngn - GREATEST(0, t.balance_due_ngn))
         WHERE id = t.customer_id AND business_id = p_business_id;
      END IF;
    ELSIF t.tx_type = 'restock' THEN
      IF t.product_id IS NOT NULL THEN
        UPDATE products SET stock_qty = GREATEST(0, stock_qty - t.quantity), updated_at = NOW() WHERE id = t.product_id AND business_id = p_business_id;
      END IF;
    ELSIF t.tx_type = 'debt_repayment' THEN
      IF t.customer_id IS NOT NULL THEN
        UPDATE customers SET outstanding_debt_ngn = outstanding_debt_ngn + t.amount_paid_ngn, debt_since = COALESCE(debt_since, NOW())
         WHERE id = t.customer_id AND business_id = p_business_id;
      END IF;
    END IF;
    UPDATE transactions SET status = 'undone', voided_at = NOW(), voided_by_user_id = p_user_id, void_reason = left(p_reason, 120) WHERE id = t.id;
  END LOOP;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION void_batch(UUID, UUID, UUID, TEXT, INT) FROM PUBLIC, anon, authenticated;
