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

import { parseLineBuyers } from '../lib/lineBuyers.js';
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

describe('parseLineBuyers', () => {
  const ok = (s: string, n = 6) => { const r = parseLineBuyers(s, n); return r && r.kind === 'lines' ? r.assign.map((a) => `${a.line}:${a.name}`) : r; };
  it('reads the ways owners write it', () => {
    expect(ok('1 Ada, 2 Femi, 3 Femi')).toEqual(['1:Ada', '2:Femi', '3:Femi']);
    expect(ok('1 Ada\n2 Femi\n3 Femi')).toEqual(['1:Ada', '2:Femi', '3:Femi']);
    expect(ok('1. Ada  \n2) Femi; 3: Femi')).toEqual(['1:Ada', '2:Femi', '3:Femi']);
    expect(ok('#1 Ada and #2 Femi')).toEqual(['1:Ada', '2:Femi']);
    expect(ok('1-3 Ada, 4 to 5 Femi')).toEqual(['1:Ada', '2:Ada', '3:Ada', '4:Femi', '5:Femi']);
    expect(ok('1 ada, 2 SEGUN OBANLA')).toEqual(['1:Ada', '2:Segun Obanla']);       // tidied like every other typed name
    expect(ok('3 Femi, 1 Ada')).toEqual(['1:Ada', '3:Femi']);                        // any order, returned in line order
    expect(ok('1 Ada, 1 ada')).toEqual(['1:Ada']);                                    // the same name twice is fine
  });
  it('says exactly why it cannot', () => {
    expect(ok('1 Ada, 2 Femi, 9 Segun')).toEqual({ kind: 'invalid', reason: 'out_of_range', detail: '9' });
    expect(ok('0 Ada')).toEqual({ kind: 'invalid', reason: 'out_of_range', detail: '0' });
    expect(ok('1 Ada, 1 Femi')).toEqual({ kind: 'invalid', reason: 'conflict', detail: '1' });
    expect(ok('3-1 Ada')).toEqual({ kind: 'invalid', reason: 'bad_range', detail: '3-1' });
    expect(ok('1 Ada, Femi')).toEqual({ kind: 'invalid', reason: 'mixed' });
    expect(ok('1 Ada 50k')).toEqual({ kind: 'invalid', reason: 'bad_name', detail: 'Ada 50k' });
    expect(ok('1 12')).toEqual({ kind: 'invalid', reason: 'bad_name', detail: '12' });
  });
  it('is not its business when it is not numbered, or there is only one line', () => {
    for (const s of ['Ada', 'Segun Obanla', 'for Mama Tunde', '', '   ', 'cancel']) expect(ok(s), s).toBeNull();
    expect(parseLineBuyers('1 Ada', 1)).toBeNull();                                   // one line: the old rules (a quantity split) apply
    expect(parseLineBuyers(null, 5)).toBeNull();
  });
});

