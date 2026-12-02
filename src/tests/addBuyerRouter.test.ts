/**
 * ADDING A BUYER TO A RECORDED SALE, proven through the REAL router (harness copied from staffPermissions.test.ts; its original header follows): proven through the REAL router (`handle`) and the REAL flows, with a recording fake of the database.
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
    rpc: (name: string, args: unknown) => { state.log.push({ k: 'rpc', name, args }); const v = state.rpcs[name] as { __error?: unknown } | undefined; if (v && typeof v === 'object' && '__error' in v) return Promise.resolve({ data: null, error: v.__error }); return Promise.resolve({ data: state.rpcs[name] ?? null, error: null }); },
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


// ═════════════════ the books: seeded the way the database holds them ═════════════════
const MIN = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
type Tx = Record<string, unknown>;
const txRow = (over: Tx = {}): Tx => ({
  id: 'tx-honey', business_id: BID, batch_id: 'b-honey', tx_type: 'sale', status: 'confirmed', customer_id: null, description: '5 × Honey (250ml bottle)', quantity: 5,
  unit_price_ngn: 7000, total_amount_ngn: 35000, amount_paid_ngn: 35000, balance_due_ngn: 0, logged_by_user_id: 'u-owner', confirmed_at: ago(5 * MIN), product_id: 'p-honey',
  products: { name: 'Honey (250ml bottle)' }, customers: null, ...over,
});
const customers = () => ([
  { id: 'c-segun', business_id: BID, name: 'Segun Obanla', name_key: 'segun obanla' }, { id: 'c-mrs', business_id: BID, name: 'Mrs Olanrewaju', name_key: 'mrs olanrewaju' },
  { id: 'c-ada', business_id: BID, name: 'Ada Eze', name_key: 'ada eze' },
]);
const books = (rows: Tx[] = [txRow()], extra: Record<string, unknown[]> = {}) => {
  h.state.tables.transactions = rows; h.state.tables.customers = customers();
  h.state.tables.products = [{ id: 'p-honey', business_id: BID, name: 'Honey (250ml bottle)', name_key: 'honey (250ml bottle)', sku_code: 'UNB-HNY', cost_price_ngn: 3500, selling_price_ngn: 7000, stock_qty: 10 }];
  Object.assign(h.state.tables, extra);
};
const attachOk = (rows: unknown[]) => { h.state.rpcs.attach_sale_buyers = { ok: true, rows }; };
const attachCalls = () => h.state.log.filter((e) => e.k === 'rpc' && e.name === 'attach_sale_buyers').map((e) => e.args as { p_business_id: string; p_tx_id: string; p_parts: { customer_id: string; quantity: number }[] });
const owner = () => { as('owner', { subscription_tier: 'growth_15k' }); session('IDLE', {}, OWNER); };
const buttons = (reply: string) => [...reply.matchAll(/"id":"([^"]+)"/g)].map((m) => m[1]!);

describe('the [👤 Add buyer] button appears under a sale that has no buyer', () => {
  /** the fake database shows the entry as pending until confirm_batch is called, and as confirmed afterwards (like the real one) */
  const pendingUntilConfirmed = (named: boolean) => {
    owner(); books();
    const pend = [txRow({ status: 'pending_confirm', confirmed_at: null, source_channel: 'whatsapp_text', ...(named ? { customer_id: 'c-ada', customers: { name: 'Ada Eze' } } : {}) })];
    const done = [txRow({ source_channel: 'whatsapp_text', ...(named ? { customer_id: 'c-ada', customers: { name: 'Ada Eze' } } : {}) })];
    Object.defineProperty(h.state.tables, 'transactions', { get: () => (rpcCalled('confirm_batch') ? done : pend), set: () => undefined, configurable: true });
  };
  it('after Confirm: an unnamed sale offers Add buyer (with Receipt and Undo: three buttons)', async () => {
    pendingUntilConfirmed(false);
    const reply = await press(OWNER, 'TXC:b-honey');
    expect(buttons(reply)).toEqual(['TXB:b-honey', 'RCPT:b-honey', 'TXU:b-honey']);
    expect(reply).toMatch(/Add buyer/); expect(reply).toMatch(/BUYER Mama Tunde/);
  });
  it('a sale that already has a buyer gets no Add buyer button', async () => {
    pendingUntilConfirmed(true);
    const reply = await press(OWNER, 'TXC:b-honey');
    expect(reply).not.toMatch(/TXB:/); expect(buttons(reply)).toEqual(['RCPT:b-honey', 'TXU:b-honey']);
  });
});

