/** CATCH-UP SLICE 1: DATES. Naming the day in a message, DATE / the 📅 button on the waiting card, and keeping the day through Edit, proven through the REAL router (harness copied from priceWarningRouter.test.ts). */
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
    queued: [] as { name: string; data: Record<string, unknown>; opts: Record<string, unknown> }[],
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
  Queue: class { add = vi.fn(async (name: string, data: Record<string, unknown>, opts: Record<string, unknown>) => { h.state.queued.push({ name, data, opts }); }); getJobCounts = vi.fn(async () => ({ waiting: 0, active: 0 })); getJob = vi.fn(async () => undefined); upsertJobScheduler = vi.fn(); },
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
  h.state.tables = {}; h.state.rpcs = {}; h.state.log = []; h.state.fetches = []; h.state.redis.clear(); h.state.brain = null; h.state.routeCalls = []; h.state.pdfs = []; h.state.queued = [];
  h.state.rpcs = { consume_quota: true, confirm_batch: 1, undo_batch: true, refund_quota: null, ledger_summary: [{ revenue_ngn: '987654', cash_in_ngn: '500000', expenses_ngn: '100000', restock_ngn: '0', debt_collected_ngn: '40000', net_profit_ngn: '777777', tx_count: '3', cogs_ngn: '10', true_gross_ngn: '1', unpriced_revenue_ngn: '0' }] };
  session();
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
    const b = JSON.parse(init.body); h.state.fetches.push({ to: b.to, body: init.body });
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.1' }] }) };
  }));
});





import { noteVideoDelivered } from '../lib/videoFix.js';

const buttons = (r: string) => [...r.matchAll(/"id":"([^"]+)"/g)].map((m) => m[1]!);
const voice = (from: string) => ({ from, id: `m${++seq}`, type: 'audio', timestamp: String(Math.floor(Date.now() / 1000)), audio: { id: 'a1', mime_type: 'audio/ogg' } }) as never;
const JOB = (over: Record<string, unknown> = {}) => ({ id: 'v1', business_id: BID, product_id: 'p-oyin', status: 'completed', raw_image_urls: ['b1/1.jpg'], credit_funded: false, created_at: '2026-12-03T10:00:00Z', ...over });
const seed = (job: Record<string, unknown> = {}) => {
  h.state.tables.video_jobs = [JOB(job)];
  h.state.tables.products = [{ id: 'p-oyin', business_id: BID, name: 'Oyin Ado 500ml', name_key: 'oyin ado 500ml', sku_code: 'UNB-1', selling_price_ngn: 11000, cost_price_ngn: 0, stock_qty: 0 }];
};
const productRenames = () => writes('products').filter((w) => w.op === 'update' && (w.args as { name?: string }).name).map((w) => (w.args as { name: string }).name);
const jobUpdates = () => writes('video_jobs').filter((w) => w.op === 'update').map((w) => w.args as Record<string, unknown>);
const charged = () => rpcCalled('consume_quota') || rpcCalled('consume_video_credit');