describe('naming every line of a long batch', () => {
  it('tapping Add buyer on a batch of 6 shows them NUMBERED, with how to answer, and waits', async () => {
    seed(); const r = await press(OWNER, 'TXB:b1');
    expect(r).toMatch(/Who bought these 6 sales/); for (let n = 1; n <= 6; n++) expect(r).toContain(`${n}. ${n} × Honey, ₦${(7000 * n).toLocaleString('en-US')}`);
    expect(r).toMatch(/1 Ada, 2 Femi, 3 Femi/); expect(r).toMatch(/1-5 Ada/);
    expect(sessionStates().some((s) => s.includes('AWAITING_BUYER') && s.includes('b1'))).toBe(true);
  });

  it('"1 Ada, 2 Femi, 3 Femi" names those three lines (one atomic database call per line, with that line\'s own quantity) and lists the rest with THEIR original numbers', async () => {
    seed(); waiting();
    const r = await say(OWNER, '1 Ada, 2 Femi, 3 Femi');
    expect(attaches()).toEqual([
      { p_business_id: BID, p_tx_id: 't1', p_parts: [{ customer_id: 'c-ada', quantity: 1 }] },
      { p_business_id: BID, p_tx_id: 't2', p_parts: [{ customer_id: 'c-femi', quantity: 2 }] },
      { p_business_id: BID, p_tx_id: 't3', p_parts: [{ customer_id: 'c-femi', quantity: 3 }] },
    ]);
    expect(r).toMatch(/3 sales named/); expect(r).toMatch(/1 → Ada/); expect(r).toMatch(/3 → Femi/);
    expect(r).toMatch(/Still without a name \(3\)/); expect(r).toContain('4. 4 × Honey'); expect(r).toContain('6. 6 × Honey'); expect(r).not.toContain('1. 1 × Honey');
    expect(sessionStates().at(-1)).toContain('AWAITING_BUYER');                          // still waiting for the other three
  });

  it('a range names many at once; when every line has a buyer the owner is offered all the receipts and the wait ends', async () => {
    seed(); waiting();
    const r = await say(OWNER, '1-4 Ada, 5-6 Femi');
    expect(attaches()).toHaveLength(6);
    expect(r).toMatch(/6 sales named/); expect(r).toMatch(/Every sale now has a buyer/);
    expect(btns(r)).toEqual([{ id: 'RCPT:b1:all', title: '📤 Send receipts' }]);
    expect(sessionStates().at(-1)).toContain('IDLE');
  });

  it('can be done in several messages: the numbers do not move when earlier lines were named', async () => {
    seed(); waiting();
    await say(OWNER, '1 Ada, 2 Ada');
    // the database now shows lines 1 and 2 named
    (h.state.tables.transactions as Tx[]).slice(0, 2).forEach((t) => { t.customer_id = 'c-ada'; t.customers = { name: 'Ada' }; });
    h.state.log = []; waiting();
    const r = await say(OWNER, '5 Segun Obanla');
    expect(attaches().map((a) => a.p_tx_id)).toEqual(['t5']);                            // "5" is still the 5 × Honey line
    expect(r).toMatch(/Still without a name \(3\)/); expect(r).toContain('3. 3 × Honey'); expect(r).toContain('4. 4 × Honey'); expect(r).toContain('6. 6 × Honey');
  });

  it('the list shows who has a buyer already', async () => {
    seed(six().map((t, i) => (i === 1 ? { ...t, customer_id: 'c-femi', customers: { name: 'Femi' } } : t)));
    const r = await press(OWNER, 'TXB:b1');
    expect(r).toContain('2. 2 × Honey, ₦14,000 ✅ Femi'); expect(r).not.toContain('1. 1 × Honey, ₦7,000 ✅');
  });

  it('a line that already has a buyer is never overwritten', async () => {
    seed(six().map((t, i) => (i === 1 ? { ...t, customer_id: 'c-femi', customers: { name: 'Femi' } } : t))); waiting();
    const r = await say(OWNER, '1 Ada, 2 Segun Obanla');
    expect(attaches().map((a) => a.p_tx_id)).toEqual(['t1']); expect(r).toMatch(/Left as they were: 2 \(already Femi\)/);
  });

  it('typed without being asked: BUYER 1 Ada, 2 Femi names the latest unnamed batch', async () => {
    seed(); const r = await say(OWNER, 'BUYER 1 Ada, 2 Femi');
    expect(attaches().map((a) => a.p_tx_id)).toEqual(['t1', 't2']); expect(r).toMatch(/2 sales named/);
  });

  it('one name for all of it needs "ALL": a bare name is asked about, never guessed onto six sales', async () => {
    seed(); waiting();
    const ask = await say(OWNER, 'Ada');
    expect(attaches()).toHaveLength(0); expect(ask).toMatch(/ALL Ada/);
    const r = await say(OWNER, 'ALL Ada');
    expect(attaches().map((a) => a.p_tx_id)).toEqual(['t1', 't2', 't3', 't4', 't5', 't6']); expect(r).toMatch(/Ada\* is now the buyer/);
  });

  it('unreadable answers change nothing, say why, and keep waiting', async () => {
    seed();
    for (const [msg, why] of [['9 Ada', /no line 9/], ['1 Ada, 1 Femi', /Line 1 has two different names/], ['1 Ada, Femi', /number before every name/], ['4-2 Ada', /range/], ['1 Ada 50k', /could not read .{1,2}Ada 50k/]] as const) {
      waiting(); h.state.log = [];
      const r = await say(OWNER, msg); expect(r, msg).toMatch(why); expect(attaches(), msg).toHaveLength(0);
    }
  });

  it('a line the database refuses is reported, the others still go through', async () => {
    seed(); waiting(); h.state.rpcs.attach_sale_buyers = { ok: false, reason: 'not_found' };
    const r = await say(OWNER, '1 Ada, 2 Femi');
    expect(r).toMatch(/Nothing was named/); expect(r).toMatch(/could not name: 1, 2/); expect(attaches()).toHaveLength(2);
  });

  it('cancel leaves them alone', async () => {
    seed(); waiting(); expect(await say(OWNER, 'cancel')).toMatch(/left that sale without a name/); expect(attaches()).toHaveLength(0);
  });

  it('staff cannot name the lines of the owner\'s entries; another shop\'s are invisible', async () => {
    seed(); as('staff', { logo_url: 'none' }); session('AWAITING_BUYER', { batch_id: 'b1' }, STAFF);
    expect(await say(STAFF, '1 Ada')).toMatch(/could not find a recent sale/); expect(attaches()).toHaveLength(0);
    seed(six().map((t) => ({ ...t, business_id: 'other-shop' }))); waiting();
    expect(await say(OWNER, '1 Ada')).toMatch(/could not find a recent sale/); expect(attaches()).toHaveLength(0);
  });

  it('a sale typed while it waits is logged as a sale, not read as names', async () => {
    seed(); waiting(); brain({ intent: 'LOG_TRANSACTION', transactions: [{ type: 'sale', item_name: 'Honey', quantity: 1, unit_price_ngn: 7000, amount_ngn: 7000, amount_paid_ngn: 7000, payment_method: 'cash', customer_name: 'Ada' }] });
    expect(await say(OWNER, 'sold 1 honey 7k to Ada')).toMatch(/I got:/); expect(attaches()).toHaveLength(0);
  });
});

