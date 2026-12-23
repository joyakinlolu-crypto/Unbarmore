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
const B1 = uid(1), U1 = uid(11), U2 = uid(12), B2 = uid(2), S1 = uid(13);

let pg: ScratchPg, api: FakeApi;
let auth: typeof import('@/lib/auth');
let jwt: typeof import('@/lib/jwt');
let down = false;

beforeAll(async () => {
  pg = await startScratchPg();
  await pg.sql(`INSERT INTO businesses (id, name, owner_phone) VALUES ('${B1}','Ada Fabrics','2348000000001'), ('${B2}','Bola Bags','2348000000002');
    INSERT INTO business_users (id, business_id, phone_number, full_name, role) VALUES ('${U1}','${B1}','2348000000001','Ada','owner'), ('${U2}','${B2}','2348000000002','Bola','owner'), ('${S1}','${B1}','2348000000003','Ngozi','staff');
    UPDATE businesses SET subscription_tier = 'growth_15k' WHERE id = '${B1}';`);
  const eq = (p: URLSearchParams, k: string) => { const v = /^eq\.(.*)$/.exec(p.get(k) ?? '')?.[1]; if (!v || !/^[0-9a-f-]{36}$/i.test(v)) throw new Error(`bad filter ${k}`); return v; };
  api = await startFakeApi({
    port: PORT, down: () => down,
    rpc: async (name, args) => (name === 'consume_magic_token' ? JSON.parse(await pg.sql(`SELECT coalesce(json_agg(r), '[]') FROM consume_magic_token('${String(args.p_token_hash).replace(/[^a-f0-9]/g, '')}') r`)) : pgRpc(pg, name, args)),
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

const login = async (u = U1, b = B1, role: 'owner' | 'staff' = 'owner') => { await auth.startSession({ sub: u, business_id: b, role }); return jar.m.get(jwt.SESSION_COOKIE)!; };
const asCookie = (c: string | undefined) => { jar.m.clear(); if (c) jar.m.set(jwt.SESSION_COOKIE, c); };
const sidOf = async (c: string) => (await jwt.verifySession(c))!.sid!;


const redirectOf = async (f: () => Promise<unknown>) => { try { await f(); return null; } catch (e) { return String((e as Error).message); } };

run('staff logins: a staff member can never use an owner page (real session code + real PostgreSQL, migrations 001-048)', () => {
  it('a staff login works for the staff pages, and the role comes from the DATABASE', async () => {
    await login(S1, B1, 'staff');
    const s = await auth.getAnySession();
    expect(s).toMatchObject({ sub: S1, business_id: B1, role: 'staff' });
    expect((await auth.requireStaffSession()).sub).toBe(S1);
  });
  it('the OWNER session is refused to staff everywhere: getSession is null, owner pages send staff to their own page', async () => {
    await login(S1, B1, 'staff');
    expect(await auth.getSession()).toBeNull();
    expect(await redirectOf(() => auth.requireSession())).toBe('redirect:/staff');
  });
  it('a cookie that CLAIMS to be an owner for a staff member\'s id is still staff (the cookie is not trusted for the role)', async () => {
    await login(S1, B1, 'owner');
    expect(await auth.getSession()).toBeNull();
    expect((await auth.getAnySession())?.role).toBe('staff');
  });
  it('an owner is sent away from the staff pages, and keeps the owner session', async () => {
    await login(U1, B1, 'owner');
    expect((await auth.getSession())?.role).toBe('owner');
    expect(await redirectOf(() => auth.requireStaffSession())).toBe('redirect:/dashboard');
  });
  it('a staff member who is switched off, or whose shop is no longer on the plan with staff, is logged out at once', async () => {
    await login(S1, B1, 'staff'); const c = jar.m.get(jwt.SESSION_COOKIE);
    await pg.sql(`UPDATE business_users SET is_active = false WHERE id = '${S1}'`); asCookie(c);
    expect(await auth.getAnySession()).toBeNull();
    await pg.sql(`UPDATE business_users SET is_active = true WHERE id = '${S1}'; UPDATE businesses SET subscription_tier = 'starter_5k' WHERE id = '${B1}'`); asCookie(c);
    expect(await auth.getAnySession()).toBeNull();
    await pg.sql(`UPDATE businesses SET subscription_tier = 'growth_15k' WHERE id = '${B1}'`); asCookie(c);
    expect((await auth.getAnySession())?.role).toBe('staff');
  });
  it('a plan that has run out counts as the free plan on the website even if the hourly downgrade job is late (a safety net, nothing in the database changes)', async () => {
    const c = await login(U1, B1, 'owner');
    const tier = async () => { asCookie(c); return (await auth.getSession())?.business.subscription_tier; };
    await pg.sql(`UPDATE businesses SET subscription_tier = 'trial', trial_ends_at = NOW() - INTERVAL '2 days' WHERE id = '${B1}'`);
    expect(await tier()).toBe('free_limited');
    await pg.sql(`UPDATE businesses SET trial_ends_at = NOW() + INTERVAL '3 days' WHERE id = '${B1}'`); expect(await tier()).toBe('trial');
    await pg.sql(`UPDATE businesses SET subscription_tier = 'starter_5k', subscription_expires_at = NOW() - INTERVAL '2 days' WHERE id = '${B1}'`); expect(await tier()).toBe('starter_5k');          // inside the 3 grace days
    await pg.sql(`UPDATE businesses SET subscription_expires_at = NOW() - INTERVAL '4 days' WHERE id = '${B1}'`); expect(await tier()).toBe('free_limited');
    expect((await pg.sql(`SELECT subscription_tier FROM businesses WHERE id = '${B1}'`)).trim()).toBe('starter_5k');                                                                         // the database is untouched: the job still does the real downgrade
    await pg.sql(`UPDATE businesses SET subscription_tier = 'growth_15k', subscription_expires_at = NOW() + INTERVAL '20 days', trial_ends_at = NOW() + INTERVAL '3 days' WHERE id = '${B1}'`); expect(await tier()).toBe('growth_15k');
  });
  it('a staff member of a shop whose Growth plan has run out is logged out even if the downgrade job is late', async () => {
    await login(S1, B1, 'staff'); const c = jar.m.get(jwt.SESSION_COOKIE);
    await pg.sql(`UPDATE businesses SET subscription_tier = 'growth_15k', subscription_expires_at = NOW() - INTERVAL '5 days' WHERE id = '${B1}'`); asCookie(c);
    expect(await auth.getAnySession()).toBeNull();
    await pg.sql(`UPDATE businesses SET subscription_expires_at = NOW() + INTERVAL '20 days' WHERE id = '${B1}'`); asCookie(c);
    expect((await auth.getAnySession())?.role).toBe('staff');
  });
  it('the one-time link: a staff link signs in as STAFF, an owner link as OWNER, each once only', async () => {
    const issue = async (u: string, b: string) => { const raw = auth.newRawToken(); await pgRpc(pg, 'issue_magic_token', { p_token_hash: auth.hashToken(raw), p_business_id: b, p_user_id: u }); return raw; };
    const staffRaw = await issue(S1, B1), ownerRaw = await issue(U1, B1);
    expect(await auth.redeemToken(staffRaw)).toMatchObject({ sub: S1, role: 'staff' });
    expect(await auth.redeemToken(staffRaw)).toBeNull();
    expect(await auth.redeemToken(ownerRaw)).toMatchObject({ sub: U1, role: 'owner' });
  });
});
