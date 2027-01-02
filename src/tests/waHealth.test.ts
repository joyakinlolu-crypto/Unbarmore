import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
    ADMIN_PHONE: '2348100000001', RESEND_API_KEY: 're_test', ALERT_EMAIL_TO: 'owner@example.com', REDIS_URL: 'redis://127.0.0.1:6379',
  });
});

const m = vi.hoisted(() => ({ pushes: [] as { id: string; title: string; body: string }[], wa: [] as string[], withPush: ['shopA', 'shopB', 'admin-shop'] }));
vi.mock('../db/supabase.js', () => ({
  db: { from: () => ({ select: () => ({ eq: async (_c: string, v: string) => ({ data: v === '2348100000001' ? [{ id: 'admin-shop' }] : [] }) }) }) },
}));
vi.mock('../services/push.js', () => ({
  businessesWithPush: async () => m.withPush,
  sendPushToBusiness: async (id: string, p: { title: string; body: string }) => { m.pushes.push({ id, title: p.title, body: p.body }); return 1; },
}));
vi.mock('../lib/alerts.js', () => ({ alertAdmin: async (_k: string, title: string) => { m.wa.push(title); return 'queued'; } }));

const mails: { to: string[]; subject: string }[] = [];
let mailOk = true;
vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
  if (!String(url).includes('resend.com')) throw new Error('unexpected fetch ' + url);
  const b = JSON.parse(init.body); mails.push({ to: b.to, subject: b.subject });
  return { ok: mailOk, json: async () => ({}) };
});

const H = await import('../jobs/waHealth.js');
const { Redis } = await import('ioredis');
const r = new Redis('redis://127.0.0.1:6379');

const blockedJson = { health_status: { can_send_message: 'BLOCKED', entities: [
  { entity_type: 'WABA', can_send_message: 'BLOCKED', errors: [{ error_code: 141006, error_description: 'There is an error with the payment method.' }] },
  { entity_type: 'BUSINESS', can_send_message: 'LIMITED', errors: [{ error_code: 141010, error_description: 'not verified' }] },
] } };
const okJson = { health_status: { can_send_message: 'LIMITED', entities: [
  { entity_type: 'WABA', can_send_message: 'AVAILABLE' }, { entity_type: 'BUSINESS', can_send_message: 'LIMITED', errors: [{ error_code: 141010 }] },
] } };
const blocked = async () => H.readHealth(blockedJson);
const fine = async () => H.readHealth(okJson);
const statuses = (...s: { status: string; code?: number }[]) => ({ entry: [{ changes: [{ field: 'messages', value: { statuses: s.map((x) => ({ status: x.status, errors: x.code ? [{ code: x.code, title: 'Payment issue' }] : undefined })) } }] }] });

beforeEach(async () => { for (const k of await r.keys('wa:*')) await r.del(k); m.pushes.length = 0; m.wa.length = 0; mails.length = 0; mailOk = true; });

describe('readHealth', () => {
  it('BLOCKED anywhere is an outage, with its reason', () => {
    const h = H.readHealth(blockedJson);
    expect(h.state).toBe('blocked');
    expect(h.reasons).toEqual([{ code: 141006, text: 'There is an error with the payment method.' }]);
  });
  it('LIMITED (unverified business) is normal, not an outage', () => expect(H.readHealth(okJson).state).toBe('ok'));
  it('an unreadable answer is unknown, never an outage', () => expect(H.readHealth({ error: {} }).state).toBe('unknown'));
  it('payment errors get the billing fix', () => expect(H.fixFor(141006)).toMatch(/billing_hub/));
});

