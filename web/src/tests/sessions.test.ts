import { SignJWT } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractToken } from '@/lib/loginLink';
import { isSameOrigin } from '@/lib/origin';
import { SESSION_ABSOLUTE_DAYS, REFRESH_AFTER_DAYS, sessionLifetimeSeconds, shouldRefresh, signSession, verifySession, type VerifiedSession } from '@/lib/jwt';
import { deviceLabel, evaluateSession } from '@/lib/sessionPolicy';
import { isLegacyCache, isPrivatePath, isPublicStatic } from '@/lib/swRules';

vi.mock('server-only', () => ({}));
const DAY = 86400;
const SID = '3f2b8a54-1c1e-4f4e-9d3a-0a1b2c3d4e5f';
const base = { sub: 'u1', business_id: 'b1', role: 'owner' as const };
afterEach(() => { delete process.env.JWT_SECRET_PREVIOUS; });

describe('session cookie with a session id', () => {
  it('carries sid and the original login time; refresh keeps both', async () => {
    const t0 = 1_800_000_000;
    const v = (await verifySession(await signSession({ ...base, sid: SID, at: t0 }, t0)))!;
    expect(v).toMatchObject({ sid: SID, at: t0, iat: t0 });
    const later = t0 + 8 * DAY;
    const v2 = (await verifySession(await signSession(v, later)))!; // what the proxy does
    expect(v2).toMatchObject({ sid: SID, at: t0, iat: later });
  });
  it('a cookie without a session id stays plain (legacy) and is never refreshed', async () => {
    const v = (await verifySession(await signSession(base)))!;
    expect(v.sid).toBeUndefined();
    expect(shouldRefresh(v, v.iat + 20 * DAY)).toBe(false);
  });
  it('lifetime: 30 days, but never past 90 days from the first login', () => {
    const at = 1_000_000;
    expect(sessionLifetimeSeconds(at, at)).toBe(30 * DAY);
    expect(sessionLifetimeSeconds(at, at + 80 * DAY)).toBe(10 * DAY);
    expect(sessionLifetimeSeconds(at, at + SESSION_ABSOLUTE_DAYS * DAY)).toBe(0);
    expect(sessionLifetimeSeconds(at, at + 200 * DAY)).toBe(0);
  });
  it('the signed expiry matches the cap (a cookie issued on day 85 dies on day 90)', async () => {
    const at = 1_800_000_000, now = at + 85 * DAY;
    const tok = await signSession({ ...base, sid: SID, at }, now);
    const exp = JSON.parse(Buffer.from(tok.split('.')[1]!, 'base64url').toString()).exp as number;
    expect(exp).toBe(at + 90 * DAY);
  });
  it('shouldRefresh: only tracked, only when older than a week, never after the cap', () => {
    const at = 1_000_000;
    const c = (iat: number): VerifiedSession => ({ ...base, sid: SID, at, iat });
    expect(shouldRefresh(c(at), at + REFRESH_AFTER_DAYS * DAY)).toBe(false);          // exactly 7 days: not yet
    expect(shouldRefresh(c(at), at + REFRESH_AFTER_DAYS * DAY + 1)).toBe(true);
    expect(shouldRefresh(c(at + 80 * DAY), at + 91 * DAY)).toBe(false);               // past the cap
  });
  it('rejects a malformed sid instead of trusting it', async () => {
    const k = new TextEncoder().encode(process.env.JWT_SECRET!);
    const bad = await new SignJWT({ business_id: 'b1', role: 'owner', sid: "x'; drop" }).setProtectedHeader({ alg: 'HS256' }).setSubject('u1').setIssuedAt().setIssuer('unbarmore').setExpirationTime('1d').sign(k);
    expect((await verifySession(bad))!.sid).toBeUndefined();
  });
});

describe('secret rotation', () => {
  it('a cookie signed with the old secret still works while JWT_SECRET_PREVIOUS is set, and stops when it is removed', async () => {
    const cur = process.env.JWT_SECRET!;
    process.env.JWT_SECRET = 'o'.repeat(40);
    const old = await signSession(base);
    process.env.JWT_SECRET = cur;
    expect(await verifySession(old)).toBeNull();
    process.env.JWT_SECRET_PREVIOUS = 'o'.repeat(40);
    expect(await verifySession(old)).toMatchObject(base);
    delete process.env.JWT_SECRET_PREVIOUS;
    expect(await verifySession(old)).toBeNull();
  });
  it('a too-short previous secret is ignored, new cookies always use the current secret', async () => {
    process.env.JWT_SECRET_PREVIOUS = 'short';
    const t = await signSession(base);
    expect(await verifySession(t)).toMatchObject(base);
  });
});

