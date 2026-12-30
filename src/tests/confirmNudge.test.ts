import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x', REDIS_URL: 'redis://127.0.0.1:6379',
  });
});

const NOW = Date.parse('2026-12-30T12:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const m = vi.hoisted(() => ({
  waiting: [] as Record<string, unknown>[], later: [] as Record<string, unknown>[], inWindow: true, state: 'IDLE',
  sent: [] as { to: string; text: string; buttons: string[] }[],
}));
vi.mock('../db/supabase.js', () => {
  const q = (table: string) => {
    const filters: [string, unknown][] = [];
    const api: Record<string, unknown> = {};
    for (const f of ['select', 'gte', 'lte', 'limit', 'order']) api[f] = () => api;
    api.eq = (c: string, v: unknown) => { filters.push([c, v]); return api; };
    api.in = () => api;
    api.then = (res: (v: unknown) => void) => {
      const data = table === 'transactions' ? (filters.some(([c]) => c === 'status') ? m.waiting : m.later)
        : table === 'business_users' ? [{ id: 'u1', phone_number: '2348011111111', is_active: true }, { id: 'u2', phone_number: '2348022222222', is_active: true }]
        : table === 'customers' ? [{ id: 'c1', name: 'Mama Tunde' }] : [];
      res({ data, error: null });
    };
    return api;
  };
  return { db: { from: q }, isInServiceWindow: async () => m.inWindow, getSession: async () => ({ current_state: m.state, pending_payload: {} }) };
});
vi.mock('../services/whatsapp.js', () => ({
  reply: (to: string) => { const o = { text: [] as string[], buttons: [] as string[] }; const r = { text: (...l: string[]) => { o.text.push(...l); return r; }, button: (id: string) => { o.buttons.push(id); return r; }, send: async () => { m.sent.push({ to, text: o.text.join('\n'), buttons: o.buttons }); } }; return r; },
}));

const N = await import('../jobs/confirmNudge.js');
const { Redis } = await import('ioredis');
const redis = new Redis('redis://127.0.0.1:6379');
const row = (batch: string, user: string, min: number, over: Record<string, unknown> = {}) => ({ batch_id: batch, business_id: 'b1', logged_by_user_id: user, created_at: ago(min), tx_type: 'sale', description: 'Bag of rice', quantity: 1, total_amount_ngn: 30000, amount_paid_ngn: 7000, payment_method: 'cash', customer_id: 'c1', ...over });

beforeEach(async () => { for (const k of await redis.keys('confirmnudge:*')) await redis.del(k); m.waiting = []; m.later = []; m.sent = []; m.inWindow = true; m.state = 'IDLE'; });

describe('pickNudges (pure)', () => {
  it('only entries between 30 minutes and 3 hours old', () => {
    const p = N.pickNudges([row('a', 'u1', 10), row('b', 'u2', 45), row('c', 'u2', 200)] as never, [], NOW);
    expect(p.map((x) => x.batchId)).toEqual(['b']);
  });
  it('one reminder per person: their newest waiting entry', () => {
    const p = N.pickNudges([row('old', 'u1', 120), row('new', 'u1', 40)] as never, [], NOW);
    expect(p.map((x) => x.batchId)).toEqual(['new']);
  });
  it('they moved on (sent anything newer, saved or waiting): no reminder', () => {
    expect(N.pickNudges([row('a', 'u1', 60)] as never, [{ logged_by_user_id: 'u1', batch_id: 'z', created_at: ago(20) }], NOW)).toEqual([]);
    expect(N.pickNudges([row('a', 'u1', 60)] as never, [{ logged_by_user_id: 'u1', batch_id: 'a', created_at: ago(60) }], NOW)).toHaveLength(1);   // its own rows do not count
  });
});

describe('nudgeLines', () => {
  it('shows the same entry line they saw, and says plainly it is not saved', () => {
    const t = N.nudgeLines([row('a', 'u1', 40)] as never, new Map([['c1', 'Mama Tunde']])).join('\n');
    expect(t).toContain('Not saved yet'); expect(t).toContain('Bag of rice'); expect(t).toContain('Mama Tunde owes'); expect(t).toContain('it is not in your records');
  });
});

describe('runConfirmNudges', () => {
  it('sends ONE reminder with Confirm and Edit for that entry, and never twice', async () => {
    m.waiting = [row('a', 'u1', 40)];
    expect(await N.runConfirmNudges(NOW)).toMatchObject({ sent: 1 });
    expect(m.sent[0]).toMatchObject({ to: '2348011111111', buttons: ['TXC:a', 'TXE:a'] });
    expect(await N.runConfirmNudges(NOW)).toMatchObject({ sent: 0 });
    expect(m.sent).toHaveLength(1);
  });
  it('outside the free 24-hour window: nothing is sent (never a paid message for this)', async () => {
    m.waiting = [row('a', 'u1', 40)]; m.inWindow = false;
    expect(await N.runConfirmNudges(NOW)).toMatchObject({ sent: 0 });
  });
  it('while another question waits for their answer: not now, but tried again on a later run', async () => {
    m.waiting = [row('a', 'u1', 40)]; m.state = 'AWAITING_BUYER';
    expect(await N.runConfirmNudges(NOW)).toMatchObject({ sent: 0 });
    m.state = 'IDLE';
    expect(await N.runConfirmNudges(NOW)).toMatchObject({ sent: 1 });
  });
});
