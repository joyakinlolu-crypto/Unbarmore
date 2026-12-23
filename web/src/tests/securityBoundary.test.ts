import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const st = vi.hoisted(() => ({ admin: false, dbTouched: 0 }));
vi.mock('@/lib/admin', () => ({ requireAdmin: async () => { if (!st.admin) throw new Error('REDIRECT:/admin/login'); } }));
vi.mock('@/lib/supabase', () => ({ db: new Proxy({}, { get: () => { st.dbTouched++; throw new Error('the database must not be reached without admin'); } }) }));
vi.mock('../lib/admin', () => ({ requireAdmin: async () => { if (!st.admin) throw new Error('REDIRECT:/admin/login'); } }));

import { SECURITY_HEADERS } from '@/lib/securityHeaders';

describe('every admin number sits behind its own admin check', () => {
  beforeEach(() => { st.admin = false; st.dbTouched = 0; });
  it('without an admin session each loader stops before it reads anything from the database', async () => {
    const d = await import('@/lib/adminData');
    for (const [name, call] of [['loadShops', () => d.loadShops()], ['loadOverview', () => d.loadOverview()], ['loadShopDetail', () => d.loadShopDetail('00000000-0000-4000-8000-000000000001')], ['loadRevenue', () => d.loadRevenue()], ['loadReferrals', () => d.loadReferrals()]] as const) {
      await expect(call(), name).rejects.toThrow('REDIRECT:/admin/login');
    }
    expect(st.dbTouched).toBe(0);
  });
});

describe('the headers every page is sent with', () => {
  const h = Object.fromEntries(SECURITY_HEADERS.map((x) => [x.key, x.value]));
  it('never framed, nosniff, a referrer policy, HTTPS only, and the browser features the app never uses are off', () => {
    expect(h['X-Frame-Options']).toBe('DENY'); expect(h['X-Content-Type-Options']).toBe('nosniff'); expect(h['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(h['Strict-Transport-Security']).toMatch(/max-age=\d{8,}/); expect(h['Permissions-Policy']).toContain('camera=()'); expect(h['Permissions-Policy']).toContain('microphone=()'); expect(h['Permissions-Policy']).toContain('geolocation=()');
    expect(h['Cross-Origin-Opener-Policy']).toBe('same-origin');
  });
  it('the content policy blocks framing, injected <base>, outside form posts and plugins, and does NOT restrict scripts or styles (that would break the app without a nonce setup)', () => {
    const csp = h['Content-Security-Policy']!;
    for (const d of ["frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'", "object-src 'none'"]) expect(csp).toContain(d);
    expect(csp).not.toMatch(/script-src|default-src|style-src/);
  });
  it('no header appears twice, and each has a value', () => { expect(new Set(SECURITY_HEADERS.map((x) => x.key)).size).toBe(SECURITY_HEADERS.length); expect(SECURITY_HEADERS.every((x) => x.value.length > 3)).toBe(true); });
  it('next.config sends exactly this list', async () => {
    const src = (await import('node:fs')).readFileSync(new URL('../../next.config.ts', import.meta.url), 'utf8');
    expect(src).toContain("import { SECURITY_HEADERS } from './src/lib/securityHeaders'"); expect(src).toContain('headers: SECURITY_HEADERS,');
  });
});
