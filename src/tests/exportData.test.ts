/** CATCH-UP SLICE 1: DATES. Naming the day in a message, DATE / the 📅 button on the waiting card, and keeping the day through Edit, proven through the REAL router (harness copied from priceWarningRouter.test.ts). */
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




// Monday 7 Dec 2026, 21:30 in Lagos: the owner is at home, recording the day's (and yesterday's) sales.
const TONIGHT = new Date('2026-12-07T20:30:00Z');
const SUNDAY_NOON = '2026-12-06T11:00:00.000Z';
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(TONIGHT);
  // the fake database answers "find this customer / product" with whatever is seeded, so the new entries can be built
  h.state.tables.customers = [{ id: 'c-ada', business_id: BID, name: 'Ada', name_key: 'ada' }];
  h.state.tables.products = [{ id: 'p-honey', business_id: BID, name: 'Honey', name_key: 'honey', sku_code: 'UNB-HNY', cost_price_ngn: 0, selling_price_ngn: 7000, stock_qty: 50 }];
});
afterEach(() => { vi.useRealTimers(); });

const buttons = (r: string) => [...r.matchAll(/"id":"([^"]+)"/g)].map((m) => m[1]!);
const sale = (qty: number, unit: number, who: string | null, item = 'Honey') => ({ type: 'sale', item_name: item, quantity: qty, unit_price_ngn: unit, amount_ngn: qty * unit, amount_paid_ngn: qty * unit, payment_method: 'cash', customer_name: who });
const insertedDates = () => writes('transactions').filter((w) => w.op === 'insert').flatMap((w) => (w.args as { transaction_date?: string }[]).map((r) => r.transaction_date));
const dateUpdates = () => writes('transactions').filter((w) => w.op === 'update' && (w.args as { transaction_date?: string }).transaction_date);
const pendingRow = (over: Record<string, unknown> = {}) => ({
  id: 'p-1', business_id: BID, batch_id: 'b-pend', logged_by_user_id: 'u-owner', tx_type: 'sale', status: 'pending_confirm', description: '2 × Honey', category: 'Sales',
  quantity: 2, unit_price_ngn: 7000, total_amount_ngn: 14000, amount_paid_ngn: 14000, balance_due_ngn: 0, payment_method: 'cash', customer_id: 'c-ada', customers: { name: 'Ada' },
  source_channel: 'whatsapp_text', transaction_date: TONIGHT.toISOString(), created_at: TONIGHT.toISOString(), confirmed_at: null, ...over,
});
const brainSaw = () => (h.state.routeCalls[0] as unknown as { text?: string } | undefined)?.text;

import { toCsv, csvCell } from '../lib/csv.js';
import { exportRows, HEADER } from '../flows/exportData.js';

const trow = (over: Record<string, unknown> = {}) => ({
  transaction_date: '2026-12-06T11:00:00.000Z', tx_type: 'sale', description: '2 × Honey', quantity: 2, unit_price_ngn: 7000, total_amount_ngn: 14000, amount_paid_ngn: 10000, balance_due_ngn: 4000,
  payment_method: 'cash', customers: { name: 'Ada', phone_number: '2348031234567' }, business_users: { full_name: 'Bareeju' }, status: 'confirmed', business_id: BID, ...over,
});

describe('the CSV file', () => {
  it('opens cleanly in Excel: BOM, CRLF, quotes and commas escaped', () => {
    const s = toCsv(['a', 'b'], [['x, y', 'say "hi"'], ['line\nbreak', 5]]).toString('utf8');
    expect(s.charCodeAt(0)).toBe(0xfeff); expect(s).toBe('﻿a,b\r\n"x, y","say ""hi"""\r\n"line\nbreak",5\r\n');
  });
  it('a name that looks like a formula can never run as one, but real numbers stay numbers', () => {
    for (const v of ['=HYPERLINK("http://evil")', '+234', '-5 off', '@SUM(A1)', '\tx']) expect(csvCell(v), v).toMatch(/^"?'/);
    expect(csvCell(-5000)).toBe('-5000'); expect(csvCell(null)).toBe(''); expect(csvCell('Ada')).toBe('Ada');
  });
  it('one row per entry, with the day in Lagos time, what is still owed, and who entered it', () => {
    const [r] = exportRows([trow() as never]);
    expect(HEADER).toHaveLength(r!.length);
    expect(r).toEqual(['2026-12-06', 'Sale', '2 × Honey', 'Ada', '2348031234567', 2, 7000, 14000, 10000, 4000, 'cash', 'Bareeju', '']);
    expect(exportRows([trow({ tx_type: 'debt_repayment', balance_due_ngn: -4000 }) as never])[0]![1]).toBe('Debt payment');
    expect(exportRows([trow({ balance_due_ngn: -4000 }) as never])[0]![9]).toBe(0);
  });
});

describe('asking for your records', () => {
  const asks = async (msg: string) => { h.state.log = []; return say(OWNER, msg); };
  it('the owner gets one file and a plain line saying how many entries', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    h.state.tables.transactions = [trow(), trow({ tx_type: 'expense', customers: null })];
    const r = await asks('EXPORT');
    expect(r).toMatch(/"type":"document"/); expect(r).toMatch(/Unbarmore-all-2026-12-07\.csv/); expect(r).toMatch(/2 entries \(1 sales\)/);
    expect(h.state.routeCalls).toHaveLength(0);                                 // no AI involved
  });
  it('the ways people ask, in their own words, all reach it; month and week are honoured', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    h.state.tables.transactions = [trow()];
    for (const m of ['export', 'Export my data', 'download my records', 'send me my records', 'backup', 'give me my sales', 'export csv', 'send me my data for the month', 'export week']) {
      expect(await asks(m), m).toMatch(/"type":"document"/);
    }
    expect(await asks('export month')).toMatch(/Unbarmore-month-/); expect(await asks('export week')).toMatch(/Unbarmore-week-/);
  });
  it('sentences that only mention the words are NOT an export', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    h.state.tables.transactions = [trow()];
    brain({ intent: 'QUERY_BUSINESS', query: { kind: 'profit', period: 'today' } });
    for (const m of ['I want to export 50 bags of rice', 'send me my money', 'give me the price of honey', 'download the app']) { h.state.routeCalls = []; expect(await asks(m), m).not.toMatch(/"type":"document"/); }
  });
  it('nothing recorded yet: says so, sends no file', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    h.state.tables.transactions = [];
    const r = await asks('EXPORT'); expect(r).toMatch(/nothing recorded/i); expect(r).not.toMatch(/"type":"document"/);
  });
  it('staff are refused and nothing is read', async () => {
    as('staff', { subscription_tier: 'growth_15k' }); session('IDLE', {}, STAFF);
    h.state.tables.transactions = [trow()];
    h.state.log = [];
    const r = await say(STAFF, 'EXPORT'); expect(r).not.toMatch(/"type":"document"/); expect(r).toMatch(/owner/i);
    expect(touched('transactions')).toBe(false);
  });
  it("only this shop's confirmed entries are in the file", async () => {
    as('owner'); session('IDLE', {}, OWNER);
    h.state.tables.transactions = [trow(), trow({ business_id: 'other-shop' }), trow({ status: 'undone' }), trow({ status: 'pending_confirm' })];
    expect(await asks('EXPORT')).toMatch(/1 entries \(1 sales\)/);
  });
});
