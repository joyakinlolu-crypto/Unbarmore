/** Stopping a card plan from renewing, from the web app: owner only, the right two Paystack calls, nothing saved unless Paystack agreed, and the plan itself never touched. */
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.JWT_SECRET = 'x'.repeat(40); process.env.SUPABASE_URL = 'http://x.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'x'; process.env.WHATSAPP_DISPLAY_NUMBER = '2348000000000'; });
vi.mock('server-only', () => ({}));
const st = vi.hoisted(() => ({ session: null as null | Record<string, unknown>, updates: [] as { table: string; row: Record<string, unknown>; eq: Record<string, unknown> }[], saveError: false }));
vi.mock('@/lib/auth', () => ({ getSession: async () => st.session, requireSession: async () => st.session, READ_ONLY_MESSAGE: 'ro' }));
vi.mock('@/lib/supabase', () => ({ db: { from: (table: string) => { const eq: Record<string, unknown> = {}; const c: any = { update: (row: Record<string, unknown>) => { c.row = row; return c; }, eq: (k: string, v: unknown) => { eq[k] = v; return c; }, then: (res: any) => { st.updates.push({ table, row: c.row, eq: { ...eq } }); return Promise.resolve({ error: st.saveError ? { message: 'db down' } : null }).then(res); } }; return c; } } }));
vi.mock('@/lib/whatsapp', () => ({ botNumber: () => '2348000000000' }));

import { NextRequest } from 'next/server';
import { POST } from '@/app/api/billing/stop-renewing/route';
import { resetBrake } from '@/lib/billing';
import StopRenewing from '@/components/StopRenewing';

const OLD = { ...process.env };
const END = '2027-01-20T12:00:00Z';
const biz = (o: Record<string, unknown> = {}) => ({ id: 'b1', name: 'Sunrise Guest House', subscription_tier: 'starter_5k', subscription_expires_at: END, paystack_subscription_code: 'SUB_abc123', ...o });
const session = (o: Record<string, unknown> = {}) => ({ sub: 'u1', business_id: 'b1', role: 'owner', business: biz(), ...o });
const req = (headers: Record<string, string> = {}) => new NextRequest('https://unbarmore.vercel.app/api/billing/stop-renewing', { method: 'POST', headers: { 'content-type': 'application/json', host: 'unbarmore.vercel.app', origin: 'https://unbarmore.vercel.app', ...headers }, body: '{}' });
const calls: { url: string; method: string; body: any; auth: string }[] = [];
const ps = { sub: { status: 'active', email_token: 'tok_abc' } as Record<string, unknown>, failLookup: false, failDisable: false };

beforeEach(() => {
  st.updates.length = 0; st.saveError = false; st.session = session(); calls.length = 0; resetBrake(); Object.assign(process.env, { PAYSTACK_SECRET_KEY: 'sk_test_realsecretkey123' });
  ps.sub = { status: 'active', email_token: 'tok_abc' }; ps.failLookup = false; ps.failDisable = false;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body) : null, auth: init?.headers?.Authorization });
    if (String(url).includes('/subscription/disable')) return ps.failDisable ? { ok: false, status: 400, json: async () => ({ status: false, message: 'nope' }) } : { ok: true, status: 200, json: async () => ({ status: true, message: 'ok' }) };
    return ps.failLookup ? { ok: false, status: 404, json: async () => ({ status: false, message: 'nf' }) } : { ok: true, status: 200, json: async () => ({ status: true, data: ps.sub }) };
  }));
});
afterEach(() => { process.env = { ...OLD }; vi.unstubAllGlobals(); });

