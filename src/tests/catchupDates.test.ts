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

describe('naming the day in the message', () => {
  it('"Yesterday: sold 2 honey 7k to Ada" is dated yesterday at midday Lagos time, and the model never sees the date words', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(2, 7000, 'Ada')] });
    const reply = await say(OWNER, 'Yesterday: sold 2 honey 7k to Ada');
    expect(brainSaw()).toBe('sold 2 honey 7k to Ada');
    expect(insertedDates()).toEqual([SUNDAY_NOON]);
    expect(reply).toMatch(/Dated \*Sunday 6 Dec\*, as you said/); expect(reply).not.toMatch(/when you sent it/);
    expect(buttons(reply).map((b) => b.split(':')[0])).toEqual(['TXC', 'TXE', 'TXD']);
  });

  it('a day at the end works too: "...on Sunday", "...yesterday", "...on 28 Nov"', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    for (const [msg, iso] of [['sold 2 honey 7k to Ada on Sunday', SUNDAY_NOON], ['sold 2 honey 7k to Ada yesterday', SUNDAY_NOON], ['sold 2 honey 7k to Ada on 28 Nov', '2026-11-28T11:00:00.000Z']] as const) {
      h.state.log = []; h.state.routeCalls = [];
      brain({ intent: 'LOG_TRANSACTION', transactions: [sale(2, 7000, 'Ada')] });
      await say(OWNER, msg);
      expect(brainSaw(), msg).toBe('sold 2 honey 7k to Ada'); expect(insertedDates(), msg).toEqual([iso]);
    }
  });

  it('a long catch-up (20 lines, far over 300 characters) is one batch on that day', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    const lines = Array.from({ length: 20 }, (_, i) => `sold ${i + 1} honey 7k to Buyer${i}`);
    brain({ intent: 'LOG_TRANSACTION', transactions: lines.map((_, i) => sale(i + 1, 7000, `Buyer${i}`)) });
    const reply = await say(OWNER, `Yesterday:\n${lines.join('\n')}`);
    expect(reply).toMatch(/I got 20 entries/);
    expect(new Set(insertedDates())).toEqual(new Set([SUNDAY_NOON])); expect(insertedDates()).toHaveLength(20);
  });

  it('questions and other messages that merely contain a day are left alone', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    for (const msg of ['what did I sell yesterday', 'yesterday profit', 'Monday sales?', 'honey 250ml, 7k', 'sold 3 sat']) {
      h.state.routeCalls = []; h.state.log = [];
      brain({ intent: 'QUERY_BUSINESS', query: { kind: 'profit', period: 'yesterday' } });
      await say(OWNER, msg);
      expect(brainSaw(), msg).toBe(msg);
    }
  });

  it('today: is the same as saying nothing (no date is forced)', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(2, 7000, 'Ada')] });
    const reply = await say(OWNER, 'Today: sold 2 honey 7k to Ada');
    expect(brainSaw()).toBe('sold 2 honey 7k to Ada'); expect(insertedDates()).toEqual([undefined]); expect(reply).not.toMatch(/Dated/);
  });

  it('too old, or not yet: refused with the reason, and NOTHING is recorded or sent to the model', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    for (const [msg, why] of [['1 Oct: sold 2 honey 7k to Ada', /14 days back/], ['sold 2 honey 7k to Ada on 20 Dec', /not come yet/]] as const) {
      h.state.log = []; h.state.routeCalls = [];
      const reply = await say(OWNER, msg);
      expect(reply, msg).toMatch(why); expect(h.state.routeCalls, msg).toHaveLength(0); expect(writes('transactions'), msg).toHaveLength(0);
    }
  });

  it('two different days in one message: asks for one day at a time, records nothing', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    const reply = await say(OWNER, 'Saturday: sold 2 honey 7k to Ada\nSunday: sold 3 honey 7k to Femi');
    expect(reply).toMatch(/one day at a time/); expect(h.state.routeCalls).toHaveLength(0); expect(writes('transactions')).toHaveLength(0);
  });

  it('a staff member cannot back-date: refused, nothing read or written', async () => {
    as('staff'); session('IDLE', {}, STAFF);
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(2, 7000, 'Ada')] });
    const reply = await say(STAFF, 'Yesterday: sold 2 honey 7k to Ada');
    expect(reply).toMatch(/owner/i); expect(h.state.routeCalls).toHaveLength(0); expect(writes('transactions')).toHaveLength(0);
  });

  it('without a day, a message sent late still keeps the old "when you sent it" behaviour', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(2, 7000, 'Ada')] });
    const sentTwoHoursAgo = { from: OWNER, id: 'late1', type: 'text', timestamp: String(Math.floor(TONIGHT.getTime() / 1000) - 7200), text: { body: 'sold 2 honey 7k to Ada' } } as never;
    const reply = out(await handle(sentTwoHoursAgo, null));
    expect(reply).toMatch(/when you sent it/);
  });
});