describe('fixing a video that got the product wrong', () => {
  it('FIX VIDEO with the right name remakes it from the same photos: free, renamed, queued as a redo', async () => {
    as('owner'); session('IDLE', {}, OWNER); seed();
    const r = await say(OWNER, 'FIX VIDEO Premium Honey 500ml');
    expect(r).toMatch(/Remaking your video as \*Premium Honey 500ml\*/); expect(r).toMatch(/Free: no video used/);
    expect(h.state.queued).toHaveLength(1);
    expect(h.state.queued[0]!.data).toMatchObject({ videoId: 'v1', businessId: BID, redo: true, about: null });
    expect(h.state.queued[0]!.opts.jobId).toBe('video-v1-fix1');
    expect(productRenames()).toEqual(['Premium Honey 500ml']);        // it was named wrong, so the product is renamed (not duplicated)
    expect(jobUpdates().some((u) => u.status === 'queued')).toBe(true);
    expect(charged()).toBe(false);                                     // nothing taken from the plan or credits
  });
  it('"Real photos" (button or typed): remakes it from the ORIGINAL photos, free, same name, and it uses up one of the two free fixes', async () => {
    as('owner'); session('IDLE', {}, OWNER); seed();
    const r = await press(OWNER, 'VREAL:v1');
    expect(r).toMatch(/own photos/); expect(r).toMatch(/Free: no video used/);
    expect(h.state.queued[0]!.data).toMatchObject({ videoId: 'v1', redo: true, realPhotos: true });
    expect(h.state.queued[0]!.opts.jobId).toBe('video-v1-fix1');
    expect(productRenames()).toEqual([]);                              // the name is untouched
    expect(charged()).toBe(false);
    h.state.queued.length = 0; session('IDLE', {}, OWNER);
    expect(await say(OWNER, 'REAL PHOTOS')).toMatch(/own photos/);
    expect(h.state.queued[0]!.data).toMatchObject({ realPhotos: true });
    h.state.queued.length = 0; session('IDLE', {}, OWNER);
    expect(await say(OWNER, 'use my photos')).toMatch(/already fixed that video 2 times/);   // the free fixes are used up
    expect(h.state.queued).toHaveLength(0);
  });
  it('tap "Fix this video", then type the name and what it is: the words about it go to the script writer', async () => {
    as('owner'); session('IDLE', {}, OWNER); seed();
    expect(await press(OWNER, 'VFIX:v1')).toMatch(/What is it really called/);
    const r = await say(OWNER, 'Premium Honey 500ml, pure honey from Ado');
    expect(r).toMatch(/Remaking your video as \*Premium Honey 500ml\*/);
    expect(h.state.queued[0]!.data).toMatchObject({ redo: true, about: 'pure honey from Ado' });
    expect(charged()).toBe(false);
  });
  it('"It is Premium Honey not skin care", typed right after a video arrived, fixes it (what really happened)', async () => {
    as('owner'); session('IDLE', {}, OWNER); seed(); await noteVideoDelivered(OWNER, 'v1');
    const r = await say(OWNER, 'It is Premium Honey not skin care');
    expect(r).toMatch(/Remaking your video as \*Premium Honey\*/);
    expect(h.state.queued[0]!.data).toMatchObject({ redo: true, about: null });
    expect(h.state.routeCalls).toHaveLength(0);                        // it never reached the stock-entry AI
  });
  it('the same words with no recent video are NOT a video fix (they could be anything)', async () => {
    as('owner'); session('IDLE', {}, OWNER); seed(); brain({ intent: 'ACKNOWLEDGE' });
    await say(OWNER, 'It is Premium Honey not skin care');
    expect(h.state.queued).toHaveLength(0); expect(h.state.routeCalls).toHaveLength(1);
  });
  it('"wrong" after a video asks for the right name; typing the name then fixes it', async () => {
    as('owner'); session('IDLE', {}, OWNER); seed(); await noteVideoDelivered(OWNER, 'v1');
    expect(await say(OWNER, 'wrong product')).toMatch(/What is it really called/);
    expect(await say(OWNER, 'Premium Honey')).toMatch(/Remaking your video as \*Premium Honey\*/);
  });
  it('free fixes run out after two; then it says a new video is needed', async () => {
    as('owner'); session('IDLE', {}, OWNER); seed();
    await say(OWNER, 'FIX VIDEO Honey A'); await say(OWNER, 'FIX VIDEO Honey B');
    expect(await say(OWNER, 'FIX VIDEO Honey C')).toMatch(/already fixed that video 2 times/);
    expect(h.state.queued).toHaveLength(2);
  });
  it('a video still being made, or one that failed, is not remade', async () => {
    as('owner'); session('IDLE', {}, OWNER); seed({ status: 'processing' });
    expect(await say(OWNER, 'FIX VIDEO Honey')).toMatch(/still being made/);
    seed({ status: 'failed' });
    expect(await say(OWNER, 'FIX VIDEO Honey')).toMatch(/did not finish/);
    expect(h.state.queued).toHaveLength(0);
  });
  it('while waiting for the name: "Hi" is not a name, a sale is still a sale, and a voice note is asked to be typed', async () => {
    as('owner'); session('IDLE', {}, OWNER); seed(); brain({ intent: 'ACKNOWLEDGE' });
    await press(OWNER, 'VFIX:v1');
    expect(await say(OWNER, '5000')).toMatch(/could not use that as a name/);
    await say(OWNER, 'Hi');                                             // a greeting is a greeting
    expect(h.state.queued).toHaveLength(0);
    await say(OWNER, 'sold 2 lace 50k');
    expect(h.state.routeCalls).toHaveLength(1);                        // the sale went to the normal path
    expect(out(await handle(voice(OWNER), null))).toMatch(/Please \*type\* the right product name/);
    expect(h.state.routeCalls).toHaveLength(1);                        // the voice note was not sent to the AI
    expect(h.state.queued).toHaveLength(0);
  });
  it('"never mind" while waiting cancels the fix instead of becoming a product name', async () => {
    as('owner'); session('IDLE', {}, OWNER); seed();
    await press(OWNER, 'VFIX:v1');
    expect(await say(OWNER, 'never mind')).toMatch(/left your video as it is/);
    await say(OWNER, 'Premium Honey').catch(() => undefined);           // no longer waiting, so this is not a fix
    expect(h.state.queued).toHaveLength(0);
  });
  it('mid-way through another step (video details pending), a typed word is for that step, not a fix', async () => {
    as('owner'); session('AWAITING_VIDEO_DETAILS', { image_paths: ['a.jpg'] }, OWNER); seed(); await noteVideoDelivered(OWNER, 'v1');
    await say(OWNER, 'it is Ankara gown 15k').catch(() => undefined);
    expect(h.state.queued.some((q) => q.data.redo)).toBe(false);
  });
  it('someone else\'s video is never touched: only this shop\'s latest video is looked up', async () => {
    as('owner'); session('IDLE', {}, OWNER); h.state.tables.video_jobs = [JOB({ business_id: 'other-shop' })];
    expect(await say(OWNER, 'FIX VIDEO Honey')).toMatch(/do not have a video of yours to fix/);
    expect(h.state.queued).toHaveLength(0);
  });
});