describe('stopping renewal from the website', () => {
  it('an owner on a card plan: Paystack is asked for the plan, then told to disable it with its own token; only then is it saved; the plan is untouched', async () => {
    const r = await POST(req()); expect(r.status).toBe(200); expect(await r.json()).toEqual({ ok: true, end: END });
    expect(calls[0]).toMatchObject({ method: 'GET', auth: 'Bearer sk_test_realsecretkey123' }); expect(calls[0]!.url).toContain('/subscription/SUB_abc123');
    expect(calls[1]).toMatchObject({ method: 'POST', body: { code: 'SUB_abc123', token: 'tok_abc' } }); expect(calls[1]!.url).toContain('/subscription/disable');
    expect(st.updates).toEqual([{ table: 'businesses', row: { paystack_subscription_code: null }, eq: { id: 'b1', paystack_subscription_code: 'SUB_abc123' } }]);
  });
  it('a plan Paystack already shows as cancelled counts as stopped, with no second disable', async () => {
    ps.sub = { status: 'cancelled', email_token: 'tok_abc' }; const r = await POST(req()); expect(r.status).toBe(200);
    expect(calls.filter((c) => c.url.includes('/disable'))).toHaveLength(0); expect(st.updates).toHaveLength(1);
  });
  it('if Paystack refuses, nothing is saved and the owner is told nothing changed (502)', async () => {
    ps.failDisable = true; const r = await POST(req()); expect(r.status).toBe(502); expect((await r.json()).message).toContain('Nothing has changed'); expect(st.updates).toHaveLength(0);
    ps.failDisable = false; ps.failLookup = true; calls.length = 0; const r2 = await POST(req()); expect(r2.status).toBe(502); expect(st.updates).toHaveLength(0);
  });
  it('a database hiccup after Paystack agreed still answers ok (the renewal IS stopped)', async () => {
    st.saveError = true; const r = await POST(req()); expect(r.status).toBe(200);
  });
  it('not logged in: 401. The admin read-only view: 403. A staff member: 403. None of them reaches Paystack.', async () => {
    st.session = null; expect((await POST(req())).status).toBe(401);
    st.session = session({ readOnly: true }); expect((await POST(req())).status).toBe(403);
    st.session = session({ role: 'staff' }); const r = await POST(req()); expect(r.status).toBe(403); expect((await r.json()).error).toBe('owner_only');
    expect(calls).toHaveLength(0); expect(st.updates).toHaveLength(0);
  });
  it('another website can not trigger it', async () => {
    const r = await POST(req({ origin: 'https://evil.example' })); expect(r.status).toBe(403); expect(calls).toHaveLength(0);
  });
  it('a shop with no card plan (paid by transfer) or on the free plan has nothing to stop: 409, Paystack never called', async () => {
    st.session = session({ business: biz({ paystack_subscription_code: null }) }); expect((await POST(req())).status).toBe(409);
    st.session = session({ business: biz({ subscription_tier: 'free_limited', paystack_subscription_code: 'SUB_old' }) }); expect((await POST(req())).status).toBe(409);
    expect(calls).toHaveLength(0);
  });
  it('tapping over and over is slowed down', async () => {
    let last = 0; for (let i = 0; i < 12; i++) last = (await POST(req())).status; expect(last).toBe(429);
  });
});

describe('the box on the Plans page', () => {
  it('shows the end date and a quiet "Stop renewing" link, and the sure-question only after it is tapped', () => {
    const html = renderToStaticMarkup(<StopRenewing plan="Starter" end="20 January 2027" />);
    expect(html).toContain('renews itself by card on'); expect(html).toContain('20 January 2027'); expect(html).toContain('Stop renewing'); expect(html).not.toContain('Yes, stop renewing');
  });
  it('the page shows the box only to an owner on a card plan (not staff, not the admin view, not transfer or free shops)', async () => {
    vi.doMock('@/lib/billing', async (o) => ({ ...(await o<typeof import('@/lib/billing')>()), availability: () => ({ lite: { monthly: true, annual: true }, starter_5k: { monthly: true, annual: true }, growth_15k: { monthly: true, annual: true } }) }));
    const { default: Plans } = await import('@/app/(app)/plans/page');
    const render = async (_s: unknown) => renderToStaticMarkup(await Plans({ searchParams: Promise.resolve({}) }));
    st.session = session(); expect(await render(st.session)).toContain('renews itself by card on');
    st.session = session({ role: 'staff' }); expect(await render(st.session)).not.toContain('renews itself by card on');
    st.session = session({ readOnly: true }); expect(await render(st.session)).not.toContain('renews itself by card on');
    st.session = session({ business: biz({ paystack_subscription_code: null }) }); expect(await render(st.session)).not.toContain('renews itself by card on');
    st.session = session({ business: biz({ subscription_tier: 'free_limited' }) }); expect(await render(st.session)).not.toContain('renews itself by card on');
  });
});
