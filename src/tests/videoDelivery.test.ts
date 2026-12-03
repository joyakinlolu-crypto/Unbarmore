/** VIDEO DELIVERY: a finished video WhatsApp refuses is kept and handed over on the next message; the alert says WHY. Harness copied from onboardingRouter.test.ts. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
    REDIS_URL: 'redis://localhost:6379',
  });
});

type Entry = { k: 'from' | 'rpc' | 'write'; name: string; op?: string; args?: unknown; eq?: Record<string, unknown> };
const h = vi.hoisted(() => {
  const state = {
    tables: {} as Record<string, Record<string, unknown>[]>,
    rpcs: {} as Record<string, unknown>,
    log: [] as Entry[],
    fetches: [] as { to: string; body: string }[],
    redis: new Map<string, unknown>(),
    brain: null as unknown,
    routeCalls: [] as { business: { owing?: string[] } }[],
    pdfs: [] as Record<string, unknown>[],
  };
  function chain(table: string) {
    const eq: Record<string, unknown> = {};
    let op = 'select'; let payload: unknown;
    const run = (single: boolean) => {
      if (op !== 'select') state.log.push({ k: 'write', name: table, op, args: payload, eq: { ...eq } });
      const rows = (state.tables[table] ?? []).filter((r) => Object.entries(eq).every(([c, v]) => !(c in r) || r[c] === v));
      return { data: single ? (rows[0] ?? null) : rows, error: null, count: rows.length };
    };
    const p: any = new Proxy({}, {
      get(_t, prop: string) {
        if (prop === 'then') return (res: any, rej: any) => Promise.resolve(run(false)).then(res, rej);
        if (prop === 'maybeSingle' || prop === 'single') return () => Promise.resolve(run(true));
        if (prop === 'eq') return (c: string, v: unknown) => { eq[c] = v; return p; };
        if (['update', 'insert', 'upsert', 'delete'].includes(prop)) return (a: unknown) => { op = prop; payload = a; return p; };
        return () => p;
      },
    });
    return p;
  }
  const storage = { from: () => ({
    upload: async () => ({ error: null }), createSignedUrl: async () => ({ data: { signedUrl: 'https://signed.example/x' }, error: null }),
    download: async () => ({ data: new Blob([new Uint8Array([1])]), error: null }), list: async () => ({ data: [], error: null }), remove: async () => ({ error: null }),
  }) };
  const client = {
    from: (t: string) => { state.log.push({ k: 'from', name: t }); return chain(t); },
    rpc: (name: string, args: unknown) => { state.log.push({ k: 'rpc', name, args }); return Promise.resolve({ data: state.rpcs[name] ?? null, error: null }); },
    storage,
  };
  class FakeRedis {
    on() { return this; }
    async get(k: string) { return (state.redis.get(k) as string | undefined) ?? null; }
    async set(k: string, v: unknown, ...a: unknown[]) { if (a.includes('NX') && state.redis.has(k)) return null; state.redis.set(k, String(v)); return 'OK'; }
    async getdel(k: string) { const v = state.redis.get(k) ?? null; state.redis.delete(k); return v; }
    async del(...ks: string[]) { ks.forEach((k) => state.redis.delete(k)); return ks.length; }
    async incr(k: string) { const n = Number(state.redis.get(k) ?? 0) + 1; state.redis.set(k, n); return n; }
    async expire() { return 1; } async pexpire() { return 1; }
    async lpush(k: string, ...v: string[]) { const l = (state.redis.get(k) as string[] | undefined) ?? []; l.unshift(...v); state.redis.set(k, l); return l.length; }
    async rpush(k: string, ...v: string[]) { const l = (state.redis.get(k) as string[] | undefined) ?? []; l.push(...v); state.redis.set(k, l); return l.length; }
    async ltrim() { return 'OK'; }
    async lrange(k: string) { return [...((state.redis.get(k) as string[] | undefined) ?? [])]; }
    multi() { const m: any = { rpush: () => m, pexpire: () => m, lrange: () => m, del: () => m, exec: async () => [] }; return m; }
  }
  return { state, client, FakeRedis };
});

const alerts = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock('../lib/alerts.js', async (orig) => ({ ...(await orig<typeof import('../lib/alerts.js')>()), alertAdmin: vi.fn(async (...a: unknown[]) => { alerts.calls.push(a); return 'sent'; }) }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => h.client }));
vi.mock('ioredis', () => ({ Redis: h.FakeRedis }));
vi.mock('bullmq', () => ({
  Queue: class { add = vi.fn(async () => undefined); getJobCounts = vi.fn(async () => ({ waiting: 0, active: 0 })); getJob = vi.fn(async () => undefined); upsertJobScheduler = vi.fn(); },
  Worker: class { on() { return this; } close() { return Promise.resolve(); } },
  DelayedError: class DelayedError extends Error {},
}));
vi.mock('../services/googleSheets.js', () => ({ appendLedgerRows: async () => undefined, connectSheet: async () => true, extractSheetId: (t: string) => (/docs\.google\.com/.test(t) ? 'sheet1' : null), SHEETS_SERVICE_EMAIL: 'sheets@example.com' }));
vi.mock('../services/pdfGenerator.js', async (orig) => {
  const real = await orig<typeof import('../services/pdfGenerator.js')>();
  return { ...real, receiptPdf: vi.fn(async (a: Record<string, unknown>) => { h.state.pdfs.push(a); return Buffer.from('%PDF'); }) };
});
vi.mock('../services/geminiBrain.js', async (orig) => {
  const real = await orig<typeof import('../services/geminiBrain.js')>();
  return { ...real, routeMessage: vi.fn(async (input: { business: { owing?: string[] } }) => { h.state.routeCalls.push(input); return h.state.brain; }) };
});

import { handle } from '../workers/messageWorker.js';


// ───────────── helpers ─────────────
const OWNER = '2348000000001', STAFF = '2348000000002', BID = 'b1';
const NOW = () => new Date().toISOString();

const business = (over: Record<string, unknown> = {}) => ({
  id: BID, name: 'Bareeju Farms', owner_phone: OWNER, subscription_tier: 'growth_15k', tx_logged_this_month: 0, rc_number: null, logo_url: 'none',
  total_value_recovered_ngn: 0, google_sheet_id: null, referral_wallet_ngn: 7777, referral_code: 'UNBAR-TEST', studio_theme: 'clean_minimalist',
  videos_used_this_month: 0, video_credits: 0, created_at: NOW(), trial_ends_at: NOW(), subscription_expires_at: NOW(), pay_details: null, staff_can_record_expenses_and_restock: false,
  ...over,
});
function as(role: 'owner' | 'staff', biz: Record<string, unknown> = {}) {
  const b = business(biz);
  const phone = role === 'owner' ? OWNER : STAFF;
  h.state.tables.business_users = [{ id: role === 'owner' ? 'u-owner' : 'u-staff', business_id: b.id, phone_number: phone, full_name: role === 'owner' ? 'Bareeju' : 'Ngozi', role, is_active: true, businesses: b }];
  return phone;
}
const sessionRow = (phone: string, state = 'IDLE', payload: Record<string, unknown> = {}, lastInbound = NOW()) => ({ phone_number: phone, business_id: BID, current_state: state, pending_payload: payload, last_inbound_at: lastInbound });
/** Put one person mid-conversation. Both people always have a session row (the owner's decides whether the free 24h window is open). */
const session = (state = 'IDLE', payload: Record<string, unknown> = {}, phone = STAFF, ownerLastInbound = NOW()) => {
  const rows = [sessionRow(OWNER, 'IDLE', {}, ownerLastInbound), sessionRow(STAFF)].filter((r) => r.phone_number !== phone);
  h.state.tables.whatsapp_sessions = [...rows, sessionRow(phone, state, payload, phone === OWNER ? ownerLastInbound : NOW())];
};
let seq = 0;
const text = (from: string, body: string) => ({ from, id: `m${++seq}`, type: 'text', timestamp: String(Math.floor(Date.now() / 1000)), text: { body } }) as never;
const tap = (from: string, id: string) => ({ from, id: `m${++seq}`, type: 'interactive', timestamp: String(Math.floor(Date.now() / 1000)), interactive: { type: 'button_reply', button_reply: { id, title: 'x' } } }) as never;
const out = (r: { toPayload(): Record<string, unknown> } | null) => (r ? JSON.stringify(r.toPayload()) : '');
const say = async (from: string, body: string) => out(await handle(text(from, body), null));
const press = async (from: string, id: string) => out(await handle(tap(from, id), null));

