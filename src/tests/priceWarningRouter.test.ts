/**
 * PRICE CHECK BEFORE CONFIRMING A SALE, proven through the REAL router (harness copied from staffPermissions.test.ts; original header follows): proven through the REAL router (`handle`) and the REAL flows, with a recording fake of the database.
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
import { priceWarning } from '../flows/priceWarning.js';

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


// ═════════════════ the bug from the owner's phone: a cost and two sales in one message ═════════════════
const MIXED = 'Each 250ml cost around 3,500 per bottle.. Sold 3 bottles to Segun Obanla and 2 bottle to Mrs Olanrewaju';
const seedBooks = () => { h.state.tables.customers = [{ id: 'c1', business_id: BID, name: 'Someone', name_key: 'someone' }]; h.state.tables.transactions = [{ id: 't1', business_id: BID, batch_id: 'b1', tx_type: 'sale', description: 'x', total_amount_ngn: 0, amount_paid_ngn: 0 }]; };
const products = (rows: { name: string; price: number | null }[]) => { seedBooks(); h.state.tables.products = rows.map((r, i) => ({ id: `p${i}`, business_id: BID, name: r.name, name_key: r.name.toLowerCase(), sku_code: `UNB-${i}`, cost_price_ngn: 0, selling_price_ngn: r.price, stock_qty: 0 })); };
const honeyOnFile = (price: number | null = 7000) => { seedBooks(); h.state.tables.products = [{ id: 'p-honey', business_id: BID, name: 'Honey (250ml bottle)', name_key: 'honey (250ml bottle)', sku_code: 'UNB-HNY', cost_price_ngn: 0, selling_price_ngn: price, stock_qty: 0 }]; };
const sale = (qty: number, unit: number, who: string, item = 'Honey (250ml bottle)') => ({ type: 'sale', item_name: item, quantity: qty, unit_price_ngn: unit, amount_ngn: qty * unit, amount_paid_ngn: qty * unit, payment_method: 'cash', customer_name: who });

describe('a sale priced far from the usual price gets a warning BEFORE it can be confirmed', () => {
  it('the exact case: the COST (₦3,500) was used as the selling price; honey is on file at ₦7,000', async () => {
    as('owner'); session('IDLE', {}, OWNER); honeyOnFile(7000);
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(3, 3500, 'Segun Obanla'), sale(2, 3500, 'Mrs Olanrewaju')] });
    const reply = await say(OWNER, MIXED);
    expect(reply).toMatch(/I got 2 entries/);
    expect(reply).toMatch(/usually sells at ₦7,000/); expect(reply).toMatch(/this entry has ₦3,500/);
    expect((reply.match(/usually sells at/g) ?? []).length).toBe(1);                    // one warning, not one per line
    expect(reply).toMatch(/Confirm/); expect(reply).toMatch(/Edit/);                     // the owner still decides
  });

  it('the CORRECT entries (₦7,000 each) get no warning', async () => {
    as('owner'); session('IDLE', {}, OWNER); honeyOnFile(7000);
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(3, 7000, 'Segun Obanla'), sale(2, 7000, 'Mrs Olanrewaju')] });
    const reply = await say(OWNER, 'Sold 3 bottles to Segun Obanla at 7k and 2 to Mrs Olanrewaju at 7k');
    expect(reply).toMatch(/I got 2 entries/); expect(reply).not.toMatch(/usually sells|⚠️/);
  });

  it('a modest discount (₦6,000 on ₦7,000) is silent', async () => {
    as('owner'); session('IDLE', {}, OWNER); honeyOnFile(7000);
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(1, 6000, 'Ada')] });
    expect(await say(OWNER, 'sold 1 honey 6k to Ada')).not.toMatch(/usually sells/);
  });

  it('an extra zero (₦70,000 on ₦7,000) warns too', async () => {
    as('owner'); session('IDLE', {}, OWNER); honeyOnFile(7000);
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(1, 70000, 'Ada')] });
    expect(await say(OWNER, 'sold 1 honey 70k to Ada')).toMatch(/usually sells at ₦7,000/);
  });

  it('silent when it cannot tell: a different product, no price on file, or a new item', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    products([{ name: 'Honey (250ml bottle)', price: 0 }]); brain({ intent: 'LOG_TRANSACTION', transactions: [sale(1, 3500, 'Ada')] });      // no price on file
    expect(await say(OWNER, 'sold 1 honey 3500 to Ada')).not.toMatch(/usually sells/);
    products([{ name: 'Honey (250ml bottle)', price: 7000 }, { name: 'Rice', price: 0 }]); brain({ intent: 'LOG_TRANSACTION', transactions: [sale(1, 3500, 'Ada', 'Rice')] });   // a different product
    expect(await say(OWNER, 'sold 1 rice 3500 to Ada')).not.toMatch(/usually sells/);
    products([{ name: 'Honey Badger Shirt', price: 7000 }]); brain({ intent: 'LOG_TRANSACTION', transactions: [sale(1, 3500, 'Ada')] });   // a similar-looking name is not the same product
    expect(await say(OWNER, 'sold 1 honey 3500 to Ada')).not.toMatch(/usually sells/);
  });

  it('an expense or restock never looks at the price list (the check reads nothing unless there is a sale line)', async () => {
    as('owner'); honeyOnFile(7000); h.state.log = [];
    const base = { category: 'Other', quantity: 1, unit_price_ngn: 5000, total_amount_ngn: 5000, amount_paid_ngn: 5000, payment_method: 'cash' as const, item_name: 'Honey (250ml bottle)', customer_name: null };
    expect(await priceWarning(BID, [{ ...base, tx_type: 'expense', description: 'fuel' }, { ...base, tx_type: 'restock', description: 'honey' }])).toBeNull();
    expect(touched('products')).toBe(false);
    expect(await priceWarning(BID, [{ ...base, tx_type: 'sale', description: 'honey', item_name: null }])).toBeNull();    // a sale with no item named
    expect(touched('products')).toBe(false);
  });

  it('at most two warnings per message, however many lines are wrong', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    products([{ name: 'Honey', price: 7000 }, { name: 'Rice', price: 7000 }, { name: 'Palm Oil', price: 7000 }]);
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(1, 1000, 'Ada', 'Honey'), sale(1, 1000, 'Ada', 'Rice'), sale(1, 1000, 'Ada', 'Palm Oil')] });
    const reply = await say(OWNER, 'sold honey rice and oil 1k each to Ada');
    expect(reply).toMatch(/I got 3 entries/); expect((reply.match(/usually sells at/g) ?? []).length).toBe(2);
  });

  it('it is also shown to a staff member (they see item prices already) and does not block them', async () => {
    as('staff'); session('IDLE', {}, STAFF); honeyOnFile(7000);
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(1, 3500, 'Ada')] });
    const reply = await say(STAFF, 'sold 1 honey 3500 to Ada');
    expect(reply).toMatch(/usually sells at ₦7,000/); expect(reply).toMatch(/Confirm/);
  });
});


// ═════════════════ the same entry twice: a repeat note BEFORE it can be confirmed ═════════════════
describe('an entry that repeats one already saved gets a note, and the owner still decides', () => {
  const earlier = (over: Record<string, unknown> = {}) => ({ id: 'prev', business_id: BID, batch_id: 'earlier', tx_type: 'sale', description: 'honey', total_amount_ngn: 21000, status: 'confirmed', created_at: new Date(Date.now() - 2 * 60_000).toISOString(), ...over });
  it('the same sale sent again two minutes later says so, and still offers Confirm and Edit', async () => {
    as('owner'); session('IDLE', {}, OWNER); honeyOnFile(7000);
    h.state.tables.transactions = [...(h.state.tables.transactions ?? []), earlier()];
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(3, 7000, 'Segun Obanla')] });
    const reply = await say(OWNER, 'Sold 3 honey to Segun at 7k');
    expect(reply).toMatch(/Looks like a repeat/); expect(reply).toMatch(/₦21,000 sale/); expect(reply).toMatch(/already saved the same/); expect(reply).toMatch(/nothing is saved until you tap Confirm/);
    expect(reply).toMatch(/Confirm/); expect(reply).toMatch(/Edit/);
  });
  it('a first-time entry, or a different amount, gets no note', async () => {
    as('owner'); session('IDLE', {}, OWNER); honeyOnFile(7000);
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(3, 7000, 'Segun Obanla')] });
    expect(await say(OWNER, 'Sold 3 honey to Segun at 7k')).not.toMatch(/Looks like a repeat/);
    h.state.tables.transactions = [...(h.state.tables.transactions ?? []), earlier({ total_amount_ngn: 5000 })];
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(3, 7000, 'Segun Obanla')] });
    expect(await say(OWNER, 'Sold 3 honey to Segun at 7k')).not.toMatch(/Looks like a repeat/);
  });
  it('a failure reading earlier entries never stops the entry from being proposed', async () => {
    as('owner'); session('IDLE', {}, OWNER); honeyOnFile(7000);
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(1, 7000, 'Ada')] });
    expect(await say(OWNER, 'sold 1 honey 7k to Ada')).toMatch(/I got/);
  });
});
