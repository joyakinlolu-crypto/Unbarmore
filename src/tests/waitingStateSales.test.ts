/**
* SALE TYPED WHILE THE BOT WAITS FOR VIDEO/FLYER DETAILS, proven through the REAL router (copied harness: staffPermissions.test.ts)
 * (the original header follows) proven through the REAL router (`handle`) and the REAL flows, with a recording fake of the database.
 * Nothing here checks "does can() return X"; each test sends a WhatsApp message or button tap as a staff member or an owner and checks
 *   1. what came back,
 *   2. that no data was read or changed when staff were refused (the fake database records every table, RPC and write),
 *   3. what the owner was told.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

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


// ═════════════════ the bug from the owner's phone: photos sent, then "Sold 5 cases of 250ml honey at 7k each" ═════════════════
const SALE = 'Sold 5 cases of 250ml honey at 7k each';
const trialOutOfVideos = () => as('owner', { subscription_tier: 'trial', videos_used_this_month: 2, video_credits: 0 });
const waitingForVideo = () => session('AWAITING_VIDEO_DETAILS', { image_paths: ['raw/2348000000001/honey.jpg'], _at: Date.now() }, OWNER);
const sessionStatesWritten = () => writes('whatsapp_sessions').map((w) => (w.args as { current_state?: string }).current_state);
const honeyProduct = () => { h.state.tables.products = [{ id: 'p-honey', business_id: BID, sku_code: 'UNB-HNY', name: 'Honey 250ml', name_key: 'honey 250ml', cost_price_ngn: 0, previous_cost_price_ngn: null, selling_price_ngn: 7000, stock_qty: 0 }]; h.state.tables.video_jobs = [{ id: 'vj1', business_id: BID }]; };
const startedAVideo = () => rpcCalled('consume_quota') || rpcCalled('consume_video_credit') || writes('video_jobs').length > 0;

describe('a sale typed while the bot waits for video details is a SALE', () => {
  it('the exact message: no video, no upsell; it is handed to the sales logger and the half-finished video step is dropped', async () => {
    trialOutOfVideos(); waitingForVideo();
    brain({ intent: 'LOG_TRANSACTION', transactions: [{ type: 'sale', item: 'honey 250ml', quantity: 5, unit_price_ngn: 7000, total_ngn: 35000, amount_paid_ngn: 35000, payment_method: 'cash', customer_name: null }] });
    const reply = await say(OWNER, SALE);
    expect(reply).not.toMatch(/free trial videos|extra videos|Get extra|video/i);       // the bug: a video-allowance upsell
    expect(startedAVideo()).toBe(false);
    expect(h.state.routeCalls).toHaveLength(1);                                         // it reached the normal brain, like any sale message
    expect(sessionStatesWritten()).toContain('IDLE');
    expect(sessionStatesWritten()).not.toContain('AWAITING_VIDEO_DETAILS');
  });

  it('same message with NO waiting state (control): still goes to the sales logger', async () => {
    trialOutOfVideos(); session('IDLE', {}, OWNER);
    brain({ intent: 'LOG_TRANSACTION', transactions: [{ type: 'sale', item: 'honey 250ml', quantity: 5, unit_price_ngn: 7000, total_ngn: 35000, amount_paid_ngn: 35000, payment_method: 'cash', customer_name: null }] });
    await say(OWNER, SALE);
    expect(h.state.routeCalls).toHaveLength(1);
  });

  it.each([
    'sold 2 bags rice 30k cash', 'I bought fuel 5k', 'paid 5k for fuel', 'spent 2k on transport', 'Mama Tunde paid 5k', 'I don sell 5 bag rice 30k',
  ])('also for: %s', async (t) => {
    trialOutOfVideos(); waitingForVideo(); brain({ intent: 'LOG_TRANSACTION', transactions: [] });
    const reply = await say(OWNER, t);
    expect(reply).not.toMatch(/free trial videos|Get extra/i); expect(startedAVideo()).toBe(false); expect(h.state.routeCalls).toHaveLength(1);
  });

  it('a REAL video caption in the same state still starts the video (the fix must not steal captions)', async () => {
    as('owner', { subscription_tier: 'growth_15k', videos_used_this_month: 0 }); waitingForVideo(); honeyProduct();
    h.state.rpcs.consume_video_credit = true;
    await say(OWNER, 'Honey 250ml, 7k');
    expect(h.state.routeCalls).toHaveLength(0);                                         // not sent to the sales brain
    expect(startedAVideo()).toBe(true);                                                 // the video flow ran
  });

  it('a real caption when the allowance is used up still gets the upsell: that message is right THERE, wrong only for a sale', async () => {
    trialOutOfVideos(); waitingForVideo(); honeyProduct(); h.state.rpcs.consume_quota = false;     // the allowance counter refuses
    expect(await say(OWNER, 'Honey 250ml, 7k')).toMatch(/free trial videos/);
  });

  it('the same protection applies while waiting for flyer details', async () => {
    trialOutOfVideos(); session('AWAITING_FLYER_INFO', { path: 'raw/x.jpg', _at: Date.now() }, OWNER); brain({ intent: 'LOG_TRANSACTION', transactions: [] });
    const reply = await say(OWNER, 'sold 2 bags rice 30k cash');
    expect(reply).not.toMatch(/product name|flyer/i); expect(h.state.routeCalls).toHaveLength(1); expect(sessionStatesWritten()).toContain('IDLE');
  });
});
