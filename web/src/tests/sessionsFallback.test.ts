/** What happens when the database does not have migration 027 yet (web deployed before the migration, or the migration rolled back). */
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const jar = vi.hoisted(() => ({ m: new Map<string, string>() }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (k: string) => (jar.m.has(k) ? { value: jar.m.get(k)! } : undefined), set: (k: string, v: string) => void jar.m.set(k, v), delete: (k: string) => void jar.m.delete(k) }),
  headers: async () => new Headers({ 'user-agent': 'x' }),
}));
vi.mock('next/navigation', () => ({ redirect: () => { throw new Error('redirect'); } }));
const S = vi.hoisted(() => ({ columnMissing: true, tableMissing: true, rpcError: true as boolean, selects: [] as string[] }));
vi.mock('@/lib/supabase', () => {
  const biz = { id: 'b1', name: 'Ada Fabrics' };
  const from = (table: string) => {
    let cols = '';
    const p: unknown = new Proxy({}, { get: (_, prop: string) => {
      if (prop === 'select') return (c: string) => { cols = c; if (table === 'business_users') S.selects.push(c); return p; };
      if (prop === 'maybeSingle') return async () => {
        if (table === 'web_sessions') return S.tableMissing ? { data: null, error: { code: 'PGRST205', message: 'no table' } } : { data: null, error: null };
        if (cols.includes('sessions_valid_after') && S.columnMissing) return { data: null, error: { code: '42703', message: 'column does not exist' } };
        return { data: { id: 'u1', role: 'owner', is_active: true, businesses: biz }, error: null };
      };
      return () => p;
    } });
    return p;
  };
  return { db: { from, rpc: async () => (S.rpcError ? { data: null, error: { code: 'PGRST202', message: 'function not found' } } : { data: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', error: null }) } };
});

import { getSession, startSession } from '@/lib/auth';
import { SESSION_COOKIE, signSession, verifySession } from '@/lib/jwt';

describe('database without migration 027', () => {
  it('login still works: an untracked 30-day cookie is issued', async () => {
    await startSession({ sub: 'u1', business_id: 'b1', role: 'owner' });
    const v = (await verifySession(jar.m.get(SESSION_COOKIE)))!;
    expect(v).toMatchObject({ sub: 'u1' }); expect(v.sid).toBeUndefined();
  });
  it('an existing (untracked) cookie keeps working: the missing column is tolerated, not an outage', async () => {
    jar.m.set(SESSION_COOKIE, await signSession({ sub: 'u1', business_id: 'b1', role: 'owner' }));
    expect((await getSession())?.business.name).toBe('Ada Fabrics');
    expect(S.selects.some((c) => c.includes('sessions_valid_after'))).toBe(true);
    expect(S.selects.some((c) => !c.includes('sessions_valid_after'))).toBe(true);   // the second, column-less query
  });
  it('a tracked cookie is REFUSED when the sessions table is gone (rollback): safe default is "log in again"', async () => {
    jar.m.set(SESSION_COOKIE, await signSession({ sub: 'u1', business_id: 'b1', role: 'owner', sid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }));
    expect(await getSession()).toBeNull();
  });
});