describe('typing BUYER names the buyer of the last unnamed sale', () => {
  it('one buyer: the whole sale is given to that customer', async () => {
    owner(); books(); attachOk([{ id: 'tx-honey', customer_id: 'c-segun', quantity: 5, total: 35000, paid: 35000 }]);
    const reply = await say(OWNER, 'BUYER Segun Obanla');
    expect(attachCalls()).toEqual([{ p_business_id: BID, p_tx_id: 'tx-honey', p_parts: [{ customer_id: 'c-segun', quantity: 5 }] }]);
    expect(reply).toMatch(/Segun Obanla/); expect(reply).toMatch(/is now the buyer/); expect(reply).not.toMatch(/New customer/);
  });
  it('a new name creates the customer (and says so)', async () => {
    owner(); books(); h.state.tables.customers = [{ id: 'c-new', business_id: BID, name: 'Whoever', name_key: 'whoever' }];     // the insert answers with this row
    attachOk([{ id: 'tx-honey', customer_id: 'c-new', quantity: 5, total: 35000, paid: 35000 }]);
    const reply = await say(OWNER, 'buyer: Funke Brown');
    expect(attachCalls()[0]!.p_parts).toEqual([{ customer_id: 'c-new', quantity: 5 }]);
    expect(reply).toMatch(/New customer added/);
  });
  it('the owner\'s own words work as a split: "Sold 3 bottles to Segun Obanla and 2 bottle to Mrs Olanrewaju" after BUYER', async () => {
    owner(); books(); attachOk([{ id: 'tx-honey', customer_id: 'c-segun', quantity: 3, total: 21000, paid: 21000 }, { id: 'tx-2', customer_id: 'c-mrs', quantity: 2, total: 14000, paid: 14000 }]);
    const reply = await say(OWNER, 'BUYER Sold 3 bottles to Segun Obanla and 2 bottle to Mrs Olanrewaju');
    expect(attachCalls()[0]!.p_parts).toEqual([{ customer_id: 'c-segun', quantity: 3 }, { customer_id: 'c-mrs', quantity: 2 }]);
    expect(reply).toMatch(/Segun Obanla/); expect(reply).toMatch(/Mrs Olanrewaju/); expect(reply).toMatch(/₦21,000/); expect(reply).toMatch(/₦14,000/); expect(reply).toMatch(/nothing was counted twice/);
  });
  it('"that was for Segun Obanla" works too', async () => {
    owner(); books(); attachOk([{ id: 'tx-honey', customer_id: 'c-segun', quantity: 5, total: 35000, paid: 35000 }]);
    await say(OWNER, 'that was for Segun Obanla'); expect(attachCalls()).toHaveLength(1);
  });
  it('quantities that do not add up: nothing is sent to the database, and the owner is asked for the rest', async () => {
    owner(); books();
    const reply = await say(OWNER, 'BUYER 3 Segun Obanla, 1 Mrs Olanrewaju');
    expect(attachCalls()).toEqual([]); expect(reply).toMatch(/add up to 4/); expect(reply).toMatch(/Who bought the other 1/);
  });
  it('an unreadable answer is not guessed: nothing is sent, and the owner is told how to say it', async () => {
    owner(); books();
    for (const t of ['BUYER 7k', 'BUYER Ada, Femi', 'BUYER 3 Ada and Femi']) { const reply = await say(OWNER, t); expect(reply, t).toMatch(/name|quantity|quantities/i); }
    expect(attachCalls()).toEqual([]);
  });
  it('a bare BUYER asks who, and the next message is the answer (state AWAITING_BUYER)', async () => {
    owner(); books();
    const ask = await say(OWNER, 'BUYER');
    expect(ask).toMatch(/Who bought it/); expect(h.state.log.some((e) => e.k === 'write' && e.name === 'whatsapp_sessions' && (e.args as { current_state?: string }).current_state === 'AWAITING_BUYER')).toBe(true);
    session('AWAITING_BUYER', { batch_id: 'b-honey', _at: Date.now() }, OWNER); attachOk([{ id: 'tx-honey', customer_id: 'c-segun', quantity: 5, total: 35000, paid: 35000 }]);
    await say(OWNER, 'Segun Obanla');
    expect(attachCalls()[0]!.p_parts).toEqual([{ customer_id: 'c-segun', quantity: 5 }]);
  });
  it('the Add buyer button asks who bought THAT sale', async () => {
    owner(); books();
    expect(await press(OWNER, 'TXB:b-honey')).toMatch(/Who bought it/);
    expect(h.state.log.some((e) => e.k === 'write' && e.name === 'whatsapp_sessions' && (e.args as { pending_payload?: { batch_id?: string } }).pending_payload?.batch_id === 'b-honey')).toBe(true);
  });
  it('"cancel" while waiting leaves the sale without a name and sends nothing', async () => {
    owner(); books(); session('AWAITING_BUYER', { batch_id: 'b-honey', _at: Date.now() }, OWNER);
    expect(await say(OWNER, 'cancel')).toMatch(/left that sale without a name/); expect(attachCalls()).toEqual([]);
  });
  it('a NEW sale typed while it waits for a name is logged as a sale, not read as a name', async () => {
    owner(); books(); session('AWAITING_BUYER', { batch_id: 'b-honey', _at: Date.now() }, OWNER);
    brain({ intent: 'LOG_TRANSACTION', transactions: [{ type: 'sale', item_name: 'Rice', quantity: 2, unit_price_ngn: 15000, amount_ngn: 30000, amount_paid_ngn: 30000, payment_method: 'cash' }] });
    await say(OWNER, 'sold 2 bags rice 30k cash');
    expect(attachCalls()).toEqual([]); expect(h.state.routeCalls).toHaveLength(1);
  });
  it('no recent unnamed sale: it says so (and nothing is sent)', async () => {
    owner(); books([txRow({ customer_id: 'c-ada' })]);
    expect(await say(OWNER, 'BUYER Segun Obanla')).toMatch(/could not find a recent sale/); expect(attachCalls()).toEqual([]);
    books([txRow({ confirmed_at: ago(26 * 3_600_000) })]);
    expect(await say(OWNER, 'BUYER Segun Obanla')).toMatch(/could not find a recent sale/); expect(attachCalls()).toEqual([]);
  });
  it('the database refusing (already named) is explained, and a database without migration 028 gives a calm "not switched on yet"', async () => {
    owner(); books(); h.state.rpcs.attach_sale_buyers = { ok: false, reason: 'already_named' };
    expect(await say(OWNER, 'BUYER Segun Obanla')).toMatch(/already has a buyer/);
    h.state.rpcs.attach_sale_buyers = { __error: { code: 'PGRST202', message: 'Could not find the function public.attach_sale_buyers' } };
    expect(await say(OWNER, 'BUYER Segun Obanla')).toMatch(/not switched on yet/);
  });
  it('a sale line from ANOTHER business is never touched', async () => {
    owner(); books([txRow({ business_id: 'b-other' })]);
    expect(await say(OWNER, 'BUYER Segun Obanla')).toMatch(/could not find a recent sale/); expect(attachCalls()).toEqual([]);
  });
});

