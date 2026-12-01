// Edge/proxy-safe: only `jose`, no Node crypto, no DB.
import { jwtVerify, SignJWT } from 'jose';

export const SESSION_COOKIE = 'unbarmore_session';
export const SESSION_DAYS = 30;           // sliding: each refresh gives another 30 days
export const SESSION_ABSOLUTE_DAYS = 90;  // hard stop since the original login, however often the app is used
export const REFRESH_AFTER_DAYS = 7;      // re-issue the cookie when it is older than this, so a regular user never hits day 30

/** `sid` ties the cookie to a row in web_sessions (per-device logout). `at` = when this login first happened (epoch seconds). Older cookies have neither. */
export interface SessionClaims { sub: string; business_id: string; role: 'owner' | 'staff'; sid?: string; at?: number }
export interface VerifiedSession extends SessionClaims { iat: number }

const enc = (s: string | undefined) => {
  if (!s || s.length < 32) return null;
  return new TextEncoder().encode(s);
};
const key = () => {
  const k = enc(process.env.JWT_SECRET);
  if (!k) throw new Error('JWT_SECRET must be set (32+ chars)');
  return k;
};
/** Keys accepted for VERIFYING: the current secret, plus JWT_SECRET_PREVIOUS while a rotation is in progress. New tokens are always signed with the current one. */
const verifyKeys = () => { const keys = [key()]; const prev = enc(process.env.JWT_SECRET_PREVIOUS); if (prev) keys.push(prev); return keys; };
async function verifyAny(token: string, issuer: string) {
  let last: unknown;
  for (const k of verifyKeys()) {
    try { return await jwtVerify(token, k, { algorithms: ['HS256'], issuer }); } catch (e) { last = e; }
  }
  throw last;
}

export const sessionCookieOptions = (maxAgeSeconds: number) =>
  ({ httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, path: '/', maxAge: maxAgeSeconds });

/** Seconds this cookie may live: a fresh 30 days, but never past the 90-day cap counted from the original login. */
export function sessionLifetimeSeconds(at: number, nowSec: number): number {
  return Math.max(0, Math.min(SESSION_DAYS * 86400, at + SESSION_ABSOLUTE_DAYS * 86400 - nowSec));
}

export async function signSession(c: SessionClaims, nowSec = Math.floor(Date.now() / 1000)): Promise<string> {
  const jwt = new SignJWT({ business_id: c.business_id, role: c.role, ...(c.sid ? { sid: c.sid, at: c.at ?? nowSec } : {}) })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(c.sub)
    .setIssuedAt(nowSec)
    .setIssuer('unbarmore');
  // Legacy callers (no sid) keep the plain 30 days.
  return jwt.setExpirationTime(c.sid ? nowSec + sessionLifetimeSeconds(c.at ?? nowSec, nowSec) : `${SESSION_DAYS}d`).sign(key());
}

export async function verifySession(token: string | undefined): Promise<VerifiedSession | null> {
  if (!token) return null;
  try {
    const { payload } = await verifyAny(token, 'unbarmore');
    if (typeof payload.sub !== 'string' || typeof payload.business_id !== 'string') return null;
    const sid = typeof payload.sid === 'string' && /^[0-9a-f-]{36}$/i.test(payload.sid) ? payload.sid : undefined;
    const iat = typeof payload.iat === 'number' ? payload.iat : 0;
    return { sub: payload.sub, business_id: payload.business_id, role: payload.role === 'staff' ? 'staff' : 'owner', ...(sid ? { sid, at: typeof payload.at === 'number' ? payload.at : iat } : {}), iat };
  } catch {
    return null;
  }
}

/** Should the proxy hand out a fresh cookie? Only for tracked sessions, only when the current one is old enough, and never past the 90-day cap. */
export function shouldRefresh(c: VerifiedSession, nowSec: number): boolean {
  if (!c.sid || c.at === undefined) return false;
  if (nowSec >= c.at + SESSION_ABSOLUTE_DAYS * 86400) return false;
  return nowSec - c.iat > REFRESH_AFTER_DAYS * 86400;
}

// ───────────── Admin console ─────────────
// Separate cookies and separate JWT issuers: a shop-owner session can never be accepted as an admin session, nor the reverse.
export const ADMIN_COOKIE = 'unbarmore_admin';
export const VIEWAS_COOKIE = 'unbarmore_viewas';
export const ADMIN_HOURS = 8;
export const VIEWAS_HOURS = 2;

export async function signAdmin(): Promise<string> {
  return new SignJWT({ role: 'admin' }).setProtectedHeader({ alg: 'HS256' }).setSubject('admin').setIssuedAt().setIssuer('unbarmore-admin').setExpirationTime(`${ADMIN_HOURS}h`).sign(key());
}
export async function verifyAdmin(token: string | undefined): Promise<boolean> {
  if (!token) return false;
  try { const { payload } = await verifyAny(token, 'unbarmore-admin'); return payload.sub === 'admin' && payload.role === 'admin'; }
  catch { return false; }
}

/** "Look at this shop as its owner would": which shop, for how long. Only honoured together with a valid admin cookie. */
export async function signViewAs(businessId: string): Promise<string> {
  return new SignJWT({ business_id: businessId }).setProtectedHeader({ alg: 'HS256' }).setSubject('admin').setIssuedAt().setIssuer('unbarmore-viewas').setExpirationTime(`${VIEWAS_HOURS}h`).sign(key());
}
export async function verifyViewAs(token: string | undefined): Promise<string | null> {
  if (!token) return null;
  try { const { payload } = await verifyAny(token, 'unbarmore-viewas'); return typeof payload.business_id === 'string' ? payload.business_id : null; }
  catch { return null; }
}