describe('the lines keep the order they were typed in', () => {
  it('entries are stored one millisecond apart in typed order, so "line 3" is the same line every time', async () => {
    as('owner'); h.state.tables.customers = [{ id: 'c-ada', business_id: BID, name: 'Ada', name_key: 'ada' }]; h.state.tables.products = [{ id: 'p1', business_id: BID, name: 'Honey', name_key: 'honey' }];
    const d = (n: number) => ({ tx_type: 'sale' as const, description: `${n} × Honey`, category: 'Sales', quantity: n, unit_price_ngn: 7000, total_amount_ngn: 7000 * n, amount_paid_ngn: 7000 * n, payment_method: 'cash' as const, item_name: 'Honey', customer_name: null });
    const actor = { phone: OWNER, business: business() as never, user: { id: 'u-owner' } as never, isStaff: false };
    await createPendingBatch(actor, 'whatsapp_text', [d(1), d(2), d(3), d(4)]);
    const rows = writes('transactions').find((w) => w.op === 'insert')!.args as { description: string; created_at: string }[];
    const t = rows.map((r) => Date.parse(r.created_at));
    expect(rows.map((r) => r.description)).toEqual(['1 × Honey', '2 × Honey', '3 × Honey', '4 × Honey']);
    for (let i = 1; i < t.length; i++) expect(t[i]! - t[i - 1]!).toBe(1);
  });
});
