-- ============================================================================
-- 027: website sessions you can see and end, one per device.
-- Until now a login was only a signed cookie: it could not be ended from the server, so "log out" only removed it from the phone that pressed the button.
-- This adds a row per login (web_sessions). The cookie carries the row's id; every request checks the row, so ending a row ends that device at once.
-- `business_users.sessions_valid_after` is for cookies issued BEFORE this migration (they have no row): "log out everywhere" sets it, and the app refuses
-- older cookies. Safe to run twice. Run AFTER 001-022 (does not depend on 024-026).
-- ROLLBACK (see docs/WEB_SESSIONS.md): DROP FUNCTION ...; DROP TABLE web_sessions; ALTER TABLE business_users DROP COLUMN sessions_valid_after;
--   then redeploy the previous web build. Anyone holding a session-id cookie must log in again (a cookie with a session id is refused when the table is gone).
-- ============================================================================

ALTER TABLE business_users ADD COLUMN IF NOT EXISTS sessions_valid_after TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS web_sessions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES business_users(id) ON DELETE CASCADE,
  business_id   UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL,            -- the absolute cap (login + 90 days): sliding renewal never goes past this
  revoked_at    TIMESTAMPTZ,
  revoked_reason TEXT,
  device_label  TEXT                              -- e.g. "Chrome on Android phone". No IP address, no raw user-agent.
);
CREATE INDEX IF NOT EXISTS web_sessions_user_idx ON web_sessions (user_id, revoked_at, expires_at);

-- Only the service role (the website's server) may touch it. RLS on with no policies = nobody else can read a row.
ALTER TABLE web_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE web_sessions FROM PUBLIC, anon, authenticated;

-- Start a session. Only for an active owner of that business. Keeps at most 20 live sessions per user (the oldest is ended) and deletes rows
-- that ended more than 30 days ago.
CREATE OR REPLACE FUNCTION create_web_session(p_user_id UUID, p_business_id UUID, p_device_label TEXT, p_absolute_days INT DEFAULT 90)
RETURNS UUID LANGUAGE plpgsql AS $$
DECLARE v_id UUID;
BEGIN
  PERFORM 1 FROM business_users WHERE id = p_user_id AND business_id = p_business_id AND is_active AND role = 'owner' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not an active owner of this business'; END IF;
  DELETE FROM web_sessions WHERE user_id = p_user_id AND (expires_at < now() - interval '30 days' OR revoked_at < now() - interval '30 days');
  UPDATE web_sessions SET revoked_at = now(), revoked_reason = 'too_many_devices'
   WHERE id IN (SELECT id FROM web_sessions WHERE user_id = p_user_id AND revoked_at IS NULL AND expires_at > now() ORDER BY last_seen_at DESC OFFSET 19);
  INSERT INTO web_sessions (user_id, business_id, expires_at, device_label)
  VALUES (p_user_id, p_business_id, now() + make_interval(days => LEAST(GREATEST(p_absolute_days, 1), 180)), LEFT(p_device_label, 80))
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- End one session. Scoped to the user, so one customer can never end another customer's session. True = something was ended now.
CREATE OR REPLACE FUNCTION revoke_web_session(p_user_id UUID, p_session_id UUID, p_reason TEXT DEFAULT 'user')
RETURNS BOOLEAN LANGUAGE plpgsql AS $$
DECLARE n INT;
BEGIN
  UPDATE web_sessions SET revoked_at = now(), revoked_reason = p_reason WHERE id = p_session_id AND user_id = p_user_id AND revoked_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END $$;

-- "Log out everywhere": ends every session of the user (except p_except when given: "log out my OTHER devices") and also invalidates every
-- cookie issued before this migration. Returns how many sessions were ended.
CREATE OR REPLACE FUNCTION revoke_all_web_sessions(p_user_id UUID, p_except UUID DEFAULT NULL, p_reason TEXT DEFAULT 'logout_all')
RETURNS INT LANGUAGE plpgsql AS $$
DECLARE n INT;
BEGIN
  UPDATE business_users SET sessions_valid_after = now() WHERE id = p_user_id;
  UPDATE web_sessions SET revoked_at = now(), revoked_reason = p_reason
   WHERE user_id = p_user_id AND revoked_at IS NULL AND (p_except IS NULL OR id <> p_except);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- Marks a session as used. The website calls it at most once an hour per device.
CREATE OR REPLACE FUNCTION touch_web_session(p_session_id UUID)
RETURNS VOID LANGUAGE sql AS $$
  UPDATE web_sessions SET last_seen_at = now() WHERE id = p_session_id AND revoked_at IS NULL AND last_seen_at < now() - interval '30 minutes';
$$;

REVOKE EXECUTE ON FUNCTION create_web_session(UUID, UUID, TEXT, INT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION revoke_web_session(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION revoke_all_web_sessions(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION touch_web_session(UUID) FROM PUBLIC, anon, authenticated;
