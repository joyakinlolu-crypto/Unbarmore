-- ============================================================================
-- 025: the usage ledger. One row per LOGICAL OPERATION that costs the shop something (a quota unit, a video credit, a flyer).
--
-- Lifecycle:   charge ONCE  ->  reuse the charge on every retry  ->  SETTLE on success  ->  REFUND only when NON-COMPLETION IS ESTABLISHED.
--   consume_*_op     : charges the operation the first time; a second call with the same op_key (a retry, a stalled-job re-run, a concurrent worker)
--                      returns TRUE without charging again. Cap checks and the counter update happen in the same transaction as the ledger row.
--   settle_scope     : the work finished: the charge becomes final.
--   settle_scope_keep: the work finished by a run that needed only SOME of the charges made under the scope (an earlier attempt charged a feature the
--                      finishing run did not use): the ones it used are settled, the others are given back (that feature was not delivered).
--   refund_op / refund_scope : give the charge back, exactly once, for work that is KNOWN not to have completed. A settled charge is only given back when
--                      the caller says so explicitly (undoing a confirmed entry). Refunding something never charged, or twice, does nothing.
-- There is NO automatic refund by age. A charge that stays open is unresolved, not failed: it stays charged, an administrator is alerted, settlement is
-- retried (idempotent), and it is refunded only once non-completion is established (or by a person, after reconciliation). `review_at` marks the ones
-- an administrator has been asked to look at.
-- "scope" groups the operations of one unit of work (an inbound message, a photo batch, a video, a weekly report) so one call settles or refunds them all.
--
-- Safe to run twice. Deploy: apply BEFORE the code that uses it (the code also works without it, with the older interim refunds).
-- Rollback: DROP the functions and table below (docs/MIGRATIONS_024_026.md has the exact statements). Charges made through the ledger stay counted in businesses (the counters are the source of truth);
--           only the ability to refund them automatically is lost.   See docs/MIGRATIONS_024_026.md.
-- ============================================================================

CREATE TABLE IF NOT EXISTS usage_ops (
  op_key      TEXT PRIMARY KEY,
  scope       TEXT NOT NULL,
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('quota', 'video_credit', 'flyer')),
  metric      TEXT,                                   -- the quota column, or the flyer period
  amount      INT  NOT NULL DEFAULT 1 CHECK (amount > 0),
  state       TEXT NOT NULL CHECK (state IN ('charged', 'settled', 'refunded')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  review_at   TIMESTAMPTZ,                           -- set when an administrator was asked to reconcile this unresolved charge
  review_note TEXT
);
CREATE INDEX IF NOT EXISTS usage_ops_scope_idx ON usage_ops (scope);
CREATE INDEX IF NOT EXISTS usage_ops_open_idx  ON usage_ops (created_at) WHERE state = 'charged';
ALTER TABLE usage_ops ENABLE ROW LEVEL SECURITY;      -- no policies: only the service role reads or writes it (like every other table)

-- Shared by the three consume_* functions: take the ledger row, or find that it already exists.
--   returns 'new'    : this call created the row (the caller must now charge, and delete the row if the charge is refused)
--           'reuse'  : the operation is already charged or settled: do not charge again
--           'again'  : it had been refunded; the row is re-armed and the caller must charge again
CREATE OR REPLACE FUNCTION usage_op_begin(p_op TEXT, p_scope TEXT, p_business UUID, p_kind TEXT, p_metric TEXT, p_amount INT)
RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE n INT; s TEXT;
BEGIN
  INSERT INTO usage_ops (op_key, scope, business_id, kind, metric, amount, state)
  VALUES (p_op, p_scope, p_business, p_kind, p_metric, p_amount, 'charged')
  ON CONFLICT (op_key) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 1 THEN RETURN 'new'; END IF;
  SELECT state INTO s FROM usage_ops WHERE op_key = p_op FOR UPDATE;   -- waits for a concurrent first call to finish
  IF s IN ('charged', 'settled') THEN RETURN 'reuse'; END IF;
  UPDATE usage_ops SET state = 'charged', scope = p_scope, updated_at = NOW() WHERE op_key = p_op;
  RETURN 'again';
END $$;

CREATE OR REPLACE FUNCTION consume_quota_op(p_op TEXT, p_scope TEXT, p_business UUID, p_metric TEXT, p_cap INT, p_amount INT DEFAULT 1)
RETURNS BOOLEAN LANGUAGE plpgsql AS $$
DECLARE r TEXT; ok BOOLEAN;
BEGIN
  r := usage_op_begin(p_op, p_scope, p_business, 'quota', p_metric, p_amount);
  IF r = 'reuse' THEN RETURN TRUE; END IF;
  ok := consume_quota(p_business, p_metric, p_cap, p_amount);
  IF NOT ok THEN
    IF r = 'new' THEN DELETE FROM usage_ops WHERE op_key = p_op; ELSE UPDATE usage_ops SET state = 'refunded', updated_at = NOW() WHERE op_key = p_op; END IF;
  END IF;
  RETURN ok;
END $$;

CREATE OR REPLACE FUNCTION consume_video_credit_op(p_op TEXT, p_scope TEXT, p_business UUID)
RETURNS BOOLEAN LANGUAGE plpgsql AS $$
DECLARE r TEXT; ok BOOLEAN;
BEGIN
  r := usage_op_begin(p_op, p_scope, p_business, 'video_credit', NULL, 1);
  IF r = 'reuse' THEN RETURN TRUE; END IF;
  ok := consume_video_credit(p_business);
  IF NOT ok THEN
    IF r = 'new' THEN DELETE FROM usage_ops WHERE op_key = p_op; ELSE UPDATE usage_ops SET state = 'refunded', updated_at = NOW() WHERE op_key = p_op; END IF;
  END IF;
  RETURN ok;
