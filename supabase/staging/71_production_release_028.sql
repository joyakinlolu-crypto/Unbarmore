-- PRODUCTION RELEASE of migration 028 (add a buyer's name to a recorded sale). Run ONLY after the release is approved in writing.
-- 1. A safety gate runs first: if the database is not what this was tested against it stops with a message and changes NOTHING.
-- 2. Then migration 028 (ONE new function; no table, column, row or existing function is touched).
-- 3. The last statement shows function_present, outsiders_cannot_run_it and service_role_can_run_it: all three must say true.
-- Safe to run again. ROLLBACK if ever needed: DROP FUNCTION attach_sale_buyers(UUID, UUID, JSONB);  (sales already named or split stay as they are)

DO $gate$
DECLARE problems text[] := ARRAY[]::text[]; r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('transactions','id'),('transactions','business_id'),('transactions','batch_id'),('transactions','tx_type'),('transactions','status'),('transactions','customer_id'),
      ('transactions','quantity'),('transactions','total_amount_ngn'),('transactions','amount_paid_ngn'),('transactions','description'),('transactions','transaction_date'),
      ('customers','id'),('customers','business_id'),('customers','total_spent_ngn'),('customers','outstanding_debt_ngn'),('customers','debt_since')
    ) v(t, c) LOOP
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = r.t AND column_name = r.c) THEN
      problems := problems || ('column ' || r.t || '.' || r.c || ' is missing')::text;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN problems := problems || 'role service_role does not exist'::text; END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'attach_sale_buyers'
             AND pg_get_function_identity_arguments(p.oid) <> 'p_business_id uuid, p_tx_id uuid, p_parts jsonb') THEN
    problems := problems || 'a function named attach_sale_buyers already exists with a different signature'::text;
  END IF;
  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION E'RELEASE NOT APPLIED (nothing was changed). Send this message back:\n - %', array_to_string(problems, E'\n - ');
  END IF;
END $gate$;

-- ======================= 028_attach_sale_buyers.sql =======================
-- ============================================================================
-- 028: name the buyer(s) of a sale AFTER it was recorded.
-- Why: a sale logged without a name ("sold 5 honey at 7k") could never be given one, so the customer's total spent, their debt and the "who has gone quiet"
-- list never learned about it. The only way was to record the sale again, which doubled the books.
-- This adds ONE function, attach_sale_buyers, and changes nothing that exists (no table, column or existing function is altered). Safe to run twice.
-- What it does, all in one atomic step, for one CONFIRMED SALE that has NO customer yet:
--   - one buyer  -> the sale gets that customer
--   - several    -> the sale is SPLIT by quantity ("3 to Segun, 2 to Mrs Olanrewaju"): the first part keeps the row, the others are copies of it. Money is divided in
--                   proportion to quantity and the last part takes the remainder, so the parts always add up to EXACTLY the original total and amount paid.
--   - each customer's total_spent_ngn and outstanding_debt_ngn are raised exactly as confirm_batch would have done had the name been there at the start
-- It refuses (returns ok:false with a reason, changes nothing) when the sale is not found / not a sale / not confirmed / already has a customer / the quantities
-- do not add up / a customer belongs to another business. Undo (undo_batch) keeps working on a split sale: it reverses each part's customer totals.
-- ROLLBACK: DROP FUNCTION attach_sale_buyers(UUID, UUID, JSONB);  (sales that were already named or split stay as they are; nothing else depends on it)
-- ============================================================================

CREATE OR REPLACE FUNCTION attach_sale_buyers(p_business_id UUID, p_tx_id UUID, p_parts JSONB)
RETURNS JSONB LANGUAGE plpgsql AS $$
DECLARE
  t transactions%ROWTYPE;
  agg JSONB; cnt INT; k INT; q NUMERIC; c UUID; sum_q NUMERIC;
  rem_total NUMERIC; rem_paid NUMERIC; part_total NUMERIC; part_paid NUMERIC;
  new_desc TEXT; new_id UUID; cols TEXT; out JSONB := '[]'::jsonb;
