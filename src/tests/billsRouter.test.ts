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
    photo: null as unknown, photoError: false, photoCalls: 0,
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
  return { ...real, routeMessage: vi.fn(async (input: { business: { owing?: string[] } }) => { h.state.routeCalls.push(input); return h.state.brain; }), readListPhoto: vi.fn(async () => { h.state.photoCalls++; if (h.state.photoError) throw new Error('boom'); return h.state.photo; }) };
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
  delete process.env.CATALOGUE_REVIEW_FOR;
  h.state.tables = {}; h.state.rpcs = {}; h.state.log = []; h.state.fetches = []; h.state.redis.clear(); h.state.brain = null; h.state.routeCalls = []; h.state.pdfs = []; h.state.photo = null; h.state.photoError = false; h.state.photoCalls = 0;
  h.state.rpcs = { consume_quota: true, confirm_batch: 1, undo_batch: true, refund_quota: null, ledger_summary: [{ revenue_ngn: '987654', cash_in_ngn: '500000', expenses_ngn: '100000', restock_ngn: '0', debt_collected_ngn: '40000', net_profit_ngn: '777777', tx_count: '3', cogs_ngn: '10', true_gross_ngn: '1', unpriced_revenue_ngn: '0' }] };
  session();
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
    const b = JSON.parse(init.body); h.state.fetches.push({ to: b.to, body: init.body });
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.1' }] }) };
  }));
});





const buttons = (r: string) => [...r.matchAll(/"id":"([^"]+)"/g)].map((m) => m[1]!);
const rpcArgs = (name: string) => h.state.log.filter((e) => e.k === 'rpc' && e.name === name).map((e) => e.args as Record<string, unknown>);
const pic = (from: string, caption?: string, id = 'media-1') => ({ from, id: `m${++seq}`, type: 'image', timestamp: String(Math.floor(Date.now() / 1000)), image: { id, mime_type: 'image/jpeg', ...(caption ? { caption } : {}) } }) as never;
function servePhoto() {
  const sent = (globalThis.fetch as unknown as (u: string, i: unknown) => Promise<unknown>);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body?: string }) => {
    if (url.startsWith('https://files.example/')) return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer };
    if (/\/media-1$/.test(url)) return { ok: true, status: 200, json: async () => ({ url: 'https://files.example/media-1', mime_type: 'image/jpeg', file_size: 4 }) };
    return sent(url, init);
  }));
}
const customersPhoto = (rows: Record<string, string>[] = [{ name: 'Mama Tunde', phone: '0803 123 4567' }, { name: 'Femi Bello', phone: '08051234567' }, { name: 'Kalu' }]) => { h.state.photo = { kind: 'customers', rows }; };
const pendingOf = (tk: string) => JSON.parse(String(h.state.redis.get(`pending:${OWNER}:${tk}`)));

