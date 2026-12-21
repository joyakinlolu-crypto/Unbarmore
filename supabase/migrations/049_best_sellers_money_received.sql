-- 049 — Best sellers count MONEY RECEIVED, not money promised.
-- A ₦6,000,000 sale of which ₦500,000 was paid used to put ₦6,000,000 against the product. Now it counts ₦500,000 (what was paid, never more than the sale),
-- the same rule as the profit. The column keeps its name (revenue_ngn) so nothing that reads it breaks; everything that shows it now says "money received".
-- Used by: BEST SELLERS on WhatsApp, the weekly report, the morning note, the monthly statement PDF and the advisor. Safe to run twice.
CREATE OR REPLACE FUNCTION top_products(p_business_id UUID, p_from TIMESTAMPTZ, p_to TIMESTAMPTZ, p_limit INT DEFAULT 5)
RETURNS TABLE (name TEXT, qty NUMERIC, revenue_ngn NUMERIC) LANGUAGE sql STABLE AS $$
  SELECT COALESCE(p.name, t.description), SUM(t.quantity), SUM(LEAST(t.total_amount_ngn, GREATEST(0, COALESCE(t.amount_paid_ngn, 0))))
    FROM transactions t LEFT JOIN products p ON p.id = t.product_id
   WHERE t.business_id = p_business_id AND t.status = 'confirmed' AND t.tx_type = 'sale'
     AND t.transaction_date >= p_from AND t.transaction_date < p_to
   GROUP BY 1 ORDER BY 3 DESC LIMIT p_limit;
$$;