/** What the database was asked to do. Identity lookups (who is this, what state are they in) are not "data". */
const IDENTITY = new Set(['business_users', 'whatsapp_sessions']);
const dataTouches = () => h.state.log.filter((e) => (e.k === 'from' && !IDENTITY.has(e.name)) || e.k === 'rpc' || (e.k === 'write' && !IDENTITY.has(e.name)));
const touched = (table: string) => h.state.log.some((e) => e.k === 'from' && e.name === table);
const rpcCalled = (name: string) => h.state.log.some((e) => e.k === 'rpc' && e.name === name);
const writes = (table?: string) => h.state.log.filter((e) => e.k === 'write' && (!table || e.name === table));
const sentTo = (to: string) => h.state.fetches.filter((f) => f.to === to).map((f) => f.body).join('\n');
const brain = (b: Record<string, unknown>) => { h.state.brain = { language: 'english', ...b }; };

const CUSTOMERS = [{ id: 'c1', business_id: BID, name: 'Mama Tunde', phone_number: '2348031234567', outstanding_debt_ngn: 25000, total_spent_ngn: 90000, debt_since: '2026-10-01T00:00:00Z', name_key: 'mama tunde' }];
const PRODUCTS = [{ id: 'p1', business_id: BID, name: 'Lace', name_key: 'lace', sku_code: 'UNB-7K2', stock_qty: 10, cost_price_ngn: 15000, selling_price_ngn: 20000, last_sold_at: '2026-01-01T00:00:00Z' }];