describe('staff: only entries they logged themselves', () => {
  it('a staff member can name the buyer of their own sale', async () => {
    as('staff'); session('IDLE', {}, STAFF); books([txRow({ logged_by_user_id: 'u-staff' })]);
    attachOk([{ id: 'tx-honey', customer_id: 'c-segun', quantity: 5, total: 35000, paid: 35000 }]);
    await say(STAFF, 'BUYER Segun Obanla'); expect(attachCalls()).toHaveLength(1);
  });
  it('but not the owner\'s sale, and the answer does not reveal that it exists', async () => {
    as('staff'); session('IDLE', {}, STAFF); books([txRow({ logged_by_user_id: 'u-owner' })]);
    const reply = await say(STAFF, 'BUYER Segun Obanla');
    expect(attachCalls()).toEqual([]); expect(reply).toMatch(/could not find a recent sale/); expect(reply).not.toMatch(/Honey|35,000/);
  });
  it('the buttons are allowed for staff exactly like Confirm (they are part of recording a sale)', async () => {
    as('staff'); session('IDLE', {}, STAFF); books([txRow({ logged_by_user_id: 'u-staff' })]);
    expect(await press(STAFF, 'TXB:b-honey')).toMatch(/Who bought it/);
    expect(await press(STAFF, 'TXB:b-honey')).not.toContain(OWNER_ONLY_TEXT_LOCAL);
  });
  it('the button on someone else\'s sale does nothing for staff: no question is asked and nothing is revealed', async () => {
    as('staff'); session('IDLE', {}, STAFF); books([txRow({ logged_by_user_id: 'u-owner' })]);
    const reply = await press(STAFF, 'TXB:b-honey');
    expect(reply).toMatch(/could not find a recent sale/); expect(reply).not.toMatch(/Honey|35,000/);
    expect(h.state.log.some((e) => e.k === 'write' && e.name === 'whatsapp_sessions' && (e.args as { current_state?: string }).current_state === 'AWAITING_BUYER')).toBe(false);
  });
});
const OWNER_ONLY_TEXT_LOCAL = 'That is for the business owner';

