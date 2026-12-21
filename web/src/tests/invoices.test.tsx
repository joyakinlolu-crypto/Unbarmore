/** Invoices in the app: the web side forwards only what the logged-in OWNER sends, in the exact shape the WhatsApp side expects. Staff are never let in. */
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.JWT_SECRET = 'x'.repeat(40); process.env.SUPABASE_URL = 'http://x.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'x'; });
vi.mock('server-only', () => ({}));
const st = vi.hoisted(() => ({ session: null as null | Record<string, unknown> }));
vi.mock('@/lib/auth', () => ({ getSession: async () => st.session }));   // the owner session only: there is no staff route to it

import { NextRequest } from 'next/server';
import { POST } from '@/app/api/invoices/route';
import InvoicesBoard from '@/components/InvoicesBoard';
import { resetImportBrake } from '@/lib/importRules';

const OLD = { ...process.env };
const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
let botAnswer: { status: number; json: unknown } = { status: 200, json: { ok: true, message: 'ok', invoices: [], secret: 'x' } };
const ID = '11111111-1111-4111-8111-111111111111';
const session = (o: Record<string, unknown> = {}) => ({ sub: 'user-0001', business_id: 'business-0001', role: 'owner', business: { id: 'business-0001' }, ...o });
const req = (body: unknown, headers: Record<string, string> = {}) => new NextRequest('https://unbarmore.vercel.app/api/invoices', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
beforeEach(() => {
  process.env.BOT_URL = 'https://bot.example.com/'; process.env.INTERNAL_ALERT_KEY = 'k'.repeat(24); calls.length = 0; st.session = session(); resetImportBrake();
  botAnswer = { status: 200, json: { ok: true, message: 'ok', invoices: [], secret: 'x' } };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => { calls.push({ url, headers: init.headers, body: JSON.parse(init.body) }); return { ok: botAnswer.status < 400, status: botAnswer.status, json: async () => botAnswer.json } as Response; }));
});
afterEach(() => { process.env = { ...OLD }; vi.unstubAllGlobals(); });