beforeEach(() => {
  h.state.tables = {}; h.state.rpcs = {}; h.state.log = []; h.state.fetches = []; h.state.redis.clear(); h.state.brain = null; h.state.routeCalls = []; h.state.pdfs = [];
  h.state.rpcs = { consume_quota: true, confirm_batch: 1, undo_batch: true, refund_quota: null, ledger_summary: [{ revenue_ngn: '987654', cash_in_ngn: '500000', expenses_ngn: '100000', restock_ngn: '0', debt_collected_ngn: '40000', net_profit_ngn: '777777', tx_count: '3', cogs_ngn: '10', true_gross_ngn: '1', unpriced_revenue_ngn: '0' }] };
  session();
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
    const b = JSON.parse(init.body); h.state.fetches.push({ to: b.to, body: init.body });
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.1' }] }) };
  }));
});



import { announceVideo } from '../workers/videoWorker.js';

// ───────────── the scenarios ─────────────
const refuse = (code: number, message: string) => vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { body: string }) => {
  const b = JSON.parse(init.body); h.state.fetches.push({ to: b.to, body: init.body });
  return { ok: false, status: 400, json: async () => ({ error: { message, code } }) };
}));
const accept = () => vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { body: string }) => {
  const b = JSON.parse(init.body); h.state.fetches.push({ to: b.to, body: init.body });
  return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.1' }] }) };
}));
const VIDEO = { id: 'v1', business_id: BID, status: 'completed', final_video_url: 'b1/v1.mp4', product_id: 'p1', credit_funded: true, voice_language: 'en-NG' };
const held = () => JSON.parse((h.state.redis.get(`heldvideo:${OWNER}`) as string | undefined) ?? '[]') as { id: string; tries: number }[];
const lateCount = () => (sentTo(OWNER).match(/Sorry for the wait/g) ?? []).length;
const announce = async () => {
  const b = business();
  await announceVideo({ videoId: 'v1', phone: OWNER, business: b as never, product: PRODUCTS[0] as never, row: VIDEO, videoPath: 'b1/v1.mp4', bytes: 2_000_000 });
};
beforeEach(() => { alerts.calls = []; h.state.tables.video_jobs = [VIDEO]; h.state.tables.products = PRODUCTS; as('owner'); session('IDLE', { _at: Date.now() }, OWNER); });