describe('MY BILLS through the real router', () => {
  it('ADD BILL shows the card, Confirm saves one row, and it never reaches the AI router or the ledger', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    const r = await say(OWNER, 'ADD BILL Shop rent 600k yearly 1 March');
    expect(r).toMatch(/Save this bill\?/); expect(buttons(r).map((b) => b.split(':')[0])).toEqual(['BILLOK', 'BILLNO']);
    expect(writes('recurring_bills')).toHaveLength(0);
    const done = await press(OWNER, buttons(r)[0]!);
    expect(done).toMatch(/Shop rent.*saved/);
    const w = writes('recurring_bills');
    expect(w).toHaveLength(1); expect(w[0]!.op).toBe('insert');
    expect(JSON.stringify(w[0]!.args)).toMatch(/"frequency":"yearly"/); expect(JSON.stringify(w[0]!.args)).toMatch(/"expected_amount_ngn":600000/);
    expect(h.state.routeCalls).toHaveLength(0);
    expect(writes('transactions')).toHaveLength(0); expect(rpcCalled('confirm_batch')).toBe(false); expect(rpcCalled('ledger_summary')).toBe(false);
  });
  it('MY BILLS answers, and other commands that start with similar words are not taken over', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    expect(await say(OWNER, 'my bills')).toMatch(/money you pay again and again/);
    brain({ intent: 'UNCLEAR', clarification_needed: 'what?' });
    await say(OWNER, 'the bill for Mama Tunde is 5000'); await say(OWNER, 'I paid the light bill 5000');
    expect(h.state.routeCalls.length).toBe(2);                                 // both still go to the normal AI router, exactly as before
  });
  it('staff are refused every bill command and button, and nothing is touched', async () => {
    as('staff'); session('IDLE', {}, STAFF);
    for (const c of ['MY BILLS', 'ADD BILL Shop rent 600k yearly 1 March', 'EDIT BILL rent 700k', 'PAUSE BILL rent', 'STOP BILL rent']) expect(await say(STAFF, c), c).toMatch(/for the business owner/);
    expect(await press(STAFF, 'BILLOK:abcd1234')).toMatch(/for the business owner/);
    expect(dataTouches().filter((e) => e.name === 'recurring_bills')).toHaveLength(0);
  });
  it('the new typed commands are routed, not sent to the AI, and answer for an owner with no bills yet', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    expect(await say(OWNER, 'BILL PAID rent 50k')).toMatch(/no bills yet/);
    expect(await say(OWNER, 'BILL DONE rent')).toMatch(/no bills yet/);
    expect(await say(OWNER, 'BILL SKIP rent')).toMatch(/no bills yet/);
    expect(h.state.routeCalls).toHaveLength(0);
  });
  it('a plain amount typed when no payment is awaited is left to the normal router (an amount is never hijacked)', async () => {
    as('owner'); session('IDLE', {}, OWNER); brain({ intent: 'UNCLEAR', clarification_needed: 'what?' });
    await say(OWNER, '300k'); await say(OWNER, 'cancel');
    expect(h.state.routeCalls.length).toBe(2);
  });
  it('staff pressing a bill button the owner receives is refused: skip, link and unlink are owner only; paying follows the expense switch', async () => {
    as('staff', { staff_can_record_expenses_and_restock: false }); session('IDLE', {}, STAFF);
    expect(await press(STAFF, 'BILLSKIP:bill1:2027-03-01')).toMatch(/for the business owner/);
    expect(await press(STAFF, 'BILLLINK:tx1:bill1:2027-03-01')).toMatch(/for the business owner/);
    expect(await press(STAFF, 'BILLUNLINK:tx1')).toMatch(/for the business owner/);
    expect(await press(STAFF, 'BILLPAY:bill1:2027-03-01')).toMatch(/owner's permission|STAFF EXPENSES ON/);
    expect(await press(STAFF, 'BILLPART:bill1:2027-03-01')).toMatch(/owner's permission|STAFF EXPENSES ON/);
    expect(writes('recurring_occurrences')).toHaveLength(0); expect(writes('transactions')).toHaveLength(0);
  });
  it('staff with the switch off cannot type BILL PAID either', async () => {
    as('staff', { staff_can_record_expenses_and_restock: false }); session('IDLE', {}, STAFF);
    expect(await say(STAFF, 'BILL PAID rent 50k')).toMatch(/owner's permission|STAFF EXPENSES ON/);
    expect(writes('transactions')).toHaveLength(0);
  });
  it('"my profit this month" gets the bills note only when a bill fell due in that period and is not recorded as paid; the profit figures are unchanged', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      as('owner'); session('IDLE', {}, OWNER);
      brain({ intent: 'QUERY_BUSINESS', query: { kind: 'profit', period: 'this_month' } });
      const bill = { id: 'bill1', business_id: BID, name: 'Shop rent', name_key: 'shop rent', category: 'Rent/Utilities', expected_amount_ngn: 600000, amount_is_estimate: false, frequency: 'yearly', next_due_date: '2027-03-01', anchor_day: 1, ends_on: null, status: 'active', tracking_from: '2026-12-09' };
      h.state.tables.recurring_bills = [bill];
      vi.setSystemTime(new Date('2027-03-20T10:00:00+01:00'));
      const withBill = await say(OWNER, 'what is my profit this month');
      expect(withBill).toMatch(/Profit may look higher than it is: Shop rent \(₦600,000, due 1 Mar\) is not recorded as paid/);
      h.state.tables.recurring_bills = [];
      const without = await say(OWNER, 'what is my profit this month');
      expect(without).not.toMatch(/Profit may look higher/);
      expect(withBill.replace(/\\n\\n⚠️.*$/, '')).toContain(without.slice(0, 200));          // the same figures above the note
      h.state.tables.recurring_bills = [bill]; vi.setSystemTime(new Date('2027-04-10T10:00:00+01:00'));
      expect(await say(OWNER, 'what is my profit this month')).not.toMatch(/Profit may look higher/);   // April: March's rent is not April's note
    } finally { vi.useRealTimers(); }
  });
});
