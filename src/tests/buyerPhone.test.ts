/** CATCH-UP SLICE 3: name every line quickly ("1 Ada, 2 Femi, 3 Femi"), proven through the REAL router (harness copied from receiptsAfterBuyer.test.ts). */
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

import { handle, sendReplySafely } from '../workers/messageWorker.js';
import { reply } from '../services/whatsapp.js';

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


import { createPendingBatch } from '../db/supabase.js';

const MIN = 60_000; const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
type Tx = Record<string, unknown>;
const sale = (n: number, over: Tx = {}): Tx => ({
  id: `t${n}`, business_id: BID, batch_id: 'b1', tx_type: 'sale', status: 'confirmed', customer_id: null, customers: null, description: `${n} × Honey`, quantity: n, unit_price_ngn: 7000,
  total_amount_ngn: 7000 * n, amount_paid_ngn: 7000 * n, payment_method: 'cash', transaction_date: ago(60 * MIN), confirmed_at: ago(9 * MIN), receipt_pdf_url: null,
  source_channel: 'whatsapp_text', logged_by_user_id: 'u-owner', product_id: 'p1', ...over,
});
const six = (): Tx[] => [1, 2, 3, 4, 5, 6].map((n) => sale(n));
const seed = (rows: Tx[] = six()) => {
  as('owner', { logo_url: 'none' }); session('IDLE', {}, OWNER); h.state.tables.transactions = rows;
  h.state.tables.customers = [['c-ada', 'Ada'], ['c-femi', 'Femi'], ['c-segun', 'Segun Obanla']].map(([id, name]) => ({ id, business_id: BID, name, name_key: name!.toLowerCase() }));
  h.state.rpcs.attach_sale_buyers = { ok: true, rows: [{ id: 'x', customer_id: 'c-ada', quantity: 1, total: 1, paid: 1 }] };
};
const waiting = () => session('AWAITING_BUYER', { batch_id: 'b1' }, OWNER);
const attaches = () => h.state.log.filter((e) => e.k === 'rpc' && e.name === 'attach_sale_buyers').map((e) => e.args as { p_tx_id: string; p_parts: { customer_id: string; quantity: number }[] });
const btns = (r: string) => [...r.matchAll(/"id":"([^"]+)","title":"([^"]+)"/g)].map((m) => ({ id: m[1]!, title: m[2]! }));
const sessionStates = () => writes('whatsapp_sessions').map((w) => JSON.stringify(w.args));
import { extractPhones } from '../lib/buyerPhone.js';

describe('a phone number typed with the buyer', () => {
  const pairs = (t: string) => { const r = extractPhones(t); return { clean: r.clean, pairs: r.pairs.map((p) => `${p.name}=${p.phone}`) }; };
  it('lifts the number out and pairs it with its buyer, in the ways people write it', () => {
    expect(pairs('Segun Obanla 08031234567')).toEqual({ clean: 'Segun Obanla', pairs: ['Segun Obanla=2348031234567'] });
    expect(pairs('Segun Obanla (0803 123 4567)')).toEqual({ clean: 'Segun Obanla', pairs: ['Segun Obanla=2348031234567'] });
    expect(pairs('Ada phone: +234 803 123 4567')).toEqual({ clean: 'Ada', pairs: ['Ada=2348031234567'] });
    expect(pairs('08031234567 Ada')).toEqual({ clean: 'Ada', pairs: ['Ada=2348031234567'] });
    expect(pairs('for Ada 8031234567')).toEqual({ clean: 'for Ada', pairs: ['Ada=2348031234567'] });
  });
  it('one number per buyer in a list or a split', () => {
    expect(pairs('1 Ada 08031234567, 2 Femi 08051234567')).toEqual({ clean: '1 Ada, 2 Femi', pairs: ['Ada=2348031234567', 'Femi=2348051234567'] });
    expect(pairs('3 Segun 08031234567, 2 Femi')).toEqual({ clean: '3 Segun, 2 Femi', pairs: ['Segun=2348031234567'] });
    expect(pairs('Ada 08031234567\nFemi 08051234567').pairs).toEqual(['Ada=2348031234567', 'Femi=2348051234567']);
  });
  it('never mistakes a quantity, a price or an ordinary name for a phone number', () => {
    for (const t of ['Segun Obanla', '3 Segun, 2 Femi', '1-5 Ada', 'Ada 50000', 'Ada 14,000', 'Mrs Olanrewaju', '2 bottles Femi', '1 Ada, 2 Femi, 3 Femi']) {
      const r = extractPhones(t); expect(r.pairs, t).toEqual([]); expect(r.unnamed, t).toEqual([]); expect(r.clean, t).toBe(t);
    }
  });
  it('a number with no name beside it is reported, not guessed', () => {
    const r = extractPhones('08031234567'); expect(r.pairs).toEqual([]); expect(r.unnamed).toEqual(['2348031234567']); expect(r.clean).toBe('');
  });
});

describe('naming the buyer with a number, in the chat', () => {
  const custWrites = () => writes('customers').filter((w) => w.op === 'update').map((w) => w.args as { phone_number?: string });
  it('"Segun Obanla 08031234567" names the buyer AND saves the number', async () => {
    seed(); waiting();
    const r = await say(OWNER, '1 Ada 08031234567, 2 Femi 08051234567, 3 Femi');
    expect(attaches().map((a) => a.p_parts[0]!.customer_id)).toEqual(['c-ada', 'c-femi', 'c-femi']);
    expect(custWrites().map((w) => w.phone_number)).toEqual(['2348031234567', '2348051234567']);
    expect(r).toMatch(/Saved Ada's number/); expect(r).toMatch(/Saved Femi's number/);
  });
  it('one buyer for one sale: name plus number', async () => {
    seed([sale(1)]); waiting();
    const r = await say(OWNER, 'Segun Obanla 0803 123 4567');
    expect(attaches()).toHaveLength(1); expect(attaches()[0]!.p_parts[0]!.customer_id).toBe('c-segun');
    expect(custWrites().map((w) => w.phone_number)).toEqual(['2348031234567']); expect(r).toMatch(/Saved Segun Obanla's number/);
  });
  it('a number the customer already has is NOT overwritten; the owner is told how to change it', async () => {
    seed([sale(1)]); waiting();
    h.state.tables.customers = [{ id: 'c-ada', business_id: BID, name: 'Ada', name_key: 'ada', phone_number: '2348099999999' }];
    const r = await say(OWNER, 'Ada 08031234567');
    expect(custWrites()).toEqual([]); expect(r).toMatch(/already has a different number/); expect(r).toMatch(/Ada's number is 2348031234567/);
  });
  it('a number alone asks for the name and changes nothing', async () => {
    seed([sale(1)]); waiting();
    const r = await say(OWNER, '08031234567');
    expect(r).toMatch(/need the buyer's \*name\*/); expect(attaches()).toHaveLength(0); expect(custWrites()).toEqual([]);
  });
  it('names without numbers work exactly as before', async () => {
    seed([sale(1)]); waiting();
    await say(OWNER, 'Ada');
    expect(attaches()).toHaveLength(1); expect(custWrites()).toEqual([]);
  });
});
