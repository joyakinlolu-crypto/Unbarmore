-- 048 — Staff can log in to the web app (their own page: record a sale or a customer payment, and see only what THEY recorded).
-- The one-time login link now also works for an ACTIVE STAFF member. Nothing else changes: the link is still single-use, still expires in 15 minutes,
-- and the website decides what each role may see (owners: everything as before; staff: only their own page).
-- Safe to run twice. Owners are not affected.
CREATE OR REPLACE FUNCTION consume_magic_token(p_token_hash TEXT)
RETURNS TABLE (user_id UUID, business_id UUID, role TEXT) LANGUAGE sql AS $$
  WITH t AS (
    UPDATE web_magic_tokens SET used_at = NOW()
     WHERE token_hash = p_token_hash AND used_at IS NULL AND expires_at > NOW()
    RETURNING web_magic_tokens.user_id AS uid, web_magic_tokens.business_id AS bid
  )
  SELECT u.id, u.business_id, u.role FROM t JOIN business_users u ON u.id = t.uid
   WHERE u.is_active AND u.role IN ('owner', 'staff');
$$;
REVOKE EXECUTE ON FUNCTION consume_magic_token FROM anon, authenticated, PUBLIC;