describe('POST /api/invoices', () => {
  it('creates: only the allowed fields go on, with the business and person from the LOGIN, and the answer is trimmed to what the page needs', async () => {
    const r = await POST(req({ action: 'create', request_id: 'req-12345678', customer: ' Mama Ngozi ', phone: '0803', address: ' 12 Bode Thomas St ', email: 'a@b.co', delivery: 2000, discount: 5000, vat_percent: 7.5, valid_days: 5, evil: 'x', business_id: 'other', user_id: 'other', lines: [{ item: 'Lace', qty: 2, unit: 50000, junk: 1 }] }));
    expect(r.status).toBe(200); expect((await r.json()).secret).toBeUndefined();
    expect(calls[0]!.url).toBe('https://bot.example.com/internal/invoices'); expect(calls[0]!.headers['x-internal-key']).toBe('k'.repeat(24));
    expect(calls[0]!.body).toMatchObject({ business_id: 'business-0001', user_id: 'user-0001', action: 'create', request_id: 'req-12345678', customer: 'Mama Ngozi', phone: '0803', address: '12 Bode Thomas St', email: 'a@b.co', delivery: 2000, discount: 5000, vat_percent: 7.5, valid_days: 5, lines: [{ item: 'Lace', qty: 2, unit: 50000 }] });
    expect(JSON.stringify(calls[0]!.body)).not.toContain('evil'); expect(JSON.stringify(calls[0]!.body)).not.toContain('junk'); expect(calls[0]!.body.business_id).toBe('business-0001');
  });
  it('each action needs its own proper fields: a real id, a real method, a whole number of days, 1 to 15 lines', async () => {
    for (const b of [{ action: 'paid', id: ID, method: 'cash' }, { action: 'paid', id: ID, method: 'transfer', amount: 5000 }, { action: 'extend', id: ID, days: 7 }, { action: 'cancel', id: ID }, { action: 'pdf', id: ID, deliver: 'app' }, { action: 'list' }]) expect((await POST(req(b))).status, JSON.stringify(b)).toBe(200);
    for (const b of [{ action: 'create', request_id: 'req-12345678', lines: [{ item: 'a', qty: 1, unit: 1 }] }, { action: 'create', request_id: 'req-12345678', customer: 'A', lines: [{ item: 'a', qty: 1, unit: 1 }] }, { action: 'paid', id: 'x', method: 'cash' }, { action: 'paid', id: ID, method: 'bitcoin' }, { action: 'extend', id: ID, days: 1.5 }, { action: 'pdf', id: ID, deliver: 'email' }, { action: 'create', request_id: 'bad id', customer: 'Ada', lines: [{ item: 'a', qty: 1, unit: 1 }] },
      { action: 'create', request_id: 'req-12345678', customer: 'Ada', lines: [] }, { action: 'create', request_id: 'req-12345678', customer: 'Ada', lines: Array.from({ length: 16 }, () => ({ item: 'a', qty: 1, unit: 1 })) }, { action: 'wipe' }, 'not json', null]) expect((await POST(req(b as never))).status, JSON.stringify(b)).toBe(400);
  });
  it('not logged in: 401. Admin read-only: 403. Another website: 403. Not JSON: 415. None reach the bot', async () => {
    calls.length = 0; st.session = null; expect((await POST(req({ action: 'list' }))).status).toBe(401);
    st.session = session({ readOnly: true }); expect((await POST(req({ action: 'list' }))).status).toBe(403);
    st.session = session(); expect((await POST(req({ action: 'list' }, { origin: 'https://evil.example' }))).status).toBe(403);
    expect((await POST(req('x', { 'content-type': 'text/plain' }))).status).toBe(415); expect(calls).toHaveLength(0);
  });
  it('a refusal keeps its reason and status; a key problem is never shown as the owner\'s', async () => {
    botAnswer = { status: 409, json: { ok: false, code: 'refused', message: 'That is more than the invoice' } };
    const r = await POST(req({ action: 'paid', id: ID, method: 'cash', amount: 999999 })); expect(r.status).toBe(409); expect((await r.json()).message).toContain('more than');
    botAnswer = { status: 401, json: { ok: false } }; expect((await POST(req({ action: 'list' }))).status).toBe(502);
    delete process.env.BOT_URL; expect((await POST(req({ action: 'list' }))).status).toBe(503);
  });
});
import { billOf } from '@/lib/invoiceMoney';
import { quoteBreakdown } from '../../../src/lib/quote';
describe('a payment plan through the route', () => {
  const L = [{ item: 'Lace', qty: 1, unit: 100000 }];
  it('is forwarded as 2 to 6 parts with whole-naira amounts and days 0 to 365, and nothing else', async () => {
    await POST(req({ action: 'create', request_id: 'req-12345678', customer: 'Ada', lines: L, plan: [{ amount: 50000, days: 0, label: 'Deposit', evil: 'x' }, { days: 14 }] }));
    expect(calls[0]!.body.plan).toEqual([{ amount: 50000, days: 0, label: 'Deposit' }, { days: 14 }]); expect(JSON.stringify(calls[0]!.body)).not.toContain('evil');
  });
  it('a plan that is sent but not usable is refused (never silently dropped, so an invoice is never made without the plan the owner asked for)', async () => {
    for (const plan of [[{ days: 0 }], [], 'x', Array.from({ length: 7 }, () => ({ amount: 1, days: 0 })), [{ amount: 1.5, days: 0 }, { days: 5 }], [{ amount: -5, days: 0 }, { days: 5 }], [{ amount: 5, days: 400 }, { days: 5 }], [{ amount: 5, days: -1 }, { days: 5 }], [{ amount: 5 }, { days: 5 }]])
      expect((await POST(req({ action: 'create', request_id: 'req-12345678', customer: 'Ada', lines: L, plan }))).status, JSON.stringify(plan)).toBe(400);
    expect(calls).toHaveLength(0);
  });
  it('no plan: the request is exactly as before', async () => {
    await POST(req({ action: 'create', request_id: 'req-12345678', customer: 'Ada', lines: L })); expect(calls[0]!.body.plan).toBeUndefined();
  });
});

describe('the preview on the page works the money exactly as the WhatsApp side does', () => {
  it.each([[[{ qty: 2, unit: 50_000 }, { qty: 1, unit: 5_000 }], 2_000, 5_000, 7.5], [[{ qty: 3, unit: 333 }], 0, 0, 7.5], [[{ qty: 1, unit: 100 }], 50, 40, 0], [[{ qty: 1.5, unit: 1_001 }], 700, 0, 12.5], [[{ qty: 4, unit: 2_500 }], 0, 3_000, 100]])('%j delivery %d discount %d VAT %d%%', (lines, delivery, discount, vat) => {
    const web = billOf(lines, delivery, discount, vat);
    const bot = quoteBreakdown(lines.map((l) => ({ item: 'x', qty: l.qty, unit: l.unit })), delivery, discount, vat);
    expect({ subtotal: web.subtotal, discount: web.discount, delivery: web.delivery, vatPercent: web.vatPercent, vat: web.vat, total: web.total }).toEqual(bot);
  });
  it('a discount as big as the items is flagged', () => { expect(billOf([{ qty: 1, unit: 1000 }], 0, 1000, 0).discountTooBig).toBe(true); expect(billOf([{ qty: 1, unit: 1000 }], 0, 999, 0).discountTooBig).toBe(false); });
});

describe('the board', () => { it('starts by loading', () => { expect(renderToStaticMarkup(<InvoicesBoard />)).toContain('Loading invoices'); }); });

import { todayLabel } from '@/lib/format';
describe('the date next to "Today" on the Overview', () => {
  it('is the Lagos date: a late-evening UTC time is already tomorrow in Lagos', () => {
    expect(todayLabel(new Date('2026-12-21T10:00:00Z'))).toBe('Mon 21 Dec'); expect(todayLabel(new Date('2026-12-21T23:30:00Z'))).toBe('Tue 22 Dec');
  });
});