BEGIN
  SELECT * INTO t FROM transactions WHERE id = p_tx_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_found'); END IF;
  IF t.tx_type <> 'sale' THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_a_sale'); END IF;
  IF t.status <> 'confirmed' THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_confirmed'); END IF;
  IF t.customer_id IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'already_named'); END IF;
  IF t.quantity IS NULL OR t.quantity <= 0 THEN RETURN jsonb_build_object('ok', false, 'reason', 'bad_quantity'); END IF;

  IF p_parts IS NULL OR jsonb_typeof(p_parts) <> 'array' OR jsonb_array_length(p_parts) < 1 OR jsonb_array_length(p_parts) > 10 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'bad_parts');
  END IF;

  -- one entry per customer (the same customer named twice is added up), in the order given
  SELECT jsonb_agg(jsonb_build_object('c', cu, 'q', qq) ORDER BY ord), count(*), sum(qq)
    INTO agg, cnt, sum_q
    FROM (SELECT (e ->> 'customer_id')::uuid AS cu, sum((e ->> 'quantity')::numeric) AS qq, min(ord) AS ord
            FROM jsonb_array_elements(p_parts) WITH ORDINALITY x(e, ord) GROUP BY 1) s;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(agg) a WHERE (a ->> 'q')::numeric <= 0) THEN RETURN jsonb_build_object('ok', false, 'reason', 'bad_parts'); END IF;
  IF abs(sum_q - t.quantity) > 0.005 THEN RETURN jsonb_build_object('ok', false, 'reason', 'quantity_mismatch'); END IF;
  IF (SELECT count(*) FROM customers WHERE business_id = p_business_id AND id IN (SELECT (a ->> 'c')::uuid FROM jsonb_array_elements(agg) a)) <> cnt THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'customer_not_found');
  END IF;

  rem_total := t.total_amount_ngn; rem_paid := t.amount_paid_ngn;
  -- every column of the sale except the ones that differ per part (and generated columns, which the database fills itself)
  SELECT string_agg(quote_ident(column_name), ', ') INTO cols FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'transactions' AND is_generated = 'NEVER'
     AND column_name NOT IN ('id', 'quantity', 'total_amount_ngn', 'amount_paid_ngn', 'customer_id', 'description', 'bank_session_id', 'receipt_pdf_url');

  FOR k IN 1..cnt LOOP
    c := ((agg -> (k - 1)) ->> 'c')::uuid; q := ((agg -> (k - 1)) ->> 'q')::numeric;
    IF k < cnt THEN
      part_total := round(t.total_amount_ngn * q / t.quantity, 2); part_paid := round(t.amount_paid_ngn * q / t.quantity, 2);
      rem_total := rem_total - part_total; rem_paid := rem_paid - part_paid;
    ELSE
      part_total := rem_total; part_paid := rem_paid;          -- the last part takes the remainder: the parts add up to exactly the original
    END IF;
    new_desc := CASE WHEN t.description ~ '^\s*\d+(\.\d+)?\s*×' THEN regexp_replace(t.description, '^\s*\d+(\.\d+)?\s*×', trim_scale(q)::text || ' ×') ELSE t.description END;

    IF k = 1 THEN
      UPDATE transactions SET customer_id = c, quantity = q, total_amount_ngn = part_total, amount_paid_ngn = part_paid, description = new_desc WHERE id = t.id;
      new_id := t.id;
    ELSE
      EXECUTE format('INSERT INTO transactions (%s, quantity, total_amount_ngn, amount_paid_ngn, customer_id, description) SELECT %s, $2, $3, $4, $5, $6 FROM transactions WHERE id = $1 RETURNING id', cols, cols)
        INTO new_id USING t.id, q, part_total, part_paid, c, new_desc;
    END IF;

    UPDATE customers SET total_spent_ngn = total_spent_ngn + part_total,
           outstanding_debt_ngn = outstanding_debt_ngn + GREATEST(0, part_total - part_paid),
           debt_since = CASE WHEN part_total - part_paid > 0 THEN COALESCE(debt_since, t.transaction_date) ELSE debt_since END
     WHERE id = c AND business_id = p_business_id;

    out := out || jsonb_build_array(jsonb_build_object('id', new_id, 'customer_id', c, 'quantity', q, 'total', part_total, 'paid', part_paid));
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'rows', out);
END $$;

REVOKE EXECUTE ON FUNCTION attach_sale_buyers(UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION attach_sale_buyers(UUID, UUID, JSONB) TO service_role;

-- ======================= check =======================
SELECT jsonb_pretty(jsonb_build_object(
  'migration', '028 attach_sale_buyers',
  'function_present', EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'attach_sale_buyers' AND pronamespace = 'public'::regnamespace),
  'outsiders_cannot_run_it', NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.proname = 'attach_sale_buyers' AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('public', p.oid, 'EXECUTE'))),
  'service_role_can_run_it', EXISTS (SELECT 1 FROM pg_proc p WHERE p.proname = 'attach_sale_buyers' AND p.pronamespace = 'public'::regnamespace AND has_function_privilege('service_role', p.oid, 'EXECUTE')),
  'sales_data_changed', false)) AS migration_028_check;
