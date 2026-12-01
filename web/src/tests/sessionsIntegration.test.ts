/**
 * The website's real session code (startSession / getSession / endCurrentSession, the real supabase-js client, the real jose cookies)
 * talking over HTTP to a fake Supabase whose reads and function calls are served by a REAL PostgreSQL with migrations 001-027 applied.
 * Not covered: Next's own request plumbing (cookies() is stubbed with a plain jar), and Supabase's hosted PostgREST.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pgAvailable, pgRpc, startScratchPg, type ScratchPg } from '../../../src/tests/helpers/pgScratch';
import { startFakeApi, type FakeApi } from '../../../src/tests/helpers/fakeApi';

vi.mock('server-only', () => ({}));
const jar = vi.hoisted(() => ({ m: new Map<string, string>(), ua: 'Mozilla/5.0 (Linux; Android 14; SM-A546B) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36' }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (k: string) => (jar.m.has(k) ? { value: jar.m.get(k)! } : undefined), set: (k: string, v: string) => void jar.m.set(k, v), delete: (k: string) => void jar.m.delete(k) }),
  headers: async () => new Headers({ 'user-agent': jar.ua }),
}));
vi.mock('next/navigation', () => ({ redirect: (u: string) => { throw new Error(`redirect:${u}`); } }));

const run = pgAvailable() ? describe : describe.skip;
const PORT = 47000 + Math.floor(Math.random() * 1000);
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const B1 = uid(1), U1 = uid(11), U2 = uid(12), B2 = uid(2);

let pg: ScratchPg, api: FakeApi;
let auth: typeof import('@/lib/auth');
let jwt: typeof import('@/lib/jwt');
let down = false;

beforeAll(async () => {
  pg = await startScratchPg();
  await pg.sql(`INSERT INTO businesses (id, name, owner_phone) VALUES ('${B1}','Ada Fabrics','2348000000001'), ('${B2}','Bola Bags','2348000000002');
    INSERT INTO business_users (id, business_id, phone_number, full_name) VALUES ('${U1}','${B1}','2348000000001','Ada'), ('${U2}','${B2}','2348000000002','Bola');`);
  const eq = (p: URLSearchParams, k: string) => { const v = /^eq\.(.*)$/.exec(p.get(k) ?? '')?.[1]; if (!v || !/^[0-9a-f-]{36}$/i.test(v)) throw new Error(`bad filter ${k}`); return v; };
  api = await startFakeApi({
    port: PORT, down: () => down,
    rpc: (name, args) => pgRpc(pg, name, args),
    readTable: async (table, p) => {
      if (table === 'business_users') {
        const out = await pg.sql(`SELECT coalesce(json_agg(json_build_object('id',u.id,'role',u.role,'is_active',u.is_active,'sessions_valid_after',u.sessions_valid_after,'businesses',to_jsonb(b))),'[]') FROM business_users u JOIN businesses b ON b.id=u.business_id WHERE u.id='${eq(p, 'id')}' AND u.business_id='${eq(p, 'business_id')}'`);
        return JSON.parse(out);
      }
      if (table === 'web_sessions') {
        return JSON.parse(await pg.sql(`SELECT coalesce(json_agg(s),'[]') FROM web_sessions s WHERE s.id='${eq(p, 'id')}' AND s.user_id='${eq(p, 'user_id')}'`));
      }
      return undefined;
    },
  });
  process.env.SUPABASE_URL = api.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
  auth = await import('@/lib/auth');
  jwt = await import('@/lib/jwt');
}, 120_000);
afterAll(async () => { await api?.close(); await pg?.stop(); });
beforeEach(() => { jar.m.clear(); down = false; });

const login = async (u = U1, b = B1) => { await auth.startSession({ sub: u, business_id: b, role: 'owner' }); return jar.m.get(jwt.SESSION_COOKIE)!; };
const asCookie = (c: string | undefined) => { jar.m.clear(); if (c) jar.m.set(jwt.SESSION_COOKIE, c); };
const sidOf = async (c: string) => (await jwt.verifySession(c))!.sid!;

run('web sessions end to end (real session code + real PostgreSQL)', () => {
  it('login creates a tracked device; the cookie works; the dashboard gets the right business', async () => {
    const c = await login();
    const v = (await jwt.verifySession(c))!;
    expect(v.sid).toBeTruthy();
    expect(await pg.sql(`SELECT device_label FROM web_sessions WHERE id='${v.sid}'`)).toBe('Chrome on Android phone');
    const s = await auth.getSession();
    expect(s?.business.name).toBe('Ada Fabrics');
    expect(s?.sid).toBe(v.sid);
  });

  it('ending one device ends that cookie immediately and leaves the other device logged in', async () => {
    const phone = await login(), laptop = await login();
    expect(await pg.sql(`SELECT revoke_web_session('${U1}','${await sidOf(phone)}','user')`)).toBe('t');
    asCookie(phone); expect(await auth.getSession()).toBeNull();
    asCookie(laptop); expect((await auth.getSession())?.business.name).toBe('Ada Fabrics');
  });

  it('logging out on this device ends the row, so a COPY of the cookie stops working too', async () => {
    const c = await login();
    await auth.endCurrentSession();
    expect(jar.m.has(jwt.SESSION_COOKIE)).toBe(false);
    asCookie(c);   // someone who copied the cookie earlier
    expect(await auth.getSession()).toBeNull();
  });

  it('log out everywhere: kills tracked cookies AND cookies issued before this feature; a new login afterwards works', async () => {
    const tracked = await login();
    const legacy = await jwt.signSession({ sub: U1, business_id: B1, role: 'owner' }, Math.floor(Date.now() / 1000) - 5); // an old-style cookie (no session id)
    asCookie(legacy); expect(await auth.getSession()).not.toBeNull();
    await pg.sql(`SELECT revoke_all_web_sessions('${U1}')`);
    asCookie(tracked); expect(await auth.getSession()).toBeNull();
    asCookie(legacy); expect(await auth.getSession()).toBeNull();
    await new Promise((r) => setTimeout(r, 1100));   // cookies are timestamped in whole seconds
    const fresh = await login();
    asCookie(fresh); expect(await auth.getSession()).not.toBeNull();
  });

  it('"log out my other devices" keeps the kept one working', async () => {
    const keep = await login(), other = await login();
    await pg.sql(`SELECT revoke_all_web_sessions('${U1}','${await sidOf(keep)}','logout_others')`);
    asCookie(keep); expect(await auth.getSession()).not.toBeNull();
    asCookie(other); expect(await auth.getSession()).toBeNull();
  });

  it("a session id that belongs to a different user is refused (cookie forged with another user's session id can't exist, and a mismatch is not honoured)", async () => {
    const theirs = await sidOf(await login(U2, B2));
    const forged = await jwt.signSession({ sub: U1, business_id: B1, role: 'owner', sid: theirs });  // would need the signing secret; checked anyway
    asCookie(forged); expect(await auth.getSession()).toBeNull();
  });

  it('a session past its 90-day cap, or an unknown session id, is refused', async () => {
    const c = await login();
    await pg.sql(`UPDATE web_sessions SET expires_at = now() - interval '1 minute' WHERE id='${await sidOf(c)}'`);
    asCookie(c); expect(await auth.getSession()).toBeNull();
    asCookie(await jwt.signSession({ sub: U1, business_id: B1, role: 'owner', sid: '11111111-1111-4111-8111-111111111111' })); expect(await auth.getSession()).toBeNull();
  });

  it('a deactivated owner loses access at once, even with a valid session row', async () => {
    const c = await login(); asCookie(c); expect(await auth.getSession()).not.toBeNull();
    await pg.sql(`UPDATE business_users SET is_active=false WHERE id='${U1}'`);
    expect(await auth.getSession()).toBeNull();
    await pg.sql(`UPDATE business_users SET is_active=true WHERE id='${U1}'`);
  });

  it('a database outage is an error to retry, NOT a logout', async () => {
    const c = await login(); asCookie(c); down = true;
    await expect(auth.getSession()).rejects.toThrow(/lookup failed/);
  }, 60_000);   // supabase-js itself retries a 503 with growing pauses before giving up

  it('a login still works (untracked, 30 days) when the session function is unavailable, and can still be ended by "log out everywhere"', async () => {
    down = true;      // rpc is answered 503 by the fake, like an outage at the moment of login
    const c = await login();
    expect((await jwt.verifySession(c))!.sid).toBeUndefined();
    down = false; asCookie(c); expect(await auth.getSession()).not.toBeNull();
    await new Promise((r) => setTimeout(r, 1100));
    await pg.sql(`SELECT revoke_all_web_sessions('${U1}')`);
    expect(await auth.getSession()).toBeNull();
  });
});