describe('when WhatsApp refuses the finished video', () => {
  it('the alert says WHY, in plain words, with the code, and that the video is kept', async () => {
    refuse(131047, 'Re-engagement message');
    await announce();
    const [kind, title, detail] = alerts.calls.at(-1) as string[];
    expect(kind).toBe('video');
    expect(title).toContain('could not be delivered');
    expect(detail).toMatch(/24-hour chat window/);
    expect(detail).toContain('[window 131047]');
    expect(detail).toMatch(/NOT re-rendered/);
  });
  it('the video is held for them, and the free "fix it" window does NOT start (they never got the video)', async () => {
    refuse(131047, 'Re-engagement message');
    await announce();
    expect(held()).toEqual([{ id: 'v1', tries: 0 }]);
    expect(h.state.redis.has(`vidrecent:${OWNER}`)).toBe(false);
  });
  it('when it IS delivered, nothing is held, nothing is alerted, and the fix window starts', async () => {
    accept();
    await announce();
    expect(held()).toEqual([]);
    expect(alerts.calls).toEqual([]);
    expect(h.state.redis.get(`vidrecent:${OWNER}`)).toBe('v1');
  });
  it('a different reason is named too (a bad number is not blamed on the 24-hour window)', async () => {
    refuse(131026, 'Message Undeliverable');
    await announce();
    expect((alerts.calls.at(-1) as string[])[2]).toMatch(/could not deliver to this number.*\[undeliverable 131026\]/s);
  });
});

describe('the next time they message, the held video arrives', () => {
  it('they say Hi: the video comes first (with an apology and the Fix button), then the normal reply; the video is not charged or rendered again', async () => {
    refuse(131047, 'Re-engagement message');
    await announce();
    accept(); h.state.fetches = [];
    const reply = await say(OWNER, 'Hi');
    const video = sentTo(OWNER);
    expect(video).toContain('Sorry for the wait');
    expect(video).toContain('Lace');                                    // the product the video is for
    expect(video).toContain('VFIX:v1');
    expect(reply).toContain('Hello');                                  // the answer to "Hi" still comes
    expect(held()).toEqual([]);
    expect(h.state.redis.get(`vidrecent:${OWNER}`)).toBe('v1');        // NOW the free fix window starts
    expect(rpcCalled('consume_quota')).toBe(false);                    // nothing was charged
  });
  it('it is handed over once only: the second message gets no second copy', async () => {
    refuse(131047, 'x'); await announce(); accept(); h.state.fetches = [];
    await say(OWNER, 'Hi'); await say(OWNER, 'Hello');
    expect(lateCount()).toBe(1);
  });
  it('if it fails again it stays held with a higher count; after 3 failures it is dropped and the admin is told once', async () => {
    refuse(131047, 'x'); await announce();
    for (const expected of [1, 2]) { await say(OWNER, 'Hi'); expect(held()).toEqual([{ id: 'v1', tries: expected }]); }
    alerts.calls = [];
    await say(OWNER, 'Hi');
    expect(held()).toEqual([]);
    expect((alerts.calls.at(-1) as string[])[1]).toContain('Gave up delivering a held video');
  });
  it('a video that was cancelled and refunded in the meantime is NOT delivered', async () => {
    refuse(131047, 'x'); await announce();
    h.state.tables.video_jobs = [{ ...VIDEO, status: 'failed' }];
    accept(); h.state.fetches = [];
    await say(OWNER, 'Hi');
    expect(lateCount()).toBe(0); expect(held()).toEqual([]);
  });
  it("another shop's video is never delivered to this person", async () => {
    refuse(131047, 'x'); await announce();
    h.state.tables.video_jobs = [{ ...VIDEO, business_id: 'someone-else' }];
    accept(); h.state.fetches = [];
    await say(OWNER, 'Hi');
    expect(lateCount()).toBe(0);
  });
  it('someone with nothing held is unaffected: no extra messages, no errors', async () => {
    accept(); h.state.fetches = [];
    expect(await say(OWNER, 'Hi')).toContain('Hello');
    expect(lateCount()).toBe(0);
  });
});