describe('fixing the day on the waiting card', () => {
  it('DATE Sunday moves the whole waiting batch and shows the card again with the same buttons', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    h.state.tables.transactions = [pendingRow(), pendingRow({ id: 'p-2', description: '3 × Oil' })];
    const reply = await say(OWNER, 'DATE Sunday');
    const w = dateUpdates();
    expect(w).toHaveLength(1);
    expect((w[0]!.args as { transaction_date: string }).transaction_date).toBe(SUNDAY_NOON);
    expect(w[0]!.eq).toMatchObject({ business_id: BID, batch_id: 'b-pend', status: 'pending_confirm' });        // only entries still waiting, only this shop
    expect(reply).toMatch(/I have 2 entries/); expect(reply).toMatch(/Dated \*Sunday 6 Dec\*/);
    expect(buttons(reply)).toEqual(['TXC:b-pend', 'TXE:b-pend', 'TXD:b-pend']);
  });

  it('works in the ways people write it', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    for (const [msg, iso] of [['date yesterday', SUNDAY_NOON], ['Date: 28 Nov', '2026-11-28T11:00:00.000Z'], ['change date to 3 days ago', '2026-12-04T11:00:00.000Z']] as const) {
      h.state.tables.transactions = [pendingRow()]; h.state.log = [];
      await say(OWNER, msg);
      expect((dateUpdates()[0]?.args as { transaction_date?: string } | undefined)?.transaction_date, msg).toBe(iso);
    }
  });

  it('nothing waiting: says so and how to do it, changes nothing', async () => {
    as('owner'); session('IDLE', {}, OWNER); h.state.tables.transactions = [pendingRow({ status: 'confirmed' })];
    const reply = await say(OWNER, 'DATE Sunday');
    expect(reply).toMatch(/nothing waiting/i); expect(reply).toMatch(/UNDO/); expect(dateUpdates()).toHaveLength(0);
  });

  it('a day that is too old or not yet here leaves the entries as they were', async () => {
    as('owner'); session('IDLE', {}, OWNER); h.state.tables.transactions = [pendingRow()];
    expect(await say(OWNER, 'DATE 1 Oct')).toMatch(/14 days back/);
    expect(await say(OWNER, 'DATE 20 Dec')).toMatch(/not come yet/);
    expect(dateUpdates()).toHaveLength(0);
  });

  it('the 📅 button asks which day, and the next message answers it', async () => {
    as('owner'); session('IDLE', {}, OWNER); h.state.tables.transactions = [pendingRow()];
    const ask = await press(OWNER, 'TXD:b-pend');
    expect(ask).toMatch(/Which day/);
    expect(writes('whatsapp_sessions').some((w) => JSON.stringify(w.args).includes('AWAITING_DATE') && JSON.stringify(w.args).includes('b-pend'))).toBe(true);
    session('AWAITING_DATE', { batch_id: 'b-pend' }, OWNER);
    const done = await say(OWNER, 'Sunday');
    expect((dateUpdates()[0]!.args as { transaction_date: string }).transaction_date).toBe(SUNDAY_NOON);
    expect(done).toMatch(/Dated \*Sunday 6 Dec\*/);
  });

  it('while it waits for a day: gibberish asks again, cancel leaves it, and a new sale is logged instead of being read as a day', async () => {
    as('owner'); h.state.tables.transactions = [pendingRow()];
    session('AWAITING_DATE', { batch_id: 'b-pend' }, OWNER);
    expect(await say(OWNER, 'banana')).toMatch(/could not read that as a day/); expect(dateUpdates()).toHaveLength(0);
    session('AWAITING_DATE', { batch_id: 'b-pend' }, OWNER);
    expect(await say(OWNER, 'cancel')).toMatch(/left the day as it was/); expect(dateUpdates()).toHaveLength(0);
    session('AWAITING_DATE', { batch_id: 'b-pend' }, OWNER);
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(1, 7000, 'Femi')] });
    expect(await say(OWNER, 'sold 1 honey 7k to Femi')).toMatch(/I got:/);
  });

  it('staff: the command, the button and the waiting state are all refused, and nothing changes', async () => {
    as('staff'); session('IDLE', {}, STAFF); h.state.tables.transactions = [pendingRow({ logged_by_user_id: 'u-staff' })];
    expect(await say(STAFF, 'DATE Sunday')).toMatch(/owner/i);
    expect(await press(STAFF, 'TXD:b-pend')).toMatch(/owner/i);
    session('AWAITING_DATE', { batch_id: 'b-pend' }, STAFF);
    expect(await say(STAFF, 'Sunday')).toMatch(/owner/i);
    expect(dateUpdates()).toHaveLength(0);
  });

  it("another shop's waiting entries cannot be moved", async () => {
    as('owner'); session('IDLE', {}, OWNER); h.state.tables.transactions = [pendingRow({ business_id: 'other-shop' })];
    expect(await say(OWNER, 'DATE Sunday')).toMatch(/nothing waiting/i); expect(dateUpdates()).toHaveLength(0);
    // a button id carries a batch id, so it can name ANY batch: it must be checked against the shop too
    const tapped = await press(OWNER, 'TXD:b-pend');
    expect(tapped).toMatch(/nothing waiting/i); expect(tapped).not.toMatch(/I have|2 × Honey|14,000/);
    expect(writes('whatsapp_sessions').some((w) => JSON.stringify(w.args).includes('AWAITING_DATE'))).toBe(false);
    session('AWAITING_DATE', { batch_id: 'b-pend' }, OWNER);
    expect(await say(OWNER, 'Sunday')).toMatch(/nothing waiting/i); expect(dateUpdates()).toHaveLength(0);
  });
});

