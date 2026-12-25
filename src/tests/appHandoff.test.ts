/** Admin check-in via the prospecting line: the bot sends the ready chat link TO that line. The website can not choose the recipient or the line. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000',
    WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x', REDIS_URL: 'redis://localhost:6379',
  });
});
const h = vi.hoisted(() => ({ shop: null as Record<string, unknown> | null, sent: [] as { to: string; text: string }[], fail: false, asked: [] as string[] }));
vi.mock('../db/supabase.js', () => ({
  db: { from: () => { const q: any = { select: () => q, eq: (_c: string, v: string) => { h.asked.push(v); return q; }, maybeSingle: async () => ({ data: h.shop, error: null }) }; return q; } },
  isInServiceWindow: async () => true,
}));
vi.mock('../services/whatsapp.js', () => ({
  reply: (to: string) => { const lines: string[] = []; const r: any = { text: (...l: string[]) => { lines.push(...l); return r; }, send: async () => { if (h.fail) throw new Error('x'); h.sent.push({ to, text: lines.join('\n') }); } }; return r; },
}));
const { internalHandoff } = await import('../flows/appHandoff.js');

const KEY = 'internal-key-for-tests-1234567890';
const LINE = '2348100000009';
const BID = '11111111-1111-4111-8111-111111111111';
const deps = (o: Partial<{ line: string | null; inWindow: boolean }> = {}) => ({ line: () => ('line' in o ? o.line! : LINE), inWindow: async () => o.inWindow ?? true });
const MSG = 'Hi Ada Fabrics, this is Joy from Unbarmore. Is something in the way?';

beforeEach(() => { h.shop = { name: 'Ada Fabrics', owner_phone: '2348031234567' }; h.sent = []; h.fail = false; h.asked = []; });

describe('send a check-in to the prospecting line', () => {
  it('sends ONE message to the prospecting line with a chat link to the shop owner, carrying the message', async () => {
    const r = await internalHandoff(KEY, KEY, { business_id: BID, message: MSG }, deps());
    expect(r).toEqual({ status: 200, body: { ok: true, to_tail: '4567' } });
    expect(h.sent).toHaveLength(1); expect(h.sent[0]!.to).toBe(LINE);
    expect(h.sent[0]!.text).toContain('Check-in for Ada Fabrics* (…4567)');
    expect(h.sent[0]!.text).toContain(`https://wa.me/2348031234567?text=${encodeURIComponent(MSG)}`);
    expect(h.asked).toContain(BID);
  });
  it('the website can not choose who it goes to: an extra phone in the request is ignored', async () => {
    await internalHandoff(KEY, KEY, { business_id: BID, message: MSG, phone: '2349999999999', to: '2349999999999' }, deps());
    expect(h.sent[0]!.to).toBe(LINE); expect(h.sent[0]!.text).not.toContain('2349999999999');
  });
  it('outside the 24-hour window nothing is sent, and the reason says so', async () => {
    expect(await internalHandoff(KEY, KEY, { business_id: BID, message: MSG }, deps({ inWindow: false }))).toEqual({ status: 409, body: { ok: false, reason: 'window_closed' } });
    expect(h.sent).toHaveLength(0);
  });
  it('no prospecting line set: nothing is sent', async () => {
    expect((await internalHandoff(KEY, KEY, { business_id: BID, message: MSG }, deps({ line: null }))).body).toEqual({ ok: false, reason: 'no_line' }); expect(h.sent).toHaveLength(0);
  });
  it('a wrong key, a bad id, a tiny message or an unknown shop: nothing is sent', async () => {
    expect((await internalHandoff('wrong-key-wrong-key-wrong-key-1234', KEY, { business_id: BID, message: MSG }, deps())).status).toBe(401);
    expect((await internalHandoff(KEY, undefined, { business_id: BID, message: MSG }, deps())).status).toBe(401);
    expect((await internalHandoff(KEY, KEY, { business_id: 'nope', message: MSG }, deps())).status).toBe(400);
    expect((await internalHandoff(KEY, KEY, { business_id: BID, message: 'hi' }, deps())).status).toBe(400);
    h.shop = null; expect((await internalHandoff(KEY, KEY, { business_id: BID, message: MSG }, deps())).status).toBe(404);
    expect(h.sent).toHaveLength(0);
  });
  it('a send that fails is reported, not hidden', async () => {
    h.fail = true; expect((await internalHandoff(KEY, KEY, { business_id: BID, message: MSG }, deps())).body).toEqual({ ok: false, reason: 'send_failed' });
  });
});