describe('new entries that look like the buyers of the last sale are offered as buyers, not recorded twice', () => {
  const sale = (qty: number, who: string, item = 'Honey (250ml bottle)') => ({ type: 'sale', item_name: item, quantity: qty, unit_price_ngn: 7000, amount_ngn: qty * 7000, amount_paid_ngn: qty * 7000, payment_method: 'cash', customer_name: who });
  const sendBuyers = async (lines = [sale(3, 'Segun Obanla'), sale(2, 'Mrs Olanrewaju')]) => { brain({ intent: 'LOG_TRANSACTION', transactions: lines }); return say(OWNER, 'Sold 3 bottles to Segun Obanla and 2 bottle to Mrs Olanrewaju'); };

  it('the owner\'s exact message, 5 minutes after the 5-honey sale: the offer and the third button appear', async () => {
    owner(); books(); h.state.tables.transactions = [txRow(), ...[]];
    const reply = await sendBuyers();
    expect(reply).toMatch(/look like the \*buyers of your last sale\*/); expect(reply).toMatch(/5 × Honey \(250ml bottle\), ₦35,000/); expect(reply).toMatch(/Use as buyers/);
    expect(buttons(reply).map((b) => b.split(':')[0])).toEqual(['TXC', 'TXE', 'TXA']);
    expect(reply).toMatch(/I got 2 entries/);                                               // the normal Confirm/Edit path is still there
  });
  it.each([
    ['quantities that do not add up (3 + 3 against 5)', () => [sale(3, 'Segun Obanla'), sale(3, 'Mrs Olanrewaju')], () => [txRow()]],
    ['a different product', () => [sale(3, 'Segun Obanla', 'Rice'), sale(2, 'Mrs Olanrewaju', 'Rice')], () => [txRow()]],
    ['the earlier sale already has a buyer', () => [sale(3, 'Segun Obanla'), sale(2, 'Mrs Olanrewaju')], () => [txRow({ customer_id: 'c-ada' })]],
    ['the earlier sale is more than an hour old', () => [sale(3, 'Segun Obanla'), sale(2, 'Mrs Olanrewaju')], () => [txRow({ confirmed_at: ago(90 * MIN) })]],
    ['the earlier sale was only pending', () => [sale(3, 'Segun Obanla'), sale(2, 'Mrs Olanrewaju')], () => [txRow({ status: 'pending_confirm' })]],
    ['the earlier sale has several lines', () => [sale(3, 'Segun Obanla'), sale(2, 'Mrs Olanrewaju')], () => [txRow(), txRow({ id: 'tx-2' })]],
    ['no names on the new entries', () => [{ ...sale(3, 'x'), customer_name: undefined }, sale(2, 'Mrs Olanrewaju')], () => [txRow()]],
    ['nothing to compare against', () => [sale(3, 'Segun Obanla'), sale(2, 'Mrs Olanrewaju')], () => []],
  ])('no offer when: %s', async (_n, lines, rows) => {
    owner(); books(rows());
    const reply = await sendBuyers(lines());
    expect(reply).not.toMatch(/Use as buyers/); expect(buttons(reply).map((b) => b.split(':')[0])).toEqual(['TXC', 'TXE', 'TXD']);
  });
  it('BOTH features together, the owner\'s exact message: the price warning (cost used as price) AND the buyer offer, and the three buttons', async () => {
    owner(); books();
    const wrongPrice = (qty: number, who: string) => ({ type: 'sale', item_name: 'Honey (250ml bottle)', quantity: qty, unit_price_ngn: 3500, amount_ngn: qty * 3500, amount_paid_ngn: qty * 3500, payment_method: 'cash', customer_name: who });
    brain({ intent: 'LOG_TRANSACTION', transactions: [wrongPrice(3, 'Segun Obanla'), wrongPrice(2, 'Mrs Olanrewaju')] });
    const reply = await say(OWNER, 'Each 250ml cost around 3,500 per bottle.. Sold 3 bottles to Segun Obanla and 2 bottle to Mrs Olanrewaju');
    expect(reply).toMatch(/I got 2 entries/); expect(reply).toMatch(/usually sells at ₦7,000/); expect(reply).toMatch(/look like the \*buyers of your last sale\*/);
    expect(buttons(reply).map((b) => b.split(':')[0])).toEqual(['TXC', 'TXE', 'TXA']);
    // and the shortcut fixes the books properly: the original ₦7,000-each sale gets the names, nothing new is recorded at ₦3,500
    h.state.tables.transactions = [txRow(), { id: 'pend-1', business_id: BID, batch_id: 'pend', tx_type: 'sale', status: 'pending_confirm', customer_id: 'c-segun', product_id: 'p-honey', quantity: 3, total_amount_ngn: 10500, logged_by_user_id: 'u-owner', customers: { name: 'Segun Obanla' }, description: '3 × Honey' }, { id: 'pend-2', business_id: BID, batch_id: 'pend', tx_type: 'sale', status: 'pending_confirm', customer_id: 'c-mrs', product_id: 'p-honey', quantity: 2, total_amount_ngn: 7000, logged_by_user_id: 'u-owner', customers: { name: 'Mrs Olanrewaju' }, description: '2 × Honey' }];
    attachOk([{ id: 'tx-honey', customer_id: 'c-segun', quantity: 3, total: 21000, paid: 21000 }, { id: 'tx-new', customer_id: 'c-mrs', quantity: 2, total: 14000, paid: 14000 }]);
    const done = await press(OWNER, 'TXA:pend');
    expect(attachCalls()[0]!.p_tx_id).toBe('tx-honey'); expect(done).toMatch(/₦21,000/); expect(done).toMatch(/₦14,000/); expect(rpcCalled('undo_batch')).toBe(true);
  });
  it('a staff member is only offered their OWN earlier sale', async () => {
    as('staff'); session('IDLE', {}, STAFF); books([txRow({ logged_by_user_id: 'u-owner' })]);
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(3, 'Segun Obanla'), sale(2, 'Mrs Olanrewaju')] });
    expect(await say(STAFF, 'sold 3 to Segun and 2 to Mrs O')).not.toMatch(/Use as buyers/);
  });

  describe('tapping [👥 Use as buyers]', () => {
    const pending = (over: Tx[] = []) => [
      { id: 'pend-1', business_id: BID, batch_id: 'pend', tx_type: 'sale', status: 'pending_confirm', customer_id: 'c-segun', product_id: 'p-honey', quantity: 3, total_amount_ngn: 10500, logged_by_user_id: 'u-owner', customers: { name: 'Segun Obanla' }, description: '3 × Honey' },
      { id: 'pend-2', business_id: BID, batch_id: 'pend', tx_type: 'sale', status: 'pending_confirm', customer_id: 'c-mrs', product_id: 'p-honey', quantity: 2, total_amount_ngn: 7000, logged_by_user_id: 'u-owner', customers: { name: 'Mrs Olanrewaju' }, description: '2 × Honey' },
      ...over,
    ];
    it('puts THEIR names and quantities on the earlier sale, drops the new entries, and the total is the earlier one', async () => {
      owner(); books([txRow(), ...pending()]);
      attachOk([{ id: 'tx-honey', customer_id: 'c-segun', quantity: 3, total: 21000, paid: 21000 }, { id: 'tx-new', customer_id: 'c-mrs', quantity: 2, total: 14000, paid: 14000 }]);
      const reply = await press(OWNER, 'TXA:pend');
      expect(attachCalls()).toEqual([{ p_business_id: BID, p_tx_id: 'tx-honey', p_parts: [{ customer_id: 'c-segun', quantity: 3 }, { customer_id: 'c-mrs', quantity: 2 }] }]);
      expect(rpcCalled('undo_batch')).toBe(true);                                     // the duplicate pending entries are removed
      expect(reply).toMatch(/Segun Obanla/); expect(reply).toMatch(/₦21,000/); expect(reply).toMatch(/₦14,000/);
    });
    it('refuses (changes nothing, keeps the new entries) when the earlier sale no longer matches', async () => {
      owner(); books([txRow({ customer_id: 'c-ada' }), ...pending()]);
      const reply = await press(OWNER, 'TXA:pend');
      expect(attachCalls()).toEqual([]); expect(rpcCalled('undo_batch')).toBe(false); expect(reply).toMatch(/no longer match/);
    });
    it('refuses when the new entries are a DIFFERENT product from the earlier sale, even with matching quantities', async () => {
      owner(); books([txRow(), ...pending().map((r) => ({ ...r, product_id: 'p-rice' }))]);
      expect(await press(OWNER, 'TXA:pend')).toMatch(/no longer match/); expect(attachCalls()).toEqual([]); expect(rpcCalled('undo_batch')).toBe(false);
    });
    it('refuses when the quantities do not add up any more', async () => {
      owner(); books([txRow({ quantity: 6 }), ...pending()]);
      expect(await press(OWNER, 'TXA:pend')).toMatch(/no longer match/); expect(attachCalls()).toEqual([]);
    });
    it('if the database refuses, the new entries stay (nothing is lost) and the owner is told', async () => {
      owner(); books([txRow(), ...pending()]); h.state.rpcs.attach_sale_buyers = { ok: false, reason: 'already_named' };
      const reply = await press(OWNER, 'TXA:pend');
      expect(rpcCalled('undo_batch')).toBe(false); expect(reply).toMatch(/already has a buyer/); expect(reply).toMatch(/still waiting/);
    });
    it('someone else\'s pending entries are refused', async () => {
      as('staff'); session('IDLE', {}, STAFF); books([txRow({ logged_by_user_id: 'u-staff' }), ...pending()]);
      expect(await press(STAFF, 'TXA:pend')).toMatch(/expired/); expect(attachCalls()).toEqual([]);
    });
  });
});