describe('evaluateSession', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const live = { revoked_at: null, expires_at: '2027-01-01T00:00:00Z' };
  const c = (o: { sid?: string; iat?: number } = {}) => ({ iat: Math.floor(now / 1000) - 3600, ...o });
  it('tracked cookie: ok / revoked / expired / unknown row', () => {
    expect(evaluateSession(c({ sid: SID }), live, null, now)).toBe('ok');
    expect(evaluateSession(c({ sid: SID }), { ...live, revoked_at: '2026-11-30T00:00:00Z' }, null, now)).toBe('revoked');
    expect(evaluateSession(c({ sid: SID }), { ...live, expires_at: '2026-12-01T11:59:59Z' }, null, now)).toBe('expired');
    expect(evaluateSession(c({ sid: SID }), null, null, now)).toBe('unknown_session');
  });
  it('legacy cookie: killed by "log out everywhere" only if issued before it', () => {
    expect(evaluateSession(c(), null, null, now)).toBe('ok');
    expect(evaluateSession(c(), null, '2026-12-01T11:30:00Z', now)).toBe('logged_out_everywhere');
    expect(evaluateSession(c({ iat: Math.floor(now / 1000) - 60 }), null, '2026-12-01T11:30:00Z', now)).toBe('ok');
  });
  it('a tracked cookie ignores the legacy marker (so "log out my other devices" can keep this one)', () => {
    expect(evaluateSession(c({ sid: SID }), live, '2026-12-01T11:59:00Z', now)).toBe('ok');
  });
});

describe('deviceLabel', () => {
  it.each([
    ['Mozilla/5.0 (Linux; Android 14; SM-A546B) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36', 'Chrome on Android phone'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1', 'Safari on iPhone'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36 Edg/126', 'Edge on Windows PC'],
    [undefined, 'Unknown device'],
  ])('%s', (ua, want) => expect(deviceLabel(ua)).toBe(want));
});

describe('same-origin check', () => {
  const host = 'unbarmore.vercel.app';
  it('accepts our own origin, refuses another site', () => {
    expect(isSameOrigin({ origin: 'https://unbarmore.vercel.app', host })).toBe(true);
    expect(isSameOrigin({ origin: 'https://evil.example', host })).toBe(false);
    expect(isSameOrigin({ origin: 'https://unbarmore.vercel.app.evil.example', host })).toBe(false);
    expect(isSameOrigin({ origin: 'not a url', host })).toBe(false);
  });
  it('Origin "null" (no-referrer forms) falls back to Sec-Fetch-Site', () => {
    expect(isSameOrigin({ origin: 'null', secFetchSite: 'same-origin', host })).toBe(true);
    expect(isSameOrigin({ origin: 'null', secFetchSite: 'cross-site', host })).toBe(false);
    expect(isSameOrigin({ origin: 'null', host })).toBe(false);
  });
  it('no Origin: Sec-Fetch-Site decides; neither header present is allowed (SameSite=Lax still applies)', () => {
    expect(isSameOrigin({ secFetchSite: 'cross-site', host })).toBe(false);
    expect(isSameOrigin({ secFetchSite: 'same-site', host })).toBe(false);
    expect(isSameOrigin({ secFetchSite: 'none', host })).toBe(true);
    expect(isSameOrigin({ host })).toBe(true);
  });
  it('honours x-forwarded-host behind the platform proxy', () => {
    expect(isSameOrigin({ origin: 'https://unbarmore.vercel.app', host: 'internal:3000', forwardedHost: 'unbarmore.vercel.app' })).toBe(true);
  });
});

describe('extractToken (paste your login link)', () => {
  const t = 'a1'.repeat(32);
  it('accepts the full link, a link with words around it, the bare code, upper case, and whitespace', () => {
    expect(extractToken(`https://unbarmore.vercel.app/auth/verify?token=${t}`)).toBe(t);
    expect(extractToken(`🔐 Your Unbarmore login link (valid 15 min, one use):\nhttps://unbarmore.vercel.app/auth/verify?token=${t}\n`)).toBe(t);
    expect(extractToken(`  ${t}  `)).toBe(t);
    expect(extractToken(t.toUpperCase())).toBe(t);
  });
  it('refuses anything else', () => {
    for (const bad of ['', null, undefined, 'hello', 'a'.repeat(63), 'a'.repeat(65), `token=${'a'.repeat(65)}`, `https://x.y/auth/verify?token=${t}00`, `<script>${t}</script>`]) expect(extractToken(bad as string)).toBeNull();
  });
});

describe('service worker privacy rule', () => {
  it('never lets an API answer, a login link or a page be cached', () => {
    for (const p of ['/api/chat', '/api/export', '/api/receipt/abc', '/api/sessions', '/auth/verify']) expect(isPrivatePath(p)).toBe(true);
    for (const p of ['/dashboard', '/ledger', '/settings', '/advisor', '/charts', '/login']) { expect(isPrivatePath(p)).toBe(false); expect(isPublicStatic(p)).toBe(false); }
  });
  it('only static files that are identical for every customer are cacheable', () => {
    for (const p of ['/_next/static/chunks/a.js', '/icons/icon-192.png', '/logo.png', '/fonts/x.woff2']) expect(isPublicStatic(p)).toBe(true);
    for (const p of ['/_next/image', '/api/receipt/x.png', '/dashboard.png', '/receipts/1.pdf']) expect(isPublicStatic(p)).toBe(false);
  });
  it('knows the cache names older versions created, so they get deleted', () => {
    expect(isLegacyCache('pages')).toBe(true); expect(isLegacyCache('noop-net')).toBe(true); expect(isLegacyCache('static')).toBe(false);
  });
});
