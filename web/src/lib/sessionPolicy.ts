/**
 * The one place that decides whether a session cookie is still good, given what the database says. Pure: no I/O, so it is tested exhaustively.
 *  - a cookie WITH a session id is governed by its web_sessions row (revoked? past its 90-day cap?)
 *  - a cookie WITHOUT one (issued before this feature) is governed by `sessions_valid_after`: "log out everywhere" kills it too
 */
export interface SessionRow { revoked_at: string | null; expires_at: string }
export type Verdict = 'ok' | 'revoked' | 'expired' | 'unknown_session' | 'logged_out_everywhere';

export function evaluateSession(
  claims: { sid?: string; iat: number },
  row: SessionRow | null,
  validAfter: string | null,
  now = Date.now(),
): Verdict {
  if (claims.sid) {
    if (!row) return 'unknown_session';
    if (row.revoked_at) return 'revoked';
    if (Date.parse(row.expires_at) <= now) return 'expired';
    return 'ok';
  }
  if (validAfter && claims.iat * 1000 < Date.parse(validAfter)) return 'logged_out_everywhere';
  return 'ok';
}

/** Rewrites a user-agent into something a person recognises on a list of devices. Stores nothing identifying beyond this label. */
export function deviceLabel(ua: string | null | undefined): string {
  const u = ua ?? '';
  const os = /iphone/i.test(u) ? 'iPhone' : /ipad/i.test(u) ? 'iPad' : /android/i.test(u) ? 'Android phone' : /windows/i.test(u) ? 'Windows PC' : /macintosh|mac os x/i.test(u) ? 'Mac' : /linux/i.test(u) ? 'Linux' : 'Unknown device';
  const browser = /edg\//i.test(u) ? 'Edge' : /opr\/|opera/i.test(u) ? 'Opera' : /samsungbrowser/i.test(u) ? 'Samsung Internet' : /fxios|firefox/i.test(u) ? 'Firefox' : /crios|chrome/i.test(u) ? 'Chrome' : /safari/i.test(u) ? 'Safari' : '';
  return browser ? `${browser} on ${os}` : os;
}