describe('runWhatsAppHealth', () => {
  it('a healthy check tells nobody', async () => {
    expect(await H.runWhatsAppHealth(fine)).toMatchObject({ bad: false, told: 'none' });
    expect(m.pushes).toEqual([]);
  });

  it('first bad check alerts only the platform owner, by app, with the fix', async () => {
    const o = await H.runWhatsAppHealth(blocked);
    expect(o).toMatchObject({ bad: true, streak: 1, told: 'admin' });
    expect(m.pushes.map((p) => p.id)).toEqual(['admin-shop']);
    expect(m.pushes[0].body).toMatch(/payment method/);
    expect(m.pushes[0].body).toMatch(/billing_hub/);
  });

  it('second bad check tells every owner with the app once; recovery tells them it is back', async () => {
    await H.runWhatsAppHealth(blocked);
    m.pushes.length = 0;
    expect(await H.runWhatsAppHealth(blocked)).toMatchObject({ told: 'owners', streak: 2 });
    expect(m.pushes.filter((p) => p.title === 'WhatsApp is having a problem').map((p) => p.id)).toEqual(['shopA', 'shopB', 'admin-shop']);
    m.pushes.length = 0;
    expect(await H.runWhatsAppHealth(blocked)).toMatchObject({ told: 'none' });   // not told twice
    expect(m.pushes).toEqual([]);
    expect(await H.runWhatsAppHealth(fine)).toMatchObject({ told: 'recovered' });
    expect(m.pushes.filter((p) => p.title === 'Unbarmore is back on WhatsApp')).toHaveLength(3);
    m.pushes.length = 0;
    expect(await H.runWhatsAppHealth(fine)).toMatchObject({ told: 'none' });
    expect(m.pushes).toEqual([]);
  });

  it('a short blip that clears before owners were told only tells the platform owner', async () => {
    await H.runWhatsAppHealth(blocked);
    m.pushes.length = 0;
    expect(await H.runWhatsAppHealth(fine)).toMatchObject({ told: 'none' });
    expect(m.pushes.map((p) => [p.id, p.title])).toEqual([['admin-shop', 'WhatsApp is working again']]);
  });

  it('a check that cannot reach Meta is never an outage', async () => {
    expect(await H.runWhatsAppHealth(async () => ({ state: 'unknown', reasons: [] }))).toMatchObject({ bad: false });
  });

  it('replies failing with none delivered is an outage even when Meta says healthy (the silent drop)', async () => {
    await H.recordDeliveryStatuses(statuses({ status: 'failed', code: 131042 }, { status: 'failed', code: 131042 }, { status: 'failed', code: 131042 }, { status: 'sent' }));
    const o = await H.runWhatsAppHealth(fine);
    expect(o).toMatchObject({ bad: true, told: 'admin' });
    expect(o.why).toMatch(/3 replies failed.*131042/);
    expect(m.pushes[0].body).toMatch(/billing_hub/);
  });

  it('a few failures alongside delivered replies are normal (one customer blocked us)', async () => {
    await H.recordDeliveryStatuses(statuses({ status: 'failed', code: 131026 }, { status: 'failed' }, { status: 'failed' }, { status: 'delivered' }));
    expect(await H.runWhatsAppHealth(fine)).toMatchObject({ bad: false });
  });

  it('each check counts only its own window', async () => {
    await H.recordDeliveryStatuses(statuses({ status: 'failed' }, { status: 'failed' }, { status: 'failed' }));
    await H.runWhatsAppHealth(fine);
    expect(await H.runWhatsAppHealth(fine)).toMatchObject({ bad: false });
  });
});

describe('alerts reach the owner without WhatsApp', () => {
  it('an outage alert is also emailed', async () => {
    await H.runWhatsAppHealth(blocked);
    expect(mails).toEqual([{ to: ['owner@example.com'], subject: 'Unbarmore: WhatsApp replies are blocked' }]);
  });
  it('TEST ALERT reports app and email separately', async () => {
    expect(await H.testOffWhatsAppChannels()).toEqual({ app: 1, email: 'sent' });
    expect(mails[0].subject).toBe('Unbarmore test alert');
    mailOk = false;
    expect(await H.testOffWhatsAppChannels()).toEqual({ app: 1, email: 'failed' });
  });
});
