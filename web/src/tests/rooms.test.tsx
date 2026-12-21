/** Room bills in the app: the web side only forwards what the logged-in owner or staff member sends, to the WhatsApp side, which applies the real rules. */
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.JWT_SECRET = 'x'.repeat(40); process.env.SUPABASE_URL = 'http://x.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'x'; });
vi.mock('server-only', () => ({}));
const st = vi.hoisted(() => ({ session: null as null | Record<string, unknown> }));
vi.mock('@/lib/auth', () => ({ getSession: async () => st.session, getAnySession: async () => st.session }));

import { NextRequest } from 'next/server';
import { POST } from '@/app/api/rooms/route';
import RoomsBoard from '@/components/RoomsBoard';

const OLD = { ...process.env };
const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
let botAnswer: { status: number; json: unknown } = { status: 200, json: { ok: true, message: 'Done', board: { tabs: [], canCancel: true, sections: null }, secret: 'x' } };
const session = (o: Record<string, unknown> = {}) => ({ sub: 'user-0001', business_id: 'business-0001', role: 'owner', business: { id: 'business-0001' }, ...o });
const req = (body: unknown, headers: Record<string, string> = {}) => new NextRequest('https://unbarmore.vercel.app/api/rooms', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
beforeEach(() => {
  process.env.BOT_URL = 'https://bot.example.com/'; process.env.INTERNAL_ALERT_KEY = 'k'.repeat(24); calls.length = 0; st.session = session();
  botAnswer = { status: 200, json: { ok: true, message: 'Done', board: { tabs: [], canCancel: true, sections: null }, secret: 'x' } };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => { calls.push({ url, headers: init.headers, body: JSON.parse(init.body) }); return { ok: botAnswer.status < 400, status: botAnswer.status, json: async () => botAnswer.json } as Response; }));
});
afterEach(() => { process.env = { ...OLD }; vi.unstubAllGlobals(); });

describe('POST /api/rooms', () => {
  it('forwards with the business and person from the LOGIN, only the fields that action allows, and passes back only what the page needs', async () => {
    const r = await POST(req({ action: 'charge', request_id: 'req-12345678', label: 'Room 4', item: 'Beer', qty: 2, amount: 3000, business_id: 'evil', user_id: 'evil', role: 'owner', extra: 'x' }));
    expect(r.status).toBe(200); const j = await r.json(); expect(j.secret).toBeUndefined(); expect(j).toMatchObject({ ok: true, message: 'Done' });
    expect(calls[0]!.url).toBe('https://bot.example.com/internal/tabs'); expect(calls[0]!.headers['x-internal-key']).toBe('k'.repeat(24));
    expect(calls[0]!.body).toEqual({ business_id: 'business-0001', user_id: 'user-0001', action: 'charge', request_id: 'req-12345678', label: 'Room 4', item: 'Beer', qty: 2, amount: 3000 });
  });
  it('remove: forwards the room and the charge to take off, nothing else', async () => {
    await POST(req({ action: 'remove', label: 'Room 4', item_id: '11111111-1111-4111-8111-111111111111', amount: 1, evil: 'x' }));
    expect(calls[0]!.body).toEqual({ business_id: 'business-0001', user_id: 'user-0001', action: 'remove', label: 'Room 4', item_id: '11111111-1111-4111-8111-111111111111' });
  });
  it('remove a deposit: the same, with what = deposit (only "charge" or "deposit" go on)', async () => {
    await POST(req({ action: 'remove', what: 'deposit', label: 'Room 4', item_id: '11111111-1111-4111-8111-111111111111' }));
    expect(calls[0]!.body).toMatchObject({ action: 'remove', what: 'deposit', label: 'Room 4', item_id: '11111111-1111-4111-8111-111111111111' });
  });
  it('a staff session is accepted (the WhatsApp side decides what staff may do), with THEIR id', async () => {
    st.session = session({ sub: 'staff-0001', role: 'staff' });
    expect((await POST(req({ action: 'board' }))).status).toBe(200); expect(calls[0]!.body).toMatchObject({ user_id: 'staff-0001', action: 'board' });
  });
  it('not logged in: 401. Admin read-only view: 403. Another website: 403. Not JSON: 415. Unknown action or broken JSON: 400. None reach the bot', async () => {
    st.session = null; expect((await POST(req({ action: 'board' }))).status).toBe(401);
    st.session = session({ readOnly: true }); expect((await POST(req({ action: 'board' }))).status).toBe(403);
    st.session = session(); expect((await POST(req({ action: 'board' }, { origin: 'https://evil.example' }))).status).toBe(403);
    expect((await POST(req('x', { 'content-type': 'text/plain' }))).status).toBe(415);
    for (const b of [{ action: 'wipe' }, {}, 'not json', null]) expect((await POST(req(b as never))).status, JSON.stringify(b)).toBe(400);
    expect(calls).toHaveLength(0);
  });
  it('the bot not set up: 503. The bot down: a plain message. A refusal keeps its reason and status. A key problem is not shown as the user\'s', async () => {
    delete process.env.BOT_URL; expect((await POST(req({ action: 'board' }))).status).toBe(503);
    process.env.BOT_URL = 'https://bot.example.com'; botAnswer = { status: 502, json: null };
    expect((await POST(req({ action: 'board' }))).status).toBe(502);
    botAnswer = { status: 403, json: { ok: false, code: 'not_allowed', message: 'Only the owner can cancel a room bill.' } };
    const r = await POST(req({ action: 'cancel', label: 'Room 4' })); expect(r.status).toBe(403); expect(await r.json()).toMatchObject({ code: 'not_allowed' });
    botAnswer = { status: 401, json: { ok: false } }; expect((await POST(req({ action: 'board' }))).status).toBe(502);
  });
});

describe('the board', () => { it('starts by loading and has the open-a-room button after (rendered once on the server)', () => { expect(renderToStaticMarkup(<RoomsBoard />)).toContain('Loading rooms'); }); });