END $$;

CREATE OR REPLACE FUNCTION consume_flyer_op(p_op TEXT, p_scope TEXT, p_business UUID, p_cap INT, p_period TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql AS $$
DECLARE r TEXT; ok BOOLEAN;
BEGIN
  r := usage_op_begin(p_op, p_scope, p_business, 'flyer', p_period, 1);
  IF r = 'reuse' THEN RETURN TRUE; END IF;
  ok := consume_flyer(p_business, p_cap, p_period);
  IF NOT ok THEN
    IF r = 'new' THEN DELETE FROM usage_ops WHERE op_key = p_op; ELSE UPDATE usage_ops SET state = 'refunded', updated_at = NOW() WHERE op_key = p_op; END IF;
  END IF;
  RETURN ok;
END $$;

-- Gives one operation's charge back. TRUE = it was given back by THIS call.
CREATE OR REPLACE FUNCTION refund_op(p_op TEXT, p_from_settled BOOLEAN DEFAULT FALSE)
RETURNS BOOLEAN LANGUAGE plpgsql AS $$
DECLARE r usage_ops%ROWTYPE;
BEGIN
  SELECT * INTO r FROM usage_ops WHERE op_key = p_op FOR UPDATE;
  IF NOT FOUND OR r.state = 'refunded' THEN RETURN FALSE; END IF;
  IF r.state = 'settled' AND NOT p_from_settled THEN RETURN FALSE; END IF;
  IF r.kind = 'quota' THEN PERFORM refund_quota(r.business_id, r.metric, r.amount);
  ELSIF r.kind = 'video_credit' THEN PERFORM refund_video_credit(r.business_id);
  ELSE PERFORM refund_flyer(r.business_id, r.metric);
  END IF;
  UPDATE usage_ops SET state = 'refunded', updated_at = NOW() WHERE op_key = p_op;
  RETURN TRUE;
END $$;

-- Permanent failure of a unit of work: give back everything it still has charged (settled operations are left alone). Returns how many were given back.
CREATE OR REPLACE FUNCTION refund_scope(p_scope TEXT)
RETURNS INT LANGUAGE plpgsql AS $$
DECLARE k TEXT; n INT := 0;
BEGIN
  FOR k IN SELECT op_key FROM usage_ops WHERE scope = p_scope AND state = 'charged' ORDER BY op_key LOOP
    IF refund_op(k, FALSE) THEN n := n + 1; END IF;
  END LOOP;
  RETURN n;
END $$;

-- Success of a unit of work: its open charges become final. Returns how many were settled.
CREATE OR REPLACE FUNCTION settle_scope(p_scope TEXT)
RETURNS INT LANGUAGE plpgsql AS $$
DECLARE n INT;
BEGIN
  UPDATE usage_ops SET state = 'settled', updated_at = NOW() WHERE scope = p_scope AND state = 'charged';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- The work finished, and the run that finished it used only the charges in p_keep. Settles those; gives back the other open charges of the scope
-- (an earlier attempt charged something the finishing run did not need, so it was not delivered). p_keep NULL = settle everything open (same as settle_scope).
CREATE OR REPLACE FUNCTION settle_scope_keep(p_scope TEXT, p_keep TEXT[])
RETURNS INT LANGUAGE plpgsql AS $$
DECLARE k TEXT; n INT := 0;
BEGIN
  FOR k IN SELECT op_key FROM usage_ops WHERE scope = p_scope AND state = 'charged' ORDER BY op_key LOOP
    IF p_keep IS NULL OR k = ANY(p_keep) THEN
      UPDATE usage_ops SET state = 'settled', updated_at = NOW() WHERE op_key = k AND state = 'charged';
      IF FOUND THEN n := n + 1; END IF;
    ELSE
      PERFORM refund_op(k, FALSE);
    END IF;
  END LOOP;
  RETURN n;
END $$;

-- Every new function starts closed to the public API roles (migration 021's rule); only the service role may call them.
REVOKE EXECUTE ON FUNCTION usage_op_begin(TEXT, TEXT, UUID, TEXT, TEXT, INT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION consume_quota_op(TEXT, TEXT, UUID, TEXT, INT, INT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION consume_video_credit_op(TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION consume_flyer_op(TEXT, TEXT, UUID, INT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION refund_op(TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION refund_scope(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION settle_scope(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION settle_scope_keep(TEXT, TEXT[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE usage_ops FROM PUBLIC, anon, authenticated;
-- The bot uses the service role: make its access explicit (a plain Supabase project already has it through default privileges; this changes nothing there).
GRANT EXECUTE ON FUNCTION usage_op_begin(TEXT, TEXT, UUID, TEXT, TEXT, INT), consume_quota_op(TEXT, TEXT, UUID, TEXT, INT, INT), consume_video_credit_op(TEXT, TEXT, UUID),
  consume_flyer_op(TEXT, TEXT, UUID, INT, TEXT), refund_op(TEXT, BOOLEAN), refund_scope(TEXT), settle_scope(TEXT), settle_scope_keep(TEXT, TEXT[]) TO service_role;
GRANT ALL ON TABLE usage_ops TO service_role;
