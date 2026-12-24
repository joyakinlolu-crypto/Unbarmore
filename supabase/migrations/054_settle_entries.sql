-- ============================================================================
-- 054: settle entries that were saved as UNPAID but were really paid.   Run AFTER 001-053.   Safe to run twice.
--
-- Why: a sale saved with nothing paid and no customer name becomes a debt on a made-up customer (the owner then sees money owed that nobody owes). Once the OWNER has said
-- which entries were really paid, this marks exactly those entries as paid in full (cash, transfer or POS) and takes the same amount off what the customer is shown as owing.
-- It is the reverse of how confirm_batch raised the debt, so the shop's books end up as if the sale had been recorded as paid in the first place.
--
-- It is NOT run by the app. Only the service role (the SQL editor) can call it, and it has a preview:
--   SELECT settle_entries('<business id>', ARRAY['<entry id>', ...]::uuid[], 'cash', 'owner said these were paid, 24 Dec');           -- preview: changes nothing
--   SELECT settle_entries('<business id>', ARRAY['<entry id>', ...]::uuid[], 'cash', 'owner said these were paid, 24 Dec', true);     -- does it
-- All or nothing: if ANY listed entry is not a confirmed sale of that business that still has money owing, nothing is changed and it says which one.
-- Every use is written to admin_audit. Money already received is never counted twice (an entry with nothing owing is refused).
--
-- Rollback: UPDATE transactions SET amount_paid_ngn = 0, payment_method = 'credit' WHERE id IN (...);  then raise the customer's outstanding_debt_ngn by the same amount.
--           (the admin_audit row for each use lists the entries and amounts)
-- ============================================================================
CREATE OR REPLACE FUNCTION settle_entries(p_business_id UUID, p_tx_ids UUID[], p_method TEXT, p_note TEXT, p_apply BOOLEAN DEFAULT FALSE)
RETURNS JSONB LANGUAGE plpgsql AS $$
DECLARE
  t RECORD; found UUID[] := ARRAY[]::UUID[]; bad UUID[] := ARRAY[]::UUID[]; entries JSONB := '[]'::JSONB; total NUMERIC := 0; biz_name TEXT; one UUID;
BEGIN
  IF p_method IS NULL OR p_method NOT IN ('cash', 'transfer', 'pos') THEN RETURN jsonb_build_object('ok', FALSE, 'reason', 'method must be cash, transfer or pos'); END IF;
  IF p_note IS NULL OR length(btrim(p_note)) < 5 THEN RETURN jsonb_build_object('ok', FALSE, 'reason', 'a note saying who confirmed this is required'); END IF;
  IF p_tx_ids IS NULL OR cardinality(p_tx_ids) = 0 THEN RETURN jsonb_build_object('ok', FALSE, 'reason', 'no entries listed'); END IF;
  SELECT name INTO biz_name FROM businesses WHERE id = p_business_id;
  IF biz_name IS NULL THEN RETURN jsonb_build_object('ok', FALSE, 'reason', 'no such business'); END IF;

  FOR t IN SELECT * FROM transactions WHERE id = ANY (p_tx_ids) AND business_id = p_business_id AND status = 'confirmed' AND tx_type = 'sale' AND balance_due_ngn > 0 ORDER BY transaction_date FOR UPDATE LOOP
    found := found || t.id;
    total := total + t.balance_due_ngn;
    entries := entries || jsonb_build_object('id', t.id, 'description', t.description, 'total', t.total_amount_ngn, 'owed_before', t.balance_due_ngn, 'date', t.transaction_date::date);
  END LOOP;
  FOREACH one IN ARRAY p_tx_ids LOOP IF NOT (one = ANY (found)) THEN bad := bad || one; END IF; END LOOP;
  IF cardinality(bad) > 0 THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'these entries are not confirmed sales of this business with money still owing: nothing was changed', 'entries', to_jsonb(bad));
  END IF;
  IF NOT p_apply THEN
    RETURN jsonb_build_object('ok', TRUE, 'applied', FALSE, 'business', biz_name, 'count', cardinality(found), 'total_settled', total, 'entries', entries, 'next', 'run again with p_apply = true to do it');
  END IF;

  FOR t IN SELECT * FROM transactions WHERE id = ANY (found) FOR UPDATE LOOP
    IF t.customer_id IS NOT NULL THEN
      UPDATE customers SET outstanding_debt_ngn = GREATEST(0, outstanding_debt_ngn - t.balance_due_ngn),
             debt_since = CASE WHEN outstanding_debt_ngn - t.balance_due_ngn <= 0 THEN NULL ELSE debt_since END
       WHERE id = t.customer_id AND business_id = p_business_id;
    END IF;
    UPDATE transactions SET amount_paid_ngn = total_amount_ngn, payment_method = p_method WHERE id = t.id;
  END LOOP;
  INSERT INTO admin_audit (action, business_id, business_name, detail)
  VALUES ('settle_entries', p_business_id, biz_name, jsonb_build_object('method', p_method, 'note', left(p_note, 200), 'total_settled', total, 'entries', entries));
  RETURN jsonb_build_object('ok', TRUE, 'applied', TRUE, 'business', biz_name, 'count', cardinality(found), 'total_settled', total, 'entries', entries);
END $$;
REVOKE ALL ON FUNCTION settle_entries(UUID, UUID[], TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
