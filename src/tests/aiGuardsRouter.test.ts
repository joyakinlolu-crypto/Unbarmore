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


const expenseLine = (amount: number, item = 'fuel') => ({ type: 'expense', item_name: undefined, quantity: 1, amount_ngn: amount, amount_paid_ngn: amount, payment_method: 'cash', category: 'Fuel/Diesel', description: item });

// DRILL: LOG_TRANSACTION
describe('drill: the AI drops an entry from a message with several (LOG_TRANSACTION)', () => {
  it('the card names the amount that did not become an entry, before the buttons', async () => {
    as('owner'); session('IDLE', {}, OWNER); honeyOnFile(7000);
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(2, 7000, 'Ada'), expenseLine(5000)] });                       // the AI read 2 of the 3 things said
    const reply = await say(OWNER, 'Sold 2 honey to Ada 14k, bought fuel 5k, paid rent 200k');
    expect(reply).toMatch(/I got 2 entries/);
    expect(reply).toMatch(/Check this:\*\s*₦200,000 was in your message but is NOT in the entries below/); expect(reply).toMatch(/tap Cancel and send it again/);
    expect(reply.indexOf('Check this')).toBeLessThan(reply.indexOf('Reply UNDO')); expect(reply).toMatch(/Confirm/);
  });
  it('a spoken message is checked too (the transcript is the message)', async () => {
    as('owner'); session('IDLE', {}, OWNER); honeyOnFile(7000);
    brain({ intent: 'LOG_TRANSACTION', transcript: 'sold two honey to Ada fourteen thousand paid rent 200k and fuel 5k', transactions: [sale(2, 7000, 'Ada'), expenseLine(5000)] });
    expect(await say(OWNER, 'sold two honey to Ada, fuel, and the rent')).toMatch(/₦200,000 was in your message/);   // the amounts are only in what the AI heard
  });
  it('a complete read has no warning: totals, unit prices, amounts paid and balances all count as "in an entry"', async () => {
    as('owner'); session('IDLE', {}, OWNER); honeyOnFile(7000);
    brain({ intent: 'LOG_TRANSACTION', transactions: [{ ...sale(2, 25000, 'Ada'), amount_paid_ngn: 30000 }, expenseLine(5000)] });
    const reply = await say(OWNER, 'Sold 2 honey at 25k each to Ada, total 50k, she paid 30k balance 20k, fuel 5k');
    expect(reply).toMatch(/I got 2 entries/); expect(reply).not.toMatch(/Check this/);
  });
  it('phone numbers and years in the message are not mistaken for missing money', async () => {
    as('owner'); session('IDLE', {}, OWNER); honeyOnFile(7000);
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(2, 7000, 'Ada'), expenseLine(5000)] });
    expect(await say(OWNER, 'On 12 March 2026 sold 2 honey to Ada 08031234567 14k, fuel 5k')).not.toMatch(/Check this/);
  });
  it('a one-amount message is not checked (nothing can be dropped without the owner seeing it)', async () => {
    as('owner'); session('IDLE', {}, OWNER); honeyOnFile(7000);
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(1, 7000, 'Ada')] });
    expect(await say(OWNER, 'sold 1 honey to Ada 7k')).not.toMatch(/Check this/);
  });
  it('a debts list and a customer list typed in the real router carry the same net', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    brain({ intent: 'RECORD_DEBTS', debts: [{ customer_name: 'Femi', amount_ngn: 14000 }] });
    expect(await say(OWNER, 'Femi owes me 14k, Kalu 28k')).toMatch(/₦28,000 was in your message but is NOT in the list below/);
    brain({ intent: 'RECORD_CLIENTS', clients: [{ name: 'Femi', phone: '08031234567' }] });
    expect(await say(OWNER, 'add my customers Femi 08031234567, Kalu 08051234567')).toMatch(/1 phone number was in your message but is NOT saved below \(08051234567\)/);
  });
});