describe('the day survives an edit, and shows after confirming', () => {
  it('Edit then the corrected entry: the replacement keeps the chosen day', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    h.state.tables.transactions = [pendingRow({ transaction_date: SUNDAY_NOON })];
    await press(OWNER, 'TXE:b-pend');
    session('AWAITING_TX_EDIT', { batch_id: 'b-pend' }, OWNER);
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(2, 7500, 'Ada')] });
    const reply = await say(OWNER, 'sold 2 honey 7500 to Ada');
    expect(insertedDates()).toEqual([SUNDAY_NOON]); expect(reply).toMatch(/Dated \*Sunday 6 Dec\*, same as before/);
  });

  it('an entry never given another day stays "now" after an edit', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    h.state.tables.transactions = [pendingRow()];
    session('AWAITING_TX_EDIT', { batch_id: 'b-pend' }, OWNER);
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(2, 7500, 'Ada')] });
    await say(OWNER, 'sold 2 honey 7500 to Ada');
    expect(insertedDates()).toEqual([undefined]);
  });

  it('a new day typed in the corrected message wins over the kept one', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    h.state.tables.transactions = [pendingRow({ transaction_date: SUNDAY_NOON })];
    session('AWAITING_TX_EDIT', { batch_id: 'b-pend' }, OWNER);
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(2, 7500, 'Ada')] });
    await say(OWNER, 'Saturday: sold 2 honey 7500 to Ada');
    expect(insertedDates()).toEqual(['2026-12-05T11:00:00.000Z']);
  });

  it('confirming entries from another day says which day they were counted on (today\'s totals do not include them)', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    h.state.tables.transactions = [pendingRow({ transaction_date: SUNDAY_NOON })];
    expect(await press(OWNER, 'TXC:b-pend')).toMatch(/Counted on \*Sunday 6 Dec\*, not today/);
    h.state.tables.transactions = [pendingRow()];
    expect(await press(OWNER, 'TXC:b-pend')).not.toMatch(/Counted on/);
  });
});

describe('a day we could not read is asked about, never silently set to today', () => {
  const ask = async (msg: string, who = OWNER) => { h.state.log = []; h.state.routeCalls = []; brain({ intent: 'LOG_TRANSACTION', transactions: [sale(2, 7000, 'Ada')] }); return say(who, msg); };

  it('"two days ago" is now read and dated, with no question', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    const reply = await ask('sold 2 honey 7k to Ada two days ago');
    expect(insertedDates()).toEqual(['2026-12-05T11:00:00.000Z']); expect(reply).toMatch(/Dated \*Saturday 5 Dec\*/); expect(reply).not.toMatch(/Was this sold today/);
  });

  it('a time word we cannot turn into a day asks "sold today?" and offers both answers', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    for (const msg of ['sold 2 honey 7k to Ada last week', 'sold 2 days ago 2 honey 7k to Ada', 'sold 2 honey 7k to Ada a few days ago']) {
      const reply = await ask(msg);
      expect(reply, msg).toMatch(/Was this sold today\?/); expect(reply, msg).toMatch(/Yes, today/);
      expect(buttons(reply).map((b) => b.split(':')[0]), msg).toEqual(['TXC', 'TXE', 'TXD']);
    }
  });

  it('it says what the owner wrote, and the Change date button leads to the day question', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    const reply = await ask('sold 2 honey 7k to Ada last week');
    expect(reply).toMatch(/You wrote .{0,2}last week/);
    h.state.tables.transactions = [pendingRow()];
    expect(buttons(reply).some((b) => b.startsWith('TXD'))).toBe(true);
    expect(await press(OWNER, 'TXD:b-pend')).toMatch(/Which day was this/);
  });

  it('no question for ordinary sales, or when a day was read, or when the owner already chose', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    for (const msg of ['sold 2 honey 7k to Ada', 'yesterday: sold 2 honey 7k to Ada', 'sold 1.5 kg honey 7k to Ada']) expect(await ask(msg), msg).not.toMatch(/Was this sold today/);
  });

  it('staff are never asked (they cannot set a day)', async () => {
    as('staff', { subscription_tier: 'growth_15k' }); session('IDLE', {}, STAFF);
    expect(await ask('sold 2 honey 7k to Ada last week', STAFF)).not.toMatch(/Was this sold today/);
  });
});
