/**
 * STAFF PERMISSIONS: proven through the REAL router (`handle`) and the REAL flows, with a recording fake of the database.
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

import { COMMAND_ROUTES, handle } from '../workers/messageWorker.js';
import { ALL_CAPABILITIES, can, classifyCommand, routeTableProblems, STAFF_ALLOWED, OWNER_ONLY_TEXT, type CommandRoute } from '../lib/permissions.js';
import { afterEach } from 'vitest';
import { acceptMarginShield, canTouchBatch, confirmAndRespond, undoAndRespond } from '../flows/ledger.js';
import { answerQuery } from '../flows/insights.js';
import { chaseDebtsReply, statementReply } from '../flows/reports.js';
import { customerMessagesReply, lapsedReply, myClientsReply } from '../flows/clients.js';
import { balanceReply } from '../flows/balance.js';
import { quoteCancel, quoteExtend, quotePaid, quotesListReply } from '../flows/quotes.js';
import { recordPromise } from '../flows/promises.js';
import { confirmAction, proposeClients, proposeDebts, proposeProducts, saveCustomerPhone } from '../flows/records.js';
import { withdrawStart } from '../flows/payouts.js';
import { QUERY_KINDS } from '../services/geminiBrain.js';
import { STAFF_CREDIT_WARNING } from '../flows/creditWarning.js';
import { takeHeldNotices } from '../flows/staffNotices.js';

// ───────────── helpers ─────────────
const OWNER = '2348000000001', STAFF = '2348000000002', BID = 'b1';
const NOW = () => new Date().toISOString();

const business = (over: Record<string, unknown> = {}) => ({
  id: BID, name: 'Bareeju Farms', owner_phone: OWNER, subscription_tier: 'growth_15k', tx_logged_this_month: 0, rc_number: null, logo_url: 'none',
  total_value_recovered_ngn: 0, google_sheet_id: null, referral_wallet_ngn: 7777, referral_code: 'UNBAR-TEST', studio_theme: 'clean_minimalist',
  videos_used_this_month: 0, video_credits: 0, created_at: NOW(), trial_ends_at: NOW(), subscription_expires_at: NOW(), pay_details: null, staff_can_record_expenses_and_restock: false, tabs_enabled: true,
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

// ═════════════════ 1. capabilities (the table itself) ═════════════════
describe('the staff allowlist', () => {
  const staff = (flag?: unknown) => ({ isStaff: true, business: { staff_can_record_expenses_and_restock: flag as never } });
  const owner = { isStaff: false, business: {} };
  it('every approved staff capability is allowed', () => {
    for (const c of ['record_sale', 'record_payment', 'create_invoice', 'make_receipt', 'make_flyer', 'make_video', 'draft_sales_reply', 'view_product_price_stock', 'view_dead_stock', 'check_transfer_screenshot', 'undo_own_entry', 'use_help', 'check_customer_has_balance', 'open_staff_app']) expect(can(staff(), c), c).toBe(true);
    expect(STAFF_ALLOWED.size).toBe(21);   // 14 + the five room-tab capabilities (open, charge, deposit, view, checkout) + taking back their own recent charge + their own page in the app
  });
  it('unknown, misspelt or future capabilities are refused to staff', () => {
    for (const c of ['view_profit', 'view_statement', 'something_new', 'RECORD_SALE', '', 'invoice_mark_paid']) expect(can(staff(), c), c).toBe(false);
  });
  it('owners keep access', () => { for (const c of ['view_profit', 'view_statement', 'invoice_mark_paid', 'record_expense', 'manage_staff']) expect(can(owner, c)).toBe(true); });
  it('expenses and restock: refused by default, allowed only on exactly true', () => {
    for (const flag of [undefined, null, false, 'true', 1, 'yes']) { expect(can(staff(flag), 'record_expense'), String(flag)).toBe(false); expect(can(staff(flag), 'record_restock'), String(flag)).toBe(false); }
    expect(can(staff(true), 'record_expense')).toBe(true); expect(can(staff(true), 'record_restock')).toBe(true);
    expect(can({ isStaff: true }, 'record_expense')).toBe(false);   // business missing entirely: deny
  });
});

// ═════════════════ 2. typed commands ═════════════════
const OWNER_ONLY_COMMANDS = [
  'STATEMENT', 'statement', 'CHASE', 'CHASE PIDGIN', 'chase yoruba', 'WHO DEY OWE ME', 'who dey owe me?', 'MY CLIENTS', 'MY CUSTOMERS', 'CLIENTS', 'WIN BACK', 'WINBACK', 'THANK', 'VIP',
  'INVOICES', 'QUOTES', 'INV-014 PAID', 'INV-014 PAID CASH', 'INV-014 EXTEND 3', 'INV-014 CANCEL', 'REFER', 'WALLET', 'REFERRAL', 'SHARE', 'SHARE PIDGIN', 'WITHDRAW', 'CASH OUT', 'USE CREDIT', 'KEEP CASH',
  'THEME', 'RC 123456', 'ADD STAFF 08031234567 Ngozi', 'SHEET', 'RENAME BUSINESS Ada Fabrics', 'LOGO', 'MAKE LOGO', 'MY NUMBER 08031234567', 'BUY VIDEOS', 'REMINDERS OFF', 'STOP',
  'PLANS', 'UPGRADE', 'STARTER', 'BOOST', 'I HAVE PAID', 'CLOSE', 'COUNT 85000', 'SET ASIDE 40 20 40', 'Femi will pay Friday', 'START', 'DELETE MY DATA',
  'STAFF EXPENSES ON', 'STAFF EXPENSES OFF', 'STAFF EXPENSES', 'STAFF CUSTOMERS ON', 'STAFF CUSTOMERS OFF', 'STAFF CUSTOMERS', 'MY ACCOUNT GTBank 0123456789 Ada Fabrics',
];
describe('typed commands: staff are refused BEFORE any data is read or changed', () => {
  it.each(OWNER_ONLY_COMMANDS)('%s', async (cmd) => {
    const reply = await say(as('staff'), cmd);
    expect(reply).toMatch(/owner/i);
    expect(dataTouches(), JSON.stringify(dataTouches())).toEqual([]);
    expect(writes().filter((w) => !IDENTITY.has(w.name))).toEqual([]);
  });
});

describe('typed commands: owners keep them (the same words reach the real data path)', () => {
  it.each(['WHO DEY OWE ME', 'MY CLIENTS', 'WIN BACK', 'INVOICES', 'CHASE', 'BALANCE Mama Tunde', 'REFER'])('%s', async (cmd) => {
    h.state.tables.customers = CUSTOMERS;
    const phone = as('owner');
    const r = await handle(text(phone, cmd), null).then((x) => out(x), (e) => `threw:${String(e).slice(0, 80)}`);
    expect(r).not.toContain(OWNER_ONLY_TEXT);
    expect(dataTouches().length).toBeGreaterThan(0);
  });
  it('the owner can read the staff-expenses switch and change it, and only their own business row is written', async () => {
    const phone = as('owner');
    expect(await say(phone, 'STAFF EXPENSES')).toContain('can NOT');
    expect(await say(phone, 'STAFF EXPENSES ON')).toContain('can now record');
    const w = writes('businesses');
    expect(w).toHaveLength(1);
    expect(w[0]!.args).toMatchObject({ staff_can_record_expenses_and_restock: true });
    expect(w[0]!.eq).toMatchObject({ id: BID });
  });
  it('the owner can read the staff-customers switch and change it, and only their own business row is written', async () => {
    const phone = as('owner');
    expect(await say(phone, 'STAFF CUSTOMERS')).toContain('can NOT');
    expect(await say(phone, 'STAFF CUSTOMERS ON')).toContain('can now see');
    const w = writes('businesses');
    expect(w).toHaveLength(1); expect(w[0]!.args).toMatchObject({ staff_can_see_customer_names: true }); expect(w[0]!.eq).toMatchObject({ id: BID });
    expect(await say(phone, 'STAFF CUSTOMERS OFF')).toContain('can no longer see');
  });
  it('seeing customer names is its own switch: the expenses switch does not open it, and it does not open expenses', () => {
    const staff = (b: Record<string, unknown>) => ({ isStaff: true, business: b as never });
    expect(can(staff({}), 'view_customer_names')).toBe(false);
    expect(can(staff({ staff_can_record_expenses_and_restock: true }), 'view_customer_names')).toBe(false);
    for (const v of [false, null, undefined, 'true', 1]) expect(can(staff({ staff_can_see_customer_names: v }), 'view_customer_names'), String(v)).toBe(false);
    expect(can(staff({ staff_can_see_customer_names: true }), 'view_customer_names')).toBe(true);
    expect(can(staff({ staff_can_see_customer_names: true }), 'record_expense')).toBe(false);
    expect(can(staff({ staff_can_see_customer_names: true }), 'view_customers')).toBe(false);            // the full customer list (spend, phones) stays the owner's
    expect(can(staff({ staff_can_see_customer_names: true }), 'staff_customer_setting')).toBe(false);     // staff never change the switch
    expect(can({ isStaff: false, business: {} }, 'view_customer_names')).toBe(true);
  });
});

describe('what staff CAN still do by typing', () => {
  it('see a product card (price and stock, never cost)', async () => {
    h.state.tables.products = PRODUCTS;
    const r = await say(as('staff'), 'UNB-7K2');
    expect(r).toContain('Lace'); expect(r).toContain('20,000'); expect(r).not.toContain('15,000');
  });
  it('help, menu and flyer guidance', async () => {
    const staff = as('staff');
    for (const c of ['MENU', 'FLYER', 'SUPPORT']) expect(await say(staff, c), c).not.toContain(OWNER_ONLY_TEXT);
  });
  it('BALANCE gives staff a plain yes/no, never the amount or a statement link', async () => {
    h.state.tables.customers = CUSTOMERS;
    const r = await say(as('staff'), 'BALANCE Mama Tunde');
    expect(r).toContain('still owing'); expect(r).not.toMatch(/25,?000|₦|wa\.me|statement/i);
  });
});

// ═════════════════ 3. buttons ═════════════════
const OWNER_ONLY_BUTTONS = [
  'BTN_EXPORT_PDF', 'BTN_CHASE_DEBT', 'WINBACK', 'QPAID:q1', 'QPM:q1:cash:100', 'QEXT:q1', 'QCAN:q1', 'MSA:p1:99999', 'PAY:starter_5k:monthly', 'PLANS', 'BOOST1', 'BOOST2', 'BUYV1', 'BUYV3',
  'WITHDRAW', 'PAYOUT', 'THEME:luxury_boutique', 'ACTOK:tk1', 'ACTNO:tk1', 'ACTUNDO:tk1', 'DASHLINK', 'LOGO:ask', 'LOGOC:1', 'PAIN_OWE', 'PAIN_PROFIT', 'ONB_SKIP', 'ONB_NSKIP', 'ONB_ASKIP', 'ONB_KIND:services', 'ONB_SRC:radio', 'REFY:b2', 'SHARE:yoruba', 'SOMETHING_NEW:1',
];
describe('buttons: every callback is checked like its command', () => {
  it.each(OWNER_ONLY_BUTTONS)('%s is refused to staff and touches nothing', async (id) => {
    const r = await press(as('staff'), id);
    expect(r).toMatch(/owner/i);
    expect(dataTouches()).toEqual([]);
    expect(writes().filter((w) => !IDENTITY.has(w.name))).toEqual([]);
  });
  it('an unknown button is refused to staff (default-deny) but handled normally for the owner', async () => {
    expect(await press(as('staff'), 'MYSTERY:1')).toContain(OWNER_ONLY_TEXT);
    expect(await press(as('owner'), 'MYSTERY:1')).toContain('expired');
  });
  it('help buttons still work for staff', async () => { expect(await press(as('staff'), 'HELP:more')).not.toContain(OWNER_ONLY_TEXT); });
});

// ═════════════════ 4. AI intents ═════════════════
const bizOf = (r: string) => r;
describe('AI intents: the model proposes, the code decides', () => {
  const REFUSED: [string, Record<string, unknown>][] = [
    ['RECORD_DEBTS', { intent: 'RECORD_DEBTS', debts: [{ name: 'Femi', amount_ngn: 14000 }] }],
    ['SET_PRODUCTS', { intent: 'SET_PRODUCTS', products: [{ name: 'Lace', cost_price_ngn: 1, selling_price_ngn: 2 }] }],
    ['UPDATE_CUSTOMER', { intent: 'UPDATE_CUSTOMER', customer_update: { name: 'Mama Tunde', phone: '08031234567' } }],
    ['RECORD_CLIENTS', { intent: 'RECORD_CLIENTS', clients: [{ name: 'Femi', phone: '08031234567' }] }],
    ['CUSTOMER_OUTREACH winback', { intent: 'CUSTOMER_OUTREACH', outreach: 'winback' }],
    ['CUSTOMER_OUTREACH thank', { intent: 'CUSTOMER_OUTREACH', outreach: 'thank_top' }],
    ['CHASE_DEBTS', { intent: 'CHASE_DEBTS' }],
    ['SAVE_LOGO', { intent: 'SAVE_LOGO' }],
    ['a brand-new intent the table does not know', { intent: 'BRAND_NEW_INTENT' }],
    ...(['profit', 'cash_today', 'debtors', 'top_products', 'top_customers', 'customers', 'lapsed_customers', 'expenses_by_category'] as const)
      .map((kind): [string, Record<string, unknown>] => [`QUERY_BUSINESS ${kind}`, { intent: 'QUERY_BUSINESS', query: { kind } }]),
    ['QUERY_BUSINESS with an unknown kind', { intent: 'QUERY_BUSINESS', query: { kind: 'secrets' } }],
    ['LOG_TRANSACTION expense', { intent: 'LOG_TRANSACTION', transactions: [{ type: 'expense', quantity: 1, amount_ngn: 5000, amount_paid_ngn: 5000, payment_method: 'cash', item_name: null, category: 'Fuel/Diesel' }] }],
    ['LOG_TRANSACTION restock', { intent: 'LOG_TRANSACTION', transactions: [{ type: 'restock', quantity: 10, amount_ngn: 50000, amount_paid_ngn: 50000, payment_method: 'cash', item_name: 'Lace' }] }],
    ['LOG_TRANSACTION sale + expense in ONE message', { intent: 'LOG_TRANSACTION', transactions: [
      { type: 'sale', quantity: 1, amount_ngn: 5000, amount_paid_ngn: 5000, payment_method: 'cash' }, { type: 'expense', quantity: 1, amount_ngn: 2000, amount_paid_ngn: 2000, payment_method: 'cash' }] }],
  ];
  it.each(REFUSED)('staff: %s is refused, nothing is read or written', async (_name, result) => {
    brain(result);
    const r = await say(as('staff'), 'some words the model will interpret');
    expect(r).toMatch(/owner/i);
    expect(touched('customers'), 'customers table').toBe(false);
    expect(touched('transactions'), 'transactions table').toBe(false);
    for (const rpc of ['ledger_summary', 'expenses_by_category', 'top_products']) expect(rpcCalled(rpc), rpc).toBe(false);
    expect(writes().filter((w) => !IDENTITY.has(w.name))).toEqual([]);
  });

  it('every QUERY_BUSINESS kind is accounted for (a new kind would need a decision)', () => {
    expect([...QUERY_KINDS].sort()).toEqual(['cash_today', 'customers', 'dead_stock', 'debtors', 'expenses_by_category', 'lapsed_customers', 'profit', 'stock_level', 'top_customers', 'top_products']);
  });

  it('staff: stock_level and dead_stock are allowed', async () => {
    h.state.tables.products = PRODUCTS;
    for (const kind of ['stock_level', 'dead_stock']) {
      brain({ intent: 'QUERY_BUSINESS', query: { kind } });
      expect(await say(as('staff'), 'how much lace is left'), kind).not.toContain(OWNER_ONLY_TEXT);
    }
  });
  it('staff asking about ONE customer gets only yes/no, no amount', async () => {
    h.state.tables.customers = CUSTOMERS;
    brain({ intent: 'QUERY_BUSINESS', query: { kind: 'debtors', customer_name: 'Mama Tunde' } });
    const r = await say(as('staff'), 'does Mama Tunde owe');
    expect(r).toContain('still owing'); expect(r).not.toMatch(/25,?000|₦|days/i);
  });
  it('staff: ordinary intents are allowed', async () => {
    for (const intent of ['DRAFT_SALES_REPLY', 'CREATE_VIDEO_SCRIPT', 'BUSINESS_ADVICE', 'HELP', 'OFF_TOPIC', 'ACKNOWLEDGE', 'CORRECT_LAST', 'NOT_SUPPORTED', 'UNDO_LAST']) {
      brain({ intent, reply_text: 'ok', sales_reply: { scripts: ['hi'] }, video_request: {} });
      const staff = as('staff');
      expect(await say(staff, 'hello there friend'), intent).not.toContain(OWNER_ONLY_TEXT);
    }
  });
  it('owner: the same intents reach their data', async () => {
    h.state.tables.customers = CUSTOMERS;
    brain({ intent: 'QUERY_BUSINESS', query: { kind: 'debtors' } });
    const r = await say(as('owner'), 'who owes me');
    expect(r).not.toContain(OWNER_ONLY_TEXT); expect(r).toContain('25,000');
    brain({ intent: 'QUERY_BUSINESS', query: { kind: 'profit' } });
    await say(as('owner'), 'my profit'); expect(rpcCalled('ledger_summary')).toBe(true);
  });
  it('the model is given NO debtor list for staff (and the customers table is never read for them)', async () => {
    h.state.tables.customers = CUSTOMERS;
    brain({ intent: 'BUSINESS_ADVICE', reply_text: 'Try a promo.' });
    await say(as('staff'), 'how can I sell more');
    expect(h.state.routeCalls.at(-1)!.business.owing).toEqual([]);
    expect(touched('customers')).toBe(false);
    h.state.log = [];
    await say(as('owner'), 'how can I sell more');
    expect(h.state.routeCalls.at(-1)!.business.owing).toEqual(['Mama Tunde ₦25,000']);
  });
  it('advice for staff does not point them at the owner dashboard', async () => {
    brain({ intent: 'BUSINESS_ADVICE', reply_text: 'Try a promo.' });
    expect(await say(as('staff'), 'how can I sell more')).not.toContain('advisor');
  });
});

// ═════════════════ 5. pending states ═════════════════
describe('pending conversation states', () => {
  it.each(['AWAITING_SHEET_LINK', 'AWAITING_PAYOUT_DETAILS', 'ONBOARDING_REFERRAL', 'SOME_FUTURE_STATE'])('staff stuck in %s are refused and the state is cleared', async (state) => {
    session(state, { at: Date.now() });
    const r = await say(as('staff'), 'https://docs.google.com/spreadsheets/d/abc/edit');
    expect(r).toMatch(/owner/i);
    expect(dataTouches()).toEqual([]);
    expect(writes('businesses')).toEqual([]);
    expect(writes('whatsapp_sessions').some((w) => (w.args as { current_state?: string }).current_state === 'IDLE')).toBe(true);
  });
  it('the same state still works for the owner', async () => {
    session('AWAITING_SHEET_LINK', {}, OWNER);
    expect(await say(as('owner'), 'not a link')).toContain('Paste the full Google Sheet link');
  });
  it('a flyer in progress is fine for staff', async () => {
    session('AWAITING_FLYER_INFO', { path: 'p.jpg' });
    expect(await say(as('staff'), 'cancel')).toContain('cancelled');
  });
});

// ═════════════════ 6. defence in depth: the data functions refuse by themselves ═════════════════
describe('the sensitive functions enforce permissions themselves (a new route cannot bypass them)', () => {
  const staffActor = () => { as('staff'); return { phone: STAFF, isStaff: true, user: { id: 'u-staff', full_name: 'Ngozi' }, business: business() } as never; };
  const kv = { set: vi.fn(), getdel: vi.fn(), get: vi.fn(), del: vi.fn() } as never;
  const calls: [string, (a: never) => Promise<unknown>][] = [
    ['statementReply', (a) => statementReply(a)],
    ['chaseDebtsReply', (a) => chaseDebtsReply(a)],
    ['customerMessagesReply winback', (a) => customerMessagesReply(a, 'winback')],
    ['customerMessagesReply thank', (a) => customerMessagesReply(a, 'thank_top')],
    ['myClientsReply', (a) => myClientsReply(a)],
    ['lapsedReply', (a) => lapsedReply(a)],
    ['quotesListReply', (a) => quotesListReply(a)],
    ['quotePaid', (a) => quotePaid(a, { no: 14 }, 'cash')],
    ['quoteExtend', (a) => quoteExtend(a, { no: 14 }, 3)],
    ['quoteCancel', (a) => quoteCancel(a, { no: 14 })],
    ['recordPromise', (a) => recordPromise(a, 'Femi', '2026-12-20')],
    ['proposeDebts', (a) => proposeDebts(a, kv, [{ name: 'Femi', amount_ngn: 1000 }] as never)],
    ['proposeProducts', (a) => proposeProducts(a, kv, [{ name: 'Lace', selling_price_ngn: 9 }] as never)],
    ['proposeClients', (a) => proposeClients(a, kv, [{ name: 'Femi' }] as never)],
    ['saveCustomerPhone', (a) => saveCustomerPhone(a, 'Mama Tunde', '08031234567')],
    ['confirmAction', (a) => confirmAction(a, kv, 'tk')],
    ['acceptMarginShield', (a) => acceptMarginShield(a, 'p1', 99999)],
    ['withdrawStart', (a) => withdrawStart(a)],
  ];
  it.each(calls)('%s', async (_n, run) => {
    const r = await run(staffActor());
    expect(out(r as never)).toMatch(/owner/i);
    expect(dataTouches()).toEqual([]);
  });
  it.each(['profit', 'cash_today', 'debtors', 'top_products', 'top_customers', 'customers', 'lapsed_customers', 'expenses_by_category', 'secrets'])('answerQuery %s', async (kind) => {
    const r = await answerQuery(staffActor(), { kind });
    expect(r).toBe(OWNER_ONLY_TEXT);
    expect(dataTouches()).toEqual([]);
  });
  it('answerQuery debtors for ONE customer: yes/no for staff, full answer for the owner', async () => {
    h.state.tables.customers = CUSTOMERS;
    expect(await answerQuery(staffActor(), { kind: 'debtors', customer_name: 'Mama' })).not.toMatch(/25,?000|₦/);
    const owner = { phone: OWNER, isStaff: false, user: { id: 'u-owner' }, business: business() } as never;
    expect(await answerQuery(owner, { kind: 'debtors', customer_name: 'Mama' })).toContain('₦25,000');
  });
  it('balanceReply for staff is only a yes/no', async () => {
    h.state.tables.customers = CUSTOMERS;
    const r = out(await balanceReply(staffActor(), 'Mama'));
    expect(r).toContain('still owing'); expect(r).not.toMatch(/₦|25,?000|wa\.me/);
  });
});

// ═════════════════ 7. the automatic leaks in ledger replies ═════════════════
const batchRows = (over: Record<string, unknown>[], by = 'u-staff') => over.map((o, i) => ({
  id: `t${i}`, business_id: BID, batch_id: 'batch1', logged_by_user_id: by, customer_id: null, product_id: null, tx_type: 'sale', category: 'Sales', description: 'Lace x2', quantity: 2,
  unit_price_ngn: 25000, total_amount_ngn: 50000, amount_paid_ngn: 50000, balance_due_ngn: 0, payment_method: 'cash', status: 'pending_confirm', source_channel: 'whatsapp_text',
  confirmed_at: null, transaction_date: NOW(), customers: null, ...o,
}));
const SECRETS = /987,?654|777,?777|Today|Profit|Sales ·|Spent|got back|Inflation|Price-rise alert|₦15,000|cost you|margin/i;

describe('a staff member\'s confirmation and undo never disclose the business\'s money', () => {
  it('confirming a sale: only their own entry comes back', async () => {
    h.state.tables.transactions = batchRows([{}]);
    const r = await press(as('staff'), 'TXC:batch1');
    expect(r).toContain('Saved'); expect(r).toContain('Lace x2');
    expect(r).not.toMatch(SECRETS);
    expect(rpcCalled('ledger_summary')).toBe(false);
  });
  it('confirming a customer payment: no "money got back" total, no business total', async () => {
    h.state.tables.transactions = batchRows([{ tx_type: 'debt_repayment', description: 'Payment from Mama Tunde', total_amount_ngn: 20000, amount_paid_ngn: 20000 }]);
    const r = await press(as('staff'), 'TXC:batch1');
    expect(r).not.toMatch(SECRETS); expect(r).not.toContain('collected');
    expect(rpcCalled('ledger_summary')).toBe(false);
  });
  it('the owner still sees the day\'s totals after confirming', async () => {
    h.state.tables.transactions = batchRows([{}], 'u-owner');
    const r = await press(as('owner'), 'TXC:batch1');
    expect(r).toContain('Today'); expect(rpcCalled('ledger_summary')).toBe(true);
  });
  it('no cost-price question for staff, but the owner is still asked', async () => {
    h.state.tables.products = [{ ...PRODUCTS[0], cost_price_ngn: 0 }];
    h.state.tables.transactions = batchRows([{ product_id: 'p1' }]);
    expect(await press(as('staff'), 'TXC:batch1')).not.toMatch(/cost you/i);
    h.state.tables.transactions = batchRows([{ product_id: 'p1' }], 'u-owner'); h.state.redis.clear();
    expect(await press(as('owner'), 'TXC:batch1')).toMatch(/cost you/i);
  });
  it('restock when allowed: staff never see the Inflation Shield (cost prices) and the product is not even read for it', async () => {
    h.state.tables.products = [{ ...PRODUCTS[0], cost_price_ngn: 15000 }];
    h.state.tables.transactions = batchRows([{ tx_type: 'restock', product_id: 'p1', unit_price_ngn: 17000, total_amount_ngn: 170000, amount_paid_ngn: 170000, description: 'Lace restock' }]);
    const r = await press(as('staff', { staff_can_record_expenses_and_restock: true }), 'TXC:batch1');
    expect(r).toContain('Saved'); expect(r).not.toMatch(/Inflation|Price-rise alert|15,000|margin|cost went up|now costs you/i);
    expect(touched('products')).toBe(false);
    h.state.log = []; h.state.tables.transactions = batchRows([{ tx_type: 'restock', product_id: 'p1', unit_price_ngn: 17000, total_amount_ngn: 170000, amount_paid_ngn: 170000, description: 'Lace restock' }], 'u-owner');
    expect(await press(as('owner'), 'TXC:batch1')).toContain('Price-rise alert');
  });
  it('undoing: no totals, and the owner is told', async () => {
    h.state.tables.transactions = batchRows([{ status: 'confirmed' }]);
    const r = await press(as('staff'), 'TXU:batch1');
    expect(r).toContain('Reversed'); expect(r).not.toMatch(SECRETS);
    expect(rpcCalled('ledger_summary')).toBe(false);
    const told = sentTo(OWNER);
    expect(told).toContain('Ngozi'); expect(told).toContain('UNDID'); expect(told).toContain('Lace x2'); expect(told).toContain('50,000'); expect(told).toMatch(/\d{1,2} \w{3}, \d{1,2}:\d{2}/);
  });
  it('the owner\'s undo still shows the totals and sends nobody a notice', async () => {
    h.state.tables.transactions = batchRows([{ status: 'confirmed' }], 'u-owner');
    expect(await press(as('owner'), 'TXU:batch1')).toContain('Today');
    expect(sentTo(OWNER)).toBe('');
  });
  it('a staff member cannot undo an entry somebody else logged, and nothing is sent', async () => {
    h.state.tables.transactions = batchRows([{ status: 'confirmed' }], 'u-someone-else');
    expect(await press(as('staff'), 'TXU:batch1')).toContain('Nothing to undo');
    expect(rpcCalled('undo_batch')).toBe(false); expect(sentTo(OWNER)).toBe('');
  });
  it('when the owner is outside the free window the undo notice is held and handed over on their next message', async () => {
    session('IDLE', {}, STAFF, '2020-01-01T00:00:00Z');   // the OWNER last wrote to the bot long ago: the free window is closed
    h.state.tables.transactions = batchRows([{ status: 'confirmed' }]);
    await press(as('staff'), 'TXU:batch1');
    expect(sentTo(OWNER)).toBe('');
    const held = await takeHeldNotices(BID);
    expect(held.join('\n')).toContain('UNDID'); expect(held.join('\n')).toContain('Ngozi');
    h.state.redis.set(`staffnotes:${BID}`, held.reverse());      // put it back and let the owner's next message collect it
    await say(as('owner'), 'MENU');
    expect(sentTo(OWNER)).toContain('While you were away'); expect(sentTo(OWNER)).toContain('UNDID');
  });
});

describe('credit warnings', () => {
  const sale = { intent: 'LOG_TRANSACTION', transactions: [{ type: 'sale', quantity: 1, amount_ngn: 30000, amount_paid_ngn: 0, payment_method: 'credit', item_name: null, customer_name: 'Mama Tunde' }] };
  it('staff get a plain warning: no amount, no days', async () => {
    h.state.tables.customers = CUSTOMERS; brain(sale);
    const r = await say(as('staff'), 'sold on credit to Mama Tunde');
    expect(r).toContain('still owing'); expect(r).toContain('check with the owner');
    expect(r).not.toMatch(/25,?000/); expect(r).not.toMatch(/\bdays\b/);
    expect(STAFF_CREDIT_WARNING).not.toMatch(/\d/);
  });
  it('the owner still sees the amount', async () => {
    h.state.tables.customers = CUSTOMERS; brain(sale);
    expect(await say(as('owner'), 'sold on credit to Mama Tunde')).toContain('₦25,000');
  });
  it('a customer who owes nothing gives staff no warning', async () => {
    h.state.tables.customers = [{ ...CUSTOMERS[0], outstanding_debt_ngn: 0 }]; brain(sale);
    expect(await say(as('staff'), 'sold on credit to Mama Tunde')).not.toContain('still owing');
  });
});

// ═════════════════ 8. expenses and restock: the owner's switch ═════════════════
const expense = { intent: 'LOG_TRANSACTION', transactions: [{ type: 'expense', quantity: 1, amount_ngn: 5000, amount_paid_ngn: 5000, payment_method: 'cash', item_name: null, category: 'Fuel/Diesel' }] };
const restock = { intent: 'LOG_TRANSACTION', transactions: [{ type: 'restock', quantity: 10, amount_ngn: 50000, amount_paid_ngn: 50000, payment_method: 'cash', item_name: null }] };
describe('staff_can_record_expenses_and_restock', () => {
  it('default: staff cannot record an expense or a restock, and nothing is saved', async () => {
    for (const b of [expense, restock]) {
      h.state.log = []; brain(b);
      expect(await say(as('staff'), 'bought fuel 5k')).toContain('STAFF EXPENSES ON');
      expect(writes('transactions')).toEqual([]);
    }
  });
  it.each([undefined, null, false])('a setting of %s means no (absent, null or false)', async (flag) => {
    brain(expense);
    expect(await say(as('staff', { staff_can_record_expenses_and_restock: flag }), 'bought fuel')).toContain('STAFF EXPENSES ON');
    expect(writes('transactions')).toEqual([]);
  });
  it('switched on: staff of THAT business can record both', async () => {
    for (const b of [expense, restock]) {
      h.state.log = []; brain(b);
      const r = await say(as('staff', { staff_can_record_expenses_and_restock: true }), 'bought something');
      expect(r).not.toMatch(/owner/i); expect(r).toContain('Confirm');
      expect(writes('transactions')).toHaveLength(1);
    }
  });
  it('switched on for business A does not help staff of business B', async () => {
    brain(expense);
    await say(as('staff', { id: 'A', staff_can_record_expenses_and_restock: true }), 'bought fuel');
    expect(writes('transactions')).toHaveLength(1);
    h.state.log = [];
    expect(await say(as('staff', { id: 'B', staff_can_record_expenses_and_restock: false }), 'bought fuel')).toContain('STAFF EXPENSES ON');
    expect(writes('transactions')).toEqual([]);
  });
  it('a pending expense is refused at confirmation if the owner switched the setting off meanwhile, and is discarded', async () => {
    h.state.tables.transactions = batchRows([{ tx_type: 'expense', description: 'Fuel', total_amount_ngn: 5000, amount_paid_ngn: 5000 }]);
    const r = await press(as('staff', { staff_can_record_expenses_and_restock: false }), 'TXC:batch1');
    expect(r).toContain('STAFF EXPENSES ON');
    expect(rpcCalled('confirm_batch')).toBe(false); expect(rpcCalled('undo_batch')).toBe(true);
  });
  it('the owner is told about a staff expense once it is saved: who, what, how much, when', async () => {
    h.state.tables.transactions = batchRows([{ tx_type: 'expense', description: 'Fuel', total_amount_ngn: 5000, amount_paid_ngn: 5000 }]);
    await press(as('staff', { staff_can_record_expenses_and_restock: true }), 'TXC:batch1');
    const told = sentTo(OWNER);
    expect(told).toContain('Ngozi'); expect(told).toContain('recorded'); expect(told).toContain('expense'); expect(told).toContain('Fuel'); expect(told).toContain('5,000'); expect(told).toMatch(/\d{1,2} \w{3}, \d{1,2}:\d{2}/);
  });
  it('staff cannot switch it on, by typing or through the AI', async () => {
    const staff = as('staff');
    expect(await say(staff, 'STAFF EXPENSES ON')).toMatch(/owner/i);
    brain({ intent: 'NOT_SUPPORTED', not_supported: 'OTHER' });
    await say(staff, 'please allow staff to record expenses');
    expect(writes('businesses')).toEqual([]);
  });
  it('the owner turning it OFF writes false to their own business only', async () => {
    await say(as('owner', { staff_can_record_expenses_and_restock: true }), 'STAFF EXPENSES OFF');
    expect(writes('businesses')[0]!.args).toMatchObject({ staff_can_record_expenses_and_restock: false });
    expect(writes('businesses')[0]!.eq).toEqual({ id: BID });
  });
});

// ═════════════════ 9. staff can still do their job ═════════════════
describe('routine work stays open to staff', () => {
  it('a sale is proposed for confirmation and saved, and the owner is told', async () => {
    brain({ intent: 'LOG_TRANSACTION', transactions: [{ type: 'sale', quantity: 2, amount_ngn: 50000, amount_paid_ngn: 50000, payment_method: 'cash', item_name: null }] });
    const r = await say(as('staff'), 'sold 2 lace 50k cash');
    expect(r).toContain('Confirm'); expect(writes('transactions')).toHaveLength(1);
    h.state.tables.transactions = batchRows([{}]);
    await press(as('staff'), 'TXC:batch1');
    expect(sentTo(OWNER)).toContain('Ngozi'); expect(sentTo(OWNER)).toContain('sale');
  });
  it('a customer payment can be recorded', async () => {
    brain({ intent: 'LOG_TRANSACTION', transactions: [{ type: 'debt_repayment', quantity: 1, amount_ngn: 20000, amount_paid_ngn: 20000, payment_method: 'cash', customer_name: 'Mama Tunde' }] });
    h.state.tables.customers = CUSTOMERS;
    expect(await say(as('staff'), 'Mama Tunde paid 20k')).not.toMatch(/owner/i);
  });
  it('a staff member can get a receipt for their own entry but not for somebody else\'s', async () => {
    h.state.tables.transactions = batchRows([{ status: 'confirmed' }], 'u-someone-else');
    expect(await press(as('staff'), 'RCPT:batch1')).toContain('can\'t find that entry');
  });
});

// ═════════════════ 10. ownership of records (TXE, MSA, batches) ═════════════════
describe('ownership: TXE and MSA cannot touch another business\'s records', () => {
  it('TXE on another business\'s batch does nothing for the owner', async () => {
    h.state.tables.transactions = batchRows([{ business_id: 'OTHER' }], 'u-owner');
    const r = await press(as('owner'), 'TXE:batch1');
    expect(r).toContain('expired');
    expect(writes('whatsapp_sessions').filter((w) => (w.args as { current_state?: string }).current_state === 'AWAITING_TX_EDIT')).toEqual([]);
  });
  it('TXE on an entry somebody else logged does nothing for staff', async () => {
    h.state.tables.transactions = batchRows([{}], 'u-someone-else');
    expect(await press(as('staff'), 'TXE:batch1')).toContain('expired');
  });
  it('TXE on your own entry works', async () => {
    h.state.tables.transactions = batchRows([{}], 'u-owner');
    expect(await press(as('owner'), 'TXE:batch1')).toContain('Send the correct version');
  });
  it('the edit that follows only undoes an entry the person owns', async () => {
    h.state.tables.transactions = batchRows([{ business_id: 'OTHER' }], 'u-owner');
    session('AWAITING_TX_EDIT', { batch_id: 'batch1', _at: Date.now() }, OWNER);
    const corrected = { type: 'sale', item_name: 'Lace', quantity: 3, unit_price_ngn: 20000, amount_ngn: 60000, amount_paid_ngn: 60000, payment_method: 'cash', customer_name: null };
    brain({ intent: 'LOG_TRANSACTION', transactions: [corrected] });
    await say(as('owner'), 'sold 3 lace 60k');
    expect(rpcCalled('undo_batch')).toBe(false);                 // another business's entry is never undone
    h.state.log = []; h.state.tables.transactions = batchRows([{}], 'u-owner'); session('AWAITING_TX_EDIT', { batch_id: 'batch1', _at: Date.now() }, OWNER);
    await say(as('owner'), 'sold 3 lace 60k');
    expect(rpcCalled('undo_batch')).toBe(true);                  // their own entry is replaced once a corrected entry exists
  });
  it('MSA: another business\'s product is neither read into a reply nor changed, and the update is scoped to the owner\'s business', async () => {
    h.state.tables.products = [{ id: 'p-other', business_id: 'OTHER', name: 'Secret Rice', selling_price_ngn: 1000, stock_qty: 5 }];
    const r = await press(as('owner'), 'MSA:p-other:99999');
    expect(r).toContain('expired'); expect(r).not.toContain('Secret Rice');
    expect(writes('products')).toEqual([]); expect(writes('businesses')).toEqual([]);
  });
  it('MSA on the owner\'s own product works and is scoped by business', async () => {
    h.state.tables.products = [{ id: 'p1', business_id: BID, name: 'Lace', selling_price_ngn: 20000, stock_qty: 5 }];
    expect(await press(as('owner'), 'MSA:p1:25000')).toContain('Lace is now');
    expect(writes('products')[0]!.eq).toMatchObject({ id: 'p1', business_id: BID });
  });
  it('MSA is owner-only: staff cannot change a price this way', async () => {
    h.state.tables.products = [{ id: 'p1', business_id: BID, name: 'Lace', selling_price_ngn: 20000, stock_qty: 5 }];
    expect(await press(as('staff'), 'MSA:p1:25000')).toMatch(/owner/i);
    expect(writes('products')).toEqual([]);
  });
  it('canTouchBatch: own business only; staff only their own entries', () => {
    const owner = { business: { id: 'b1' }, user: { id: 'o' }, isStaff: false } as never;
    const staff = { business: { id: 'b1' }, user: { id: 's' }, isStaff: true } as never;
    expect(canTouchBatch(owner, [{ business_id: 'b1', logged_by_user_id: 's' }])).toBe(true);
    expect(canTouchBatch(owner, [{ business_id: 'b2' }])).toBe(false);
    expect(canTouchBatch(owner, [])).toBe(false);
    expect(canTouchBatch(staff, [{ business_id: 'b1', logged_by_user_id: 's' }])).toBe(true);
    expect(canTouchBatch(staff, [{ business_id: 'b1', logged_by_user_id: 'o' }])).toBe(false);
  });
});


// ═════════════════ 11. typed commands: structural default-deny ═════════════════
/** One example message per route. A route with no example fails the test below, which forces its author to classify and exercise it. */
const ROUTE_EXAMPLES: Record<string, string> = {
  'undo': 'UNDO', 'rooms-setting': 'ROOMS ON', 'staff-customers-setting': 'STAFF CUSTOMERS ON', 'plans': 'PLANS', 'stop_renewing': 'STOP RENEWING', 'dashboard': 'DASHBOARD', 'starter': 'STARTER', 'support': 'SUPPORT', 'close': 'CLOSE', 'who-owes': 'WHO DEY OWE ME',
  'receipt': 'RECEIPT Mama', 'remake-video': 'YORUBA VIDEO', 'delete-data': 'DELETE MY DATA', 'rename-business': 'RENAME BUSINESS Ada Fabrics', 'brand-colour': 'BRAND COLOUR navy', 'buy-videos': 'BUY VIDEOS',
  'my-number': 'MY NUMBER 08031234567', 'logo': 'LOGO', 'logo-remove': 'LOGO REMOVE', 'my-clients': 'MY CLIENTS', 'win-back': 'WIN BACK', 'thank': 'THANK',
  'getting-started': 'START', 'reminders-off': 'REMINDERS OFF', 'reminders-on': 'REMINDERS ON', 'invoice-action': 'INV-014 PAID', 'invoices': 'INVOICES',
  'invoice-address': 'MY ADDRESS 12 Bode Street', 'invoice-bank-details': 'MY ACCOUNT GTBank 0123456789 Ada Fabrics', 'boost': 'BOOST', 'calendar': 'CALENDAR',
  'flyer-help': 'FLYER', 'make-logo': 'MAKE LOGO', 'cash-count': 'COUNT 85000', 'profit-split': 'SET ASIDE 40 20 40', 'chase': 'CHASE', 'promise-date': 'Femi will pay Friday',
  'promo': 'PROMO', 'balance': 'BALANCE Mama Tunde', 'statement': 'STATEMENT', 'statement-month': 'STATEMENT MONTH', 'share': 'SHARE', 'greeting': 'hi', 'help-text': 'HELP', 'how-to-use': 'How do I use Unbarmore?', 'menu': 'MENU', 'i-have-paid': 'I HAVE PAID', 'my-plan': 'MY PLAN', 'web-plan': 'Hi Unbarmore #web-starter', 'staff-info': 'STAFF', 'lost-customers': 'LOST CUSTOMERS', 'tab': 'ROOM 4 CANCEL', 'sections': 'SECTIONS', 'feedback': 'FEEDBACK', 'inquiries': 'INQUIRIES', 'inquiry-won': 'WON Chinedu', 'inquiry-drop': 'DROP Chinedu',
  'withdraw': 'WITHDRAW', 'use-credit': 'USE CREDIT', 'keep-cash': 'KEEP CASH', 'refer-wallet': 'REFER', 'theme': 'THEME', 'rc-number': 'RC 123456',
  'staff-expenses-setting': 'STAFF EXPENSES ON', 'add-staff': 'ADD STAFF 08031234567 Ngozi', 'add-buyer': 'BUYER Segun Obanla', 'change-date': 'DATE Monday', 'export': 'EXPORT', 'import-photo': 'IMPORT PHOTO', 'remove-entry': 'REMOVE ENTRY', 'fix-record': 'Fix this record: 1 × item on 2026-12-07', 'my-bills': 'MY BILLS', 'add-bill': 'ADD BILL Shop rent 600k yearly 1 March', 'edit-bill': 'EDIT BILL rent 700k', 'pause-bill': 'PAUSE BILL rent', 'resume-bill': 'RESUME BILL rent', 'stop-bill': 'STOP BILL rent', 'bill-paid': 'BILL PAID rent 50k', 'bill-done': 'BILL DONE rent', 'bill-skip': 'BILL SKIP rent', 'my-balance': 'MY BALANCE', 'follow-up': 'CLIENTS TO FOLLOW', 'sheet': 'SHEET', 'product-card': 'UNB-7K2',
};
const ctxFor = (staff: boolean, raw: string) => { const t = raw.trim(); return { actor: { isStaff: staff, phone: staff ? STAFF : OWNER, user: { id: 'u' }, business: business() } as never, t, upper: t.toUpperCase(), session: {} as never }; };
const STAFF_ROUTE_IDS = ['undo', 'support', 'receipt', 'calendar', 'flyer-help', 'promo', 'balance', 'greeting', 'help-text', 'how-to-use', 'menu', 'product-card', 'add-buyer'];   // add-buyer: staff record sales, so they may name the buyer of THEIR OWN sale (entry ownership is enforced and tested in addBuyerRouter.test.ts)

describe('typed commands: every route is classified', () => {
  it('every registered route has an example, a real capability, and the example reaches exactly that route', () => {
    expect(routeTableProblems(COMMAND_ROUTES)).toEqual([]);
    expect(Object.keys(ROUTE_EXAMPLES).sort(), 'examples and routes must match one to one').toEqual(COMMAND_ROUTES.map((r) => r.id).sort());
    for (const route of COMMAND_ROUTES) {
      const hit = classifyCommand(COMMAND_ROUTES, ctxFor(true, ROUTE_EXAMPLES[route.id]!));
      expect(hit?.id, `the example for "${route.id}" reaches "${hit?.id}"`).toBe(route.id);
      expect(ALL_CAPABILITIES as readonly string[], `route "${route.id}" classification "${hit?.capability}"`).toContain(hit!.capability);
    }
  });
  it('the routes staff may use are exactly the approved ones (a policy change shows up here)', () => {
    const allowed = COMMAND_ROUTES.filter((r) => typeof r.capability === 'string' && STAFF_ALLOWED.has(r.capability)).map((r) => r.id).sort();
    expect(allowed).toEqual([...STAFF_ROUTE_IDS].sort());
  });
  it('the table compiles only with a capability on every route (checked by `tsc`)', () => {
    // @ts-expect-error a route without a capability must not type-check
    const unclassified: CommandRoute<{ actor: never }> = { id: 'x', match: () => true, run: () => null };
    expect(unclassified.id).toBe('x');
  });
});

describe('typed commands: a route nobody classified is denied to staff', () => {
  const added: string[] = [];
  const add = (route: Record<string, unknown>) => { (COMMAND_ROUTES as unknown[]).push(route); added.push(String(route.id)); };
  afterEach(() => { for (const id of added.splice(0)) { const i = COMMAND_ROUTES.findIndex((r) => r.id === id); if (i >= 0) COMMAND_ROUTES.splice(i, 1); } });

  it('a new command with NO capability: refused to staff before its handler runs; the owner still gets it; the route table check flags it', async () => {
    const handler = vi.fn(async () => ({ toPayload: () => ({ type: 'text', text: { body: 'NEW COMMAND RAN' } }) }));
    add({ id: 'new-command', match: (c: { upper: string }) => c.upper === 'NEWCMD', run: handler });
    expect(routeTableProblems(COMMAND_ROUTES).join(' ')).toContain('new-command');
    const refused = await say(as('staff'), 'NEWCMD');
    expect(refused).toContain(OWNER_ONLY_TEXT); expect(handler).not.toHaveBeenCalled(); expect(dataTouches()).toEqual([]);
    expect(await say(as('owner'), 'NEWCMD')).toContain('NEW COMMAND RAN'); expect(handler).toHaveBeenCalledTimes(1);
  });
  it.each([['an empty capability', ''], ['a made-up capability', 'make_everyone_rich'], ['a non-string capability', 42], ['a capability function that throws', () => { throw new Error('boom'); }]])('%s is refused to staff', async (_n, capability) => {
    const handler = vi.fn(() => null);
    add({ id: 'odd-command', match: (c: { upper: string }) => c.upper === 'ODDCMD', capability, run: handler });
    expect(await say(as('staff'), 'ODDCMD')).toContain(OWNER_ONLY_TEXT);
    expect(handler).not.toHaveBeenCalled();
  });
  it('a new command that IS classified for staff runs for staff (the switch is the classification, not the router)', async () => {
    const handler = vi.fn(async () => ({ toPayload: () => ({ type: 'text', text: { body: 'OK FOR STAFF' } }) }));
    add({ id: 'new-staff-command', match: (c: { upper: string }) => c.upper === 'NEWSTAFF', capability: 'use_help', run: handler });
    expect(await say(as('staff'), 'NEWSTAFF')).toContain('OK FOR STAFF');
  });
  it('a route whose handler returns nothing lets routing continue to the AI', async () => {
    add({ id: 'shy-command', match: (c: { upper: string }) => c.upper === 'SHYCMD', capability: 'use_help', run: () => null });
    brain({ intent: 'ACKNOWLEDGE' });
    const before = h.state.routeCalls.length;
    await say(as('staff'), 'SHYCMD');
    expect(h.state.routeCalls.length).toBe(before + 1);
  });
});

describe('typed commands: the real routing for staff and owners', () => {
  const OWNER_ONLY_IDS = COMMAND_ROUTES.map((r) => r.id).filter((id) => !STAFF_ROUTE_IDS.includes(id) && id !== 'dashboard');   // 'dashboard': staff get their OWN page link, tested below
  it.each(OWNER_ONLY_IDS)('route "%s": staff are refused before any data function runs', async (id) => {
    const reply = await say(as('staff'), ROUTE_EXAMPLES[id]!);
    expect(reply, id).toMatch(/owner/i);
    expect(dataTouches(), JSON.stringify(dataTouches())).toEqual([]);
    expect(writes().filter((w) => !IDENTITY.has(w.name))).toEqual([]);
  });
  it.each(['DASHBOARD', 'LOGIN', 'APP', 'WEB'])('"%s": a staff member is never given the owner\'s dashboard; they get their own page (or a wait message), and nothing of the business is read', async (cmd) => {
    const reply = await say(as('staff'), cmd);
    expect(reply).not.toContain(OWNER_ONLY_TEXT); expect(reply).not.toMatch(/dashboard and business advisor/i);
    expect(reply).toMatch(/Your Unbarmore page|several links/);
    // the ONLY thing touched is a login link for THIS staff member's own account
    expect(dataTouches().map((d: any) => [d.k, d.name, d.args?.p_user_id, d.args?.p_business_id])).toEqual([['rpc', 'issue_magic_token', 'u-staff', 'b1']]);
  });
  it.each(COMMAND_ROUTES.map((r) => r.id))('route "%s": the owner is never refused', async (id) => {
    h.state.tables.customers = CUSTOMERS; h.state.tables.products = PRODUCTS;
    const phone = as('owner');
    const r = await handle(text(phone, ROUTE_EXAMPLES[id]!), null).then((x) => out(x), () => 'handler ran and then needed more data');
    expect(r).not.toContain(OWNER_ONLY_TEXT); expect(r).not.toContain('STAFF EXPENSES ON*');
  });
  it.each(STAFF_ROUTE_IDS)('route "%s": staff can use it', async (id) => {
    h.state.tables.customers = CUSTOMERS; h.state.tables.products = PRODUCTS;
    const phone = as('staff');
    const r = await handle(text(phone, ROUTE_EXAMPLES[id]!), null).then((x) => out(x), () => 'handler ran and then needed more data');
    expect(r).not.toContain(OWNER_ONLY_TEXT);
  });
  it.each(['hi', 'hello', 'Hello!', 'help', 'HELP my receipt is wrong', '?', 'menu', 'FLYER', 'CALENDAR NEXT'])('ordinary help and greetings are not blocked for staff: "%s"', async (word) => {
    expect(await say(as('staff'), word)).not.toContain(OWNER_ONLY_TEXT);
  });
  it.each(['sold 2 lace 50k cash', 'what should I post on my status today', 'my customer wants a discount on this gele', 'Femi paid me'])('ordinary conversation reaches the AI router, for staff and owners: "%s"', async (words) => {
    brain({ intent: 'ACKNOWLEDGE' });
    for (const role of ['staff', 'owner'] as const) {
      expect(classifyCommand(COMMAND_ROUTES, ctxFor(role === 'staff', words)), `"${words}" must not be a typed command`).toBeNull();
      const before = h.state.routeCalls.length;
      await say(as(role), words);
      expect(h.state.routeCalls.length, role).toBe(before + 1);
    }
  });
  it('a staff member\'s sentence about their shop is a sentence for the AI, not a rename command', async () => {
    brain({ intent: 'ACKNOWLEDGE' });
    const before = h.state.routeCalls.length;
    expect(await say(as('staff'), 'my shop is closed today')).not.toContain(OWNER_ONLY_TEXT);
    expect(h.state.routeCalls.length).toBe(before + 1);
  });
  it('a route that matches but finds nothing (an unknown product code) falls through to the AI', async () => {
    brain({ intent: 'ACKNOWLEDGE' });
    h.state.tables.products = [];
    const before = h.state.routeCalls.length;
    await say(as('staff'), 'UNB-ZZZ');
    expect(h.state.routeCalls.length).toBe(before + 1);
  });
  it('a promise to pay for someone who is not a customer falls through to the AI for the owner', async () => {
    brain({ intent: 'ACKNOWLEDGE' });
    h.state.tables.customers = [];
    const before = h.state.routeCalls.length;
    await say(as('owner'), 'Femi will pay Friday');
    expect(h.state.routeCalls.length).toBe(before + 1);
  });
});

// ═════════════════ 12. match functions are side-effect free ═════════════════
describe('every route\'s match function only reads the message text', () => {
  const CORPUS = [
    ...Object.values(ROUTE_EXAMPLES),
    'sold 2 lace 50k cash', 'hello there, how are you', 'my shop is closed today', 'cash', 'credit', 'invoice for Mama Tunde: 2 lace 50k', '', '   ', '?', '#fb', 'INV-014 PAID 50k cash',
    'a'.repeat(5000), 'Femi will pay tomorrow', 'statement for Mama Tunde', 'make a flyer for me', '😀😀😀', 'balance 5000 from Ada',
  ];
  /** The parsing helpers a match may call. Each is pure: text in, value out, reads nothing else. Anything else is a reviewed addition to this list. */
  const PURE_HELPERS = new Set(['parseQuoteCommand', 'parseAddressCommand', 'parsePayDetailsCommand', 'parseCalendarCommand', 'wantsFlyerHelp', 'parseCount', 'parseSplitCommand',
    'parseChaseCommand', 'parsePromise', 'watDateKey', 'parseBalanceCommand', 'isGreeting', 'parseHelpCommand', 'isUnnamed', 'tabsOn', 'parseTabCommand', 'parseSectionsCommand']);
  const STRING_METHODS = new Set(['match', 'test', 'includes', 'toUpperCase', 'toLowerCase', 'trim']);
  /** The code of a match without its string and regex literals (a pattern like /^close( the)?$/ is text, not a call to close()). */
  const codeOnly = (src: string) => src
    .replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g, "''")
    .replace(/\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\\n])+\/[a-z]*/g, '/re/');
  const calledNames = (src: string) => [...codeOnly(src).matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]!).filter((n) => n !== 'function' && n !== 'return' && n !== 'if');

  it('the source of each match calls nothing but text parsers, with no await, async, database, network or storage', () => {
    for (const r of COMMAND_ROUTES) {
      const src = codeOnly(r.match.toString());
      expect(src, `match of "${r.id}" must be synchronous and touch no service`).not.toMatch(/\bawait\b|\basync\b|\bdb\b|redis|fetch|supabase|\.rpc\b|\.insert\b|\.update\b|\.upsert\b|\.delete\b|setSession|updateBusiness|writeFile|readFile/);
      for (const name of calledNames(src)) expect(PURE_HELPERS.has(name) || STRING_METHODS.has(name), `match of "${r.id}" calls ${name}() which is not a reviewed pure helper`).toBe(true);
    }
  });
  it('running every match over a wide corpus, as staff and as owner, reads no data, writes nothing, calls nothing, and returns a plain value', () => {
    const touchedActor: string[] = [];
    const watch = (isStaff: boolean) => new Proxy({ isStaff, business: Object.freeze({ name: 'Bareeju Farms' }) }, { get: (t, p) => { if (p !== 'isStaff' && p !== 'business') touchedActor.push(String(p)); return (t as never)[p]; } });
    const sessionProxy = new Proxy({}, { get: (_t, p) => { touchedActor.push(`session.${String(p)}`); return undefined; } });
    const redisBefore = JSON.stringify([...h.state.redis]);
    const fetchBefore = (fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
    for (const route of COMMAND_ROUTES) for (const text of CORPUS) for (const staff of [true, false]) {
      const t = text.trim();
      const ctx = Object.freeze({ actor: watch(staff), t, upper: t.toUpperCase(), session: sessionProxy }) as never;
      const first = route.match(ctx);
      expect(first && typeof (first as { then?: unknown }).then === 'function', `match of "${route.id}" returned a promise`).toBeFalsy();
      expect(JSON.stringify(route.match(ctx)), `match of "${route.id}" gave two answers for "${text.slice(0, 40)}"`).toBe(JSON.stringify(first));
    }
    expect(h.state.log, 'no database read, RPC or write').toEqual([]);
    expect(JSON.stringify([...h.state.redis]), 'no cache change').toBe(redisBefore);
    expect((fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length, 'no network call').toBe(fetchBefore);
    expect(touchedActor, 'a match read something other than isStaff and the business name').toEqual([]);
  });
  it('a Promise returned from match never counts as a match (it would claim every message)', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const handler = vi.fn(() => null);
    (COMMAND_ROUTES as unknown[]).unshift({ id: 'async-match', match: async () => true, capability: 'use_help', run: handler });
    try {
      brain({ intent: 'ACKNOWLEDGE' });
      const before = h.state.routeCalls.length;
      await say(as('staff'), 'sold 2 lace 50k cash');
      expect(handler).not.toHaveBeenCalled();
      expect(h.state.routeCalls.length).toBe(before + 1);        // ordinary conversation still reaches the AI
      expect(spy).toHaveBeenCalled();
    } finally { COMMAND_ROUTES.shift(); spy.mockRestore(); }
  });
});

// ═════════════════ 13. route overlaps and ambiguous messages ═════════════════
describe('route shadowing: no earlier route captures a message meant for a later one', () => {
  const matching = (staff: boolean, t: string) => COMMAND_ROUTES.filter((r) => { try { return !!r.match(ctxFor(staff, t) as never); } catch { return false; } }).map((r) => r.id);

  it.each(Object.entries(ROUTE_EXAMPLES))('the example for "%s" matches that route and no other, for staff and for owners', (id, example) => {
    for (const staff of [true, false]) expect(matching(staff, example), `${staff ? 'staff' : 'owner'}: "${example}"`).toEqual([id]);
  });

  // Variants people really type: case, spacing, punctuation, a polite word. The first route that matches must still be the intended one.
  const VARIANTS: [string, string][] = [
    ['statement', 'STATEMENT'], ['statement', 'statement'], ['statement', '  Statement  '], ['statement-month', 'STATEMENT LAST MONTH'], ['statement-month', 'statement this month'], ['statement-month', 'Monthly statement.'],
    ['chase', 'chase'], ['chase', 'CHASE PIDGIN'], ['chase', '  Chase  '], ['who-owes', 'who dey owe me'], ['who-owes', 'WHO DEY OWE ME?'],
    ['my-clients', 'my customers'], ['win-back', 'win-back'], ['balance', 'balance of Mama Tunde'], ['balance', 'statement for Mama Tunde'], ['balance', 'BALANCE mama'],
    ['invoices', 'invoice'], ['invoices', 'my quotes'], ['invoice-action', 'inv 14 paid'], ['invoice-action', 'INV-014 cancel'], ['invoice-action', 'quote 5 extend 3'],
    ['help-text', 'help me'], ['help-text', 'HELP: my video did not come'], ['help-text', 'help statement'], ['help-text', 'help chase'], ['help-text', 'need help'],
    ['greeting', 'Hello!'], ['greeting', 'good morning'], ['flyer-help', 'make a flyer'], ['flyer-help', 'can you make a flyer for me'], ['flyer-help', 'I need a poster'],
    ['make-logo', 'make me a logo'], ['make-logo', 'MAKE LOGO'], ['receipt', 'receipt'], ['receipt', 'RECEIPT for Mama'], ['calendar', 'marketing calendar next month'],
    ['promo', 'promo'], ['undo', 'undo'], ['menu', '?'], ['product-card', 'unb-a1b'], ['theme', 'theme'], ['withdraw', 'cash out'], ['refer-wallet', 'wallet'],
  ];
  it.each(VARIANTS)('"%s" route: "%s" still reaches it first, for staff and owners', (id, text) => {
    for (const staff of [true, false]) expect(classifyCommand(COMMAND_ROUTES, ctxFor(staff, text))?.id, `${staff ? 'staff' : 'owner'}: "${text}"`).toBe(id);
  });

  it('an earlier STAFF-allowed route never swallows an owner-only command: for every staff route, each owner-only example matches only its own route', () => {
    const staffIds = new Set(STAFF_ROUTE_IDS);
    for (const [id, example] of Object.entries(ROUTE_EXAMPLES)) {
      if (staffIds.has(id)) continue;
      for (const staff of [true, false]) {
        const hits = matching(staff, example);
        expect(hits.filter((h) => staffIds.has(h)), `owner-only "${example}" is also matched by a staff-allowed route`).toEqual([]);
      }
    }
  });

  // The one real overlap found: "STATEMENT <word>" is matched by BALANCE (a customer lookup).
  it('"STATEMENT" alone is the weekly statement; "STATEMENT <filler>" is not a customer lookup', () => {
    for (const staff of [true, false]) {
      expect(classifyCommand(COMMAND_ROUTES, ctxFor(staff, 'STATEMENT'))?.id).toBe('statement');
      for (const filler of ['STATEMENT please', 'statement now', 'STATEMENT PDF', 'statement thanks', 'statement this week']) {
        expect(matching(staff, filler), `"${filler}" must not become a customer lookup`).not.toContain('balance');
      }
      expect(classifyCommand(COMMAND_ROUTES, ctxFor(staff, 'STATEMENT FOR Mama Tunde'))?.id).toBe('balance');
    }
  });
  it('"STATEMENT FOR <customer>" as staff is only a yes/no: no statement, no report, no amount, no money data read', async () => {
    h.state.tables.customers = CUSTOMERS;
    const r = await say(as('staff'), 'STATEMENT FOR Mama Tunde');
    expect(r).toContain('still owing'); expect(r).not.toMatch(/₦|25,?000|wa\.me|Balance to pay/);
    for (const rpc of ['ledger_summary', 'expenses_by_category', 'top_products']) expect(rpcCalled(rpc)).toBe(false);
    expect(touched('transactions')).toBe(false);
  });

  // Ordinary staff talk that sits next to owner-only commands.
  it('a staff member\'s "cash" or "credit" (how a customer paid) is conversation, not a wallet command; the owner\'s commands are unchanged', async () => {
    brain({ intent: 'ACKNOWLEDGE' });
    const staff = as('staff');
    for (const word of ['cash', 'Credit', 'CASH']) {
      const before = h.state.routeCalls.length;
      expect(await say(staff, word), word).not.toContain(OWNER_ONLY_TEXT);
      expect(h.state.routeCalls.length, word).toBe(before + 1);
    }
    for (const explicit of ['KEEP CASH', 'USE CREDIT']) expect(await say(staff, explicit)).toContain(OWNER_ONLY_TEXT);
    expect(classifyCommand(COMMAND_ROUTES, ctxFor(false, 'cash'))?.id).toBe('keep-cash');
    expect(classifyCommand(COMMAND_ROUTES, ctxFor(false, 'credit'))?.id).toBe('use-credit');
  });
  it('creating an invoice by talking is not the INVOICES list command: staff reach the AI, which allows creating', async () => {
    brain({ intent: 'ACKNOWLEDGE' });
    for (const words of ['invoice for Mama Tunde: 2 lace 50k each', 'make a quote for Ada, 3 bags of rice 45k', 'send Femi an invoice']) {
      expect(classifyCommand(COMMAND_ROUTES, ctxFor(true, words)), words).toBeNull();
      const before = h.state.routeCalls.length;
      await say(as('staff'), words);
      expect(h.state.routeCalls.length, words).toBe(before + 1);
    }
  });
  it('"my shop is closed today" does not rename a named shop; an unnamed shop can still say "my business is X"', async () => {
    brain({ intent: 'ACKNOWLEDGE' });
    const before = h.state.routeCalls.length;
    await say(as('owner'), 'my shop is closed today');
    expect(h.state.routeCalls.length).toBe(before + 1);
    expect(writes('businesses')).toEqual([]);
    expect(await say(as('owner', { name: 'My Business' }), 'my business is Ada Fabrics')).toContain('Ada Fabrics');
    expect(writes('businesses')[0]!.args).toMatchObject({ name: 'Ada Fabrics' });
    expect(await say(as('owner'), 'RENAME BUSINESS Ada Stores')).toContain('Ada Stores');
  });
  it('help about an owner-only topic is just help, for staff: "help statement" returns help text and reads no money data', async () => {
    const r = await say(as('staff'), 'help statement');
    expect(r).not.toContain(OWNER_ONLY_TEXT);
    expect(rpcCalled('ledger_summary')).toBe(false);
  });
});

// ═════════════════ 14. handlers that staff reach enforce the policy themselves ═════════════════
describe('staff-accessible handlers: BALANCE', () => {
  it('several customers match: staff get no names and no debt flags, just a request for the full name', async () => {
    h.state.tables.customers = [CUSTOMERS[0], { ...CUSTOMERS[0], id: 'c2', name: 'Baba Tunde', name_key: 'baba tunde', outstanding_debt_ngn: 0 }];
    const r = await say(as('staff'), 'BALANCE Tunde');
    expect(r).toContain('full name');
    expect(r).not.toMatch(/Mama|Baba|outstanding|owes|owing|₦/);
  });
  it('one match: only yes or no; never an amount, a date, a history, a link or a phone', async () => {
    h.state.tables.customers = CUSTOMERS;
    h.state.tables.transactions = batchRows([{ customer_id: 'c1' }]);
    for (const q of ['BALANCE Mama Tunde', 'balance of mama', 'STATEMENT FOR Mama']) {
      const r = await say(as('staff'), q);
      expect(r, q).toContain('still owing');
      expect(r, q).not.toMatch(/₦|\d{2,}|wa\.me|statement|Lace/i);
    }
    expect(touched('transactions')).toBe(false);          // no purchase history was even read
  });
  it('the owner still gets the full statement with the amount and a send link', async () => {
    h.state.tables.customers = CUSTOMERS; h.state.tables.transactions = batchRows([{ customer_id: 'c1' }], 'u-owner');
    const r = await say(as('owner'), 'BALANCE Mama Tunde');
    expect(r).toContain('₦25,000'); expect(r).toContain('wa.me');
  });
});

describe('staff-accessible handlers: receipts', () => {
  const credit = (over: Record<string, unknown> = {}) => batchRows([{ status: 'confirmed', customer_id: 'c1', total_amount_ngn: 50000, amount_paid_ngn: 20000, balance_due_ngn: 30000, customers: { name: 'Mama Tunde', phone_number: '2348031234567' }, ...over }]);
  it('a staff receipt shows only THIS sale\'s unpaid part, never the customer\'s total debt, and the customer record is not read for it', async () => {
    h.state.tables.customers = [{ ...CUSTOMERS[0], outstanding_debt_ngn: 99000 }]; h.state.tables.transactions = credit();
    const r = await press(as('staff'), 'RCPT:batch1');
    expect(r).toContain('Balance on this sale'); expect(r).toContain('30,000'); expect(r).not.toMatch(/99,?000|Balance remaining/);
    expect(touched('customers')).toBe(false);
    expect(h.state.pdfs).toHaveLength(1);
    expect(h.state.pdfs[0]).toMatchObject({ remainingBalance: 30000, balanceScope: 'entry' });
  });
  it('a staff PAYMENT receipt shows no balance at all', async () => {
    h.state.tables.customers = [{ ...CUSTOMERS[0], outstanding_debt_ngn: 99000 }];
    h.state.tables.transactions = credit({ tx_type: 'debt_repayment', description: 'Payment', total_amount_ngn: 20000, amount_paid_ngn: 20000, balance_due_ngn: 0 });
    const r = await press(as('staff'), 'RCPT:batch1');
    expect(r).not.toMatch(/Balance|99,?000/); expect(h.state.pdfs[0]).toMatchObject({ balanceScope: 'hidden' });
    expect(touched('customers')).toBe(false);
  });
  it('the owner\'s receipt keeps the customer\'s total balance', async () => {
    h.state.tables.customers = [{ ...CUSTOMERS[0], outstanding_debt_ngn: 99000 }]; h.state.tables.transactions = credit({}).map((t) => ({ ...t, logged_by_user_id: 'u-owner' }));
    const r = await press(as('owner'), 'RCPT:batch1');
    expect(r).toContain('Balance remaining'); expect(r).toContain('99,000');
    expect(h.state.pdfs[0]).toMatchObject({ remainingBalance: 99000, balanceScope: 'total' });
  });
  it('RECEIPT (typed) for staff picks only an entry THEY logged, even when somebody else\'s is newer', async () => {
    h.state.tables.transactions = [...credit({ batch_id: 'bOther', logged_by_user_id: 'u-someone-else', description: 'Other person sale' }), ...credit({ batch_id: 'bMine', description: 'My sale' })];
    const r = await say(as('staff'), 'RECEIPT');
    expect(r).toContain('My sale'); expect(r).not.toContain('Other person sale');
    h.state.pdfs = [];
    expect(await say(as('owner'), 'RECEIPT')).toContain('Other person sale');   // the owner's "latest" is simply the latest
  });
});

describe('staff-accessible handlers: undo', () => {
  it('UNDO reverses the staff member\'s OWN latest entry, not a newer one by somebody else, and the owner is told', async () => {
    h.state.tables.transactions = [...batchRows([{ status: 'confirmed', batch_id: 'bOther', confirmed_at: NOW() }], 'u-someone-else'), ...batchRows([{ status: 'confirmed', batch_id: 'bMine', confirmed_at: NOW(), description: 'My lace' }])];
    const r = await say(as('staff'), 'UNDO');
    expect(r).toContain('Reversed'); expect(r).not.toMatch(SECRETS);
    const undo = h.state.log.filter((e) => e.k === 'rpc' && e.name === 'undo_batch');
    expect(undo).toHaveLength(1); expect(undo[0]!.args).toMatchObject({ p_batch_id: 'bMine' });
    expect(sentTo(OWNER)).toContain('UNDID'); expect(sentTo(OWNER)).toContain('My lace');
  });
  it('with nothing of their own to undo, staff cannot touch other people\'s entries', async () => {
    h.state.tables.transactions = batchRows([{ status: 'confirmed', confirmed_at: NOW() }], 'u-someone-else');
    expect(await say(as('staff'), 'UNDO')).toContain('Nothing to undo');
    expect(rpcCalled('undo_batch')).toBe(false); expect(sentTo(OWNER)).toBe('');
  });
});

describe('staff-accessible handlers: product information', () => {
  it('the product card, the stock question and the dead-stock list show selling price and stock, never cost or margin', async () => {
    h.state.tables.products = [{ ...PRODUCTS[0], cost_price_ngn: 15000, previous_cost_price_ngn: 14000 }];
    const staff = as('staff');
    const card = await say(staff, 'UNB-7K2');
    brain({ intent: 'QUERY_BUSINESS', query: { kind: 'stock_level' } }); const stock = await say(staff, 'how much lace is left');
    brain({ intent: 'QUERY_BUSINESS', query: { kind: 'dead_stock' } }); const dead = await say(staff, 'what is not selling');
    for (const r of [card, stock, dead]) expect(r).not.toMatch(/15,?000|14,?000|cost|margin|profit/i);
    expect(card).toContain('20,000');
  });
});

describe('staff-accessible handlers: invoices', () => {
  const quote = { intent: 'CREATE_QUOTE', quote: { customer_name: 'Mama Tunde', lines: [{ item_name: 'Lace', quantity: 2, unit_price_ngn: 50000 }] } };
  const savedRow = { id: 'q1', business_id: BID, quote_no: 1, customer_name: 'Mama Tunde', customer_phone: null, lines: [{ item: 'Lace', qty: 2, unit: 50000 }], delivery_fee_ngn: 0, total_ngn: 100000, status: 'open', valid_until: null, note: null, payment_plan: null };
  it('staff can create an invoice, but get no stored phone number, no owner buttons, and no change to the customer record', async () => {
    h.state.tables.customers = CUSTOMERS; h.state.tables.quotes = [savedRow]; brain(quote);
    const r = await say(as('staff'), 'invoice for Mama Tunde 2 lace 50k each');
    expect(r).toContain('INV-'); expect(writes('quotes')).toHaveLength(1);
    expect(r).not.toMatch(/803 123 4567|8031234567/); expect(r).not.toMatch(/QPAID|QEXT|QCAN|Mark paid|Cancel invoice/);
    expect(writes('customers')).toEqual([]);
  });
  it('the owner\'s invoice still carries the stored phone and the owner buttons', async () => {
    h.state.tables.customers = CUSTOMERS; h.state.tables.quotes = [savedRow]; brain(quote);
    const r = await say(as('owner'), 'invoice for Mama Tunde 2 lace 50k each');
    expect(r).toMatch(/803 123 4567|8031234567/); expect(r).toContain('QPAID');
  });
  it('staff cannot list, mark paid, extend or cancel, by typing, by button, or by calling the functions', async () => {
    h.state.tables.quotes = [savedRow];
    const staff = as('staff');
    for (const t of ['INVOICES', 'INV-001 PAID', 'INV-001 EXTEND 3', 'INV-001 CANCEL']) expect(await say(staff, t), t).toMatch(/owner/i);
    for (const b of ['QPAID:q1', 'QPM:q1:cash:100', 'QEXT:q1', 'QCAN:q1']) expect(await press(staff, b), b).toMatch(/owner/i);
    expect(writes('quotes')).toEqual([]); expect(writes('transactions')).toEqual([]);
  });
});

describe('staff-accessible handlers: transfer screenshot checks', () => {
  const alert = { is_bank_alert: true, is_supplier_receipt: false, sender_name: 'Ada Obi', bank_name: 'GTBank', amount_ngn: 5000, session_id: '1'.repeat(30), timestamp_iso: new Date().toISOString(), anomalies: [] };
  const staffActor = () => { as('staff'); return { phone: STAFF, isStaff: true, user: { id: 'u-staff', full_name: 'Ngozi' }, business: business() } as never; };
  it('shows only what is on the screenshot and logs a pending sale; no business totals, customers or debts are read', async () => {
    const { bankAlertReply } = await import('../flows/ledger.js');
    h.state.tables.customers = [{ id: 'c9', business_id: BID, name: 'Ada Obi', name_key: 'ada obi', outstanding_debt_ngn: 12345, total_spent_ngn: 88888 }];   // the sender is already a customer who owes money
    const r = out(await bankAlertReply(staffActor(), alert as never, null));
    expect(r).toContain('Ada Obi'); expect(r).toContain('5,000'); expect(r).not.toMatch(SECRETS); expect(r).not.toMatch(/12,?345|88,?888/);
    for (const rpc of ['ledger_summary', 'expenses_by_category', 'top_products']) expect(rpcCalled(rpc)).toBe(false);
    expect(writes('transactions')).toHaveLength(1);
  });
  it('a repeated screenshot reveals only that it was seen before and when, not the earlier amount or customer', async () => {
    const { bankAlertReply } = await import('../flows/ledger.js');
    h.state.tables.customers = [{ id: 'c9', business_id: BID, name: 'Ada Obi', name_key: 'ada obi', outstanding_debt_ngn: 12345 }];
    h.state.tables.transactions = [{ business_id: BID, transaction_date: '2026-11-01T10:00:00Z', bank_session_id: alert.session_id, total_amount_ngn: 777777, description: 'Secret earlier sale', status: 'confirmed' }];
    const r = out(await bankAlertReply(staffActor(), alert as never, null));
    expect(r).toContain('already logged'); expect(r).not.toMatch(/777,?777|Secret earlier sale/);
  });
});

describe('staff-accessible handlers: the menu and welcome do not offer owner things', () => {
  it('the help menu hides the plan from staff and the welcome has no "Chase debts" button; the owner keeps both', async () => {
    const staff = as('staff');
    expect(await say(staff, 'MENU')).not.toMatch(/plan: /);
    const hello = await say(staff, 'hi');
    expect(hello).not.toContain('BTN_CHASE_DEBT'); expect(hello).not.toContain('MYMONEY'); expect(hello).toContain('HELP:more');
    expect(await say(as('owner'), 'MENU')).toMatch(/plan: /);
    const ownerHi = await say(as('owner'), 'hi');
    expect(ownerHi).toContain('"MYMONEY"'); expect(ownerHi).toContain('📊 My money today'); expect(ownerHi).not.toContain('BTN_CHASE_DEBT');
    expect(ownerHi).toContain('Ask me: _how much did I make today?_ Or tap *My money today*');
  });
  it('"My money today" gives the owner today\'s money (the same answer as asking), and staff get nothing from it', async () => {
    const mine = await press(as('owner'), 'MYMONEY');
    expect(rpcCalled('ledger_summary')).toBe(true); expect(mine).toMatch(/987,654/);
    h.state.log = [];
    const staff = await press(as('staff'), 'MYMONEY');
    expect(rpcCalled('ledger_summary')).toBe(false); expect(staff).not.toMatch(/987,654/);
  });
});

// ═════════════════ 15. the exact approved staff routes ═════════════════
const APPROVED_STAFF_ROUTES = ['add-buyer', 'balance', 'calendar', 'dashboard', 'flyer-help', 'greeting', 'help-text', 'how-to-use', 'menu', 'product-card', 'promo', 'receipt', 'support', 'tab', 'undo'];   // tab: room tabs. Staff run the front desk; cancelling a tab is owner-only INSIDE it (capability by command), and SECTIONS is its own owner-only route
/** Which routes can a staff member actually use? Decided by the route's own classification applied to its own example, not by a capability name list. */
const staffRouteIds = () => COMMAND_ROUTES.filter((r) => {
  const examples = r.id === 'invoice-action' ? ['INV-014 PAID', 'INV-014 EXTEND 3', 'INV-014 CANCEL'] : r.id === 'tab' ? ['ROOM 4 CHECKOUT', 'ROOM 4 CANCEL'] : [ROUTE_EXAMPLES[r.id]!];
  return examples.some((e) => { const hit = classifyCommand(COMMAND_ROUTES, ctxFor(true, e)); return !!hit && hit.id === r.id && can({ isStaff: true, business: business() as never }, hit.capability); });
}).map((r) => r.id).sort();

describe('the staff route allowlist is enforced by exact route id', () => {
  it('exactly these 15 routes are usable by staff (including the invoice routes, whose permission depends on the text)', () => {
    expect(APPROVED_STAFF_ROUTES).toHaveLength(15);   // 15th (Jan 2027): how-to-use, the same fixed guide as HELP, no business data in it
    expect(staffRouteIds()).toEqual([...APPROVED_STAFF_ROUTES].sort());
    expect([...STAFF_ROUTE_IDS, 'tab', 'dashboard'].sort()).toEqual([...APPROVED_STAFF_ROUTES].sort());   // 'tab' decides by the command typed (like the invoice routes), so it is not in the fixed-capability list
  });
  it('a new route that reuses a capability staff already have is NOT silently staff-accessible: the exact-id test fails until the approved list is changed on purpose', () => {
    (COMMAND_ROUTES as unknown[]).push({ id: 'sneaky-new-route', match: (c: { upper: string }) => c.upper === 'SNEAKY', capability: 'use_help', run: () => null });
    ROUTE_EXAMPLES['sneaky-new-route'] = 'SNEAKY';
    try {
      expect(staffRouteIds()).toContain('sneaky-new-route');                       // it IS staff-accessible (it reused use_help)...
      expect(staffRouteIds()).not.toEqual([...APPROVED_STAFF_ROUTES].sort());     // ...so the exact-id comparison above would fail
    } finally { COMMAND_ROUTES.pop(); delete ROUTE_EXAMPLES['sneaky-new-route']; }
  });
  it('a new route with a capability FUNCTION that resolves to a staff capability is caught too', () => {
    (COMMAND_ROUTES as unknown[]).push({ id: 'sneaky-fn-route', match: (c: { upper: string }) => c.upper === 'SNEAKY2', capability: () => 'record_sale', run: () => null });
    ROUTE_EXAMPLES['sneaky-fn-route'] = 'SNEAKY2';
    try { expect(staffRouteIds()).toContain('sneaky-fn-route'); } finally { COMMAND_ROUTES.pop(); delete ROUTE_EXAMPLES['sneaky-fn-route']; }
  });
  it('every route NOT in the approved list is refused to staff through the real router', async () => {
    for (const id of COMMAND_ROUTES.map((r) => r.id).filter((id) => !APPROVED_STAFF_ROUTES.includes(id))) {
      h.state.log = [];
      expect(await say(as('staff'), ROUTE_EXAMPLES[id]!), id).toMatch(/owner/i);
      expect(dataTouches(), id).toEqual([]);
    }
  });
});

// ═════════════════ 16. final pre-merge corrections ═════════════════
describe('a repeated transfer screenshot never reveals another business', () => {
  const SID = '9'.repeat(30);
  const alertFor = { is_bank_alert: true, is_supplier_receipt: false, sender_name: 'Ada Obi', bank_name: 'GTBank', amount_ngn: 5000, session_id: SID, timestamp_iso: new Date().toISOString(), anomalies: [] };
  const actorFor = (role: 'owner' | 'staff') => { as(role); h.state.tables.customers = [{ id: 'c9', business_id: BID, name: 'Ada Obi', name_key: 'ada obi', outstanding_debt_ngn: 0 }]; return { phone: role === 'owner' ? OWNER : STAFF, isStaff: role === 'staff', user: { id: role === 'owner' ? 'u-owner' : 'u-staff', full_name: 'X' }, business: business() } as never; };
  const OTHER_ROW = { business_id: 'OTHER-BIZ-9f3', business_name: 'Kemi Provisions Ikeja', transaction_date: '2026-11-02T09:00:00Z', bank_session_id: SID, status: 'confirmed', total_amount_ngn: 424242, description: 'Their secret sale' };
  const OWN_ROW = { business_id: BID, transaction_date: '2026-11-01T10:00:00Z', bank_session_id: SID, status: 'confirmed', total_amount_ngn: 5000, description: 'Our earlier sale' };
  const LEAKS = /another business|other business|another shop|other shop|elsewhere|OTHER-BIZ|Kemi|Ikeja|424,?242|secret sale|2026-11-02|recycled|fake/i;
  const reasonStored = () => String(((writes('transactions')[0]?.args as Record<string, unknown>[] | undefined)?.[0])?.ocr_fraud_reason ?? '');

  it.each(['owner', 'staff'] as const)('%s: a screenshot already submitted by ANOTHER business gets the neutral warning and nothing about them', async (role) => {
    const { bankAlertReply, DUPLICATE_SCREENSHOT_WARNING } = await import('../flows/ledger.js');
    h.state.tables.transactions = [OTHER_ROW];
    const r = out(await bankAlertReply(actorFor(role), alertFor as never, null));
    expect(r).toContain(DUPLICATE_SCREENSHOT_WARNING);
    expect(DUPLICATE_SCREENSHOT_WARNING).toBe('This transfer screenshot has already been submitted. Please verify the payment independently.');
    expect(r).toContain('Be careful');                                         // the fraud protection is unchanged: still a hard red flag
    expect(r).not.toContain('look valid'); expect(r).not.toMatch(LEAKS);
    const batch = (writes('transactions')[0]!.args as Record<string, unknown>[])[0]!;
    expect(batch.ocr_fraud_flag).toBe(true);                                   // and the pending entry is still flagged in the ledger
    expect(reasonStored()).toContain(DUPLICATE_SCREENSHOT_WARNING); expect(reasonStored()).not.toMatch(LEAKS);
  });
  it('the submitting business still gets a useful duplicate warning with ITS OWN date', async () => {
    const { bankAlertReply } = await import('../flows/ledger.js');
    h.state.tables.transactions = [OWN_ROW];
    const r = out(await bankAlertReply(actorFor('owner'), alertFor as never, null));
    expect(r).toContain('already logged on 2026-11-01'); expect(r).toContain('Be careful'); expect(r).not.toMatch(LEAKS);
  });
  it('when BOTH this business and another hold the screenshot, the warning is about this business\'s own entry', async () => {
    const { bankAlertReply } = await import('../flows/ledger.js');
    h.state.tables.transactions = [OTHER_ROW, OWN_ROW];                       // the other business is listed first
    const r = out(await bankAlertReply(actorFor('owner'), alertFor as never, null));
    expect(r).toContain('already logged on 2026-11-01'); expect(r).not.toMatch(LEAKS);
  });
  it('a screenshot nobody has submitted still passes verification normally', async () => {
    const { bankAlertReply } = await import('../flows/ledger.js');
    h.state.tables.transactions = [{ ...OTHER_ROW, bank_session_id: 'a-different-session' }];
    const r = out(await bankAlertReply(actorFor('staff'), alertFor as never, null));
    expect(r).toContain('Screenshot looks consistent'); expect(r).toContain('look valid'); expect(r).not.toContain('Be careful');
    expect((writes('transactions')[0]!.args as Record<string, unknown>[])[0]!.ocr_fraud_flag).toBe(false);
  });
});

describe('staff receipts mask the customer\'s stored phone number', () => {
  const credit = (over: Record<string, unknown> = {}) => batchRows([{ status: 'confirmed', customer_id: 'c1', total_amount_ngn: 50000, amount_paid_ngn: 20000, balance_due_ngn: 30000, customers: { name: 'Mama Tunde', phone_number: '2348031234567' }, ...over }]);
  const DIGITS = /803\s?123\s?4567|8031234567|2348031234567|0803/;

  it('maskPhone keeps only the last two digits and handles missing numbers', async () => {
    const { maskPhone, displayPhone } = await import('../lib/phone.js');
    expect(maskPhone(displayPhone('2348031234567'))).toBe('**** *** **67');
    expect(maskPhone(null)).toBeNull(); expect(maskPhone('')).toBeNull(); expect(maskPhone('7')).toBeNull();
  });
  it('button path (RCPT): the PDF shows the customer\'s name and a masked number, and no digit of the stored number reaches the staff member', async () => {
    h.state.tables.customers = CUSTOMERS; h.state.tables.transactions = credit();
    const r = await press(as('staff'), 'RCPT:batch1');
    expect(h.state.pdfs).toHaveLength(1);
    expect(h.state.pdfs[0]).toMatchObject({ customerName: 'Mama Tunde', customerPhone: '**** *** **67', receiptNumber: expect.any(String) });
    expect(JSON.stringify(h.state.pdfs[0]!.lines)).toContain('Lace');          // the receipt still identifies the transaction
    expect(r).toContain('Mama Tunde'); expect(r).not.toMatch(DIGITS); expect(JSON.stringify(h.state.pdfs[0])).not.toMatch(DIGITS);
  });
  it('typed path (RECEIPT <name>): same masking', async () => {
    h.state.tables.customers = CUSTOMERS; h.state.tables.transactions = credit();
    const r = await say(as('staff'), 'RECEIPT Mama');
    expect(h.state.pdfs[0]).toMatchObject({ customerName: 'Mama Tunde', customerPhone: '**** *** **67' });
    expect(r).not.toMatch(DIGITS); expect(JSON.stringify(h.state.pdfs[0])).not.toMatch(DIGITS);
  });
  it('typed path (plain RECEIPT): same masking', async () => {
    h.state.tables.customers = CUSTOMERS; h.state.tables.transactions = credit();
    await say(as('staff'), 'RECEIPT');
    expect(h.state.pdfs[0]).toMatchObject({ customerPhone: '**** *** **67' });
  });
  it('a payment receipt for staff is masked too', async () => {
    h.state.tables.customers = CUSTOMERS;
    h.state.tables.transactions = credit({ tx_type: 'debt_repayment', description: 'Payment', total_amount_ngn: 20000, amount_paid_ngn: 20000, balance_due_ngn: 0 });
    await press(as('staff'), 'RCPT:batch1');
    expect(h.state.pdfs[0]).toMatchObject({ customerPhone: '**** *** **67' });
  });
  it('a customer with no stored number still gets a receipt, with no phone line', async () => {
    h.state.tables.customers = CUSTOMERS; h.state.tables.transactions = credit({ customers: { name: 'Mama Tunde', phone_number: null } });
    await press(as('staff'), 'RCPT:batch1');
    expect(h.state.pdfs[0]!.customerPhone).toBeNull(); expect(h.state.pdfs[0]).toMatchObject({ customerName: 'Mama Tunde' });
  });
  it('owners are unchanged: both paths show the full number', async () => {
    h.state.tables.customers = CUSTOMERS;
    h.state.tables.transactions = credit().map((t) => ({ ...t, logged_by_user_id: 'u-owner' }));
    await press(as('owner'), 'RCPT:batch1');
    await say(as('owner'), 'RECEIPT Mama');
    expect(h.state.pdfs).toHaveLength(2);
    for (const p of h.state.pdfs) expect(p).toMatchObject({ customerName: 'Mama Tunde', customerPhone: '0803 123 4567' });
  });
});

// ═════════════════ 17. room tabs: switched on per shop, and who may do what ═════════════════
import { buttonCapability, requiredCapabilities as reqCaps, TAB_ACTION_CAPABILITY } from '../lib/permissions.js';
describe('room tabs: off for every shop that was not switched on, and a clear line for staff', () => {
  const ctx = (staff: boolean, raw: string, tabs: boolean) => ({ actor: { isStaff: staff, phone: staff ? STAFF : OWNER, user: { id: 'u' }, business: business({ tabs_enabled: tabs }) } as never, t: raw, upper: raw.toUpperCase(), session: {} as never });
  it('with tabs OFF, a room command is nothing special (it goes on to the normal handling)', () => {
    for (const raw of ['ROOM 4 CHECKOUT', 'OPEN ROOM 4 Mr Okon 3 nights 30k a night', 'ROOM 4 ordered 2 jollof 6k', 'TABS', 'SECTIONS', 'SECTIONS WEEK']) {
      const hit = classifyCommand(COMMAND_ROUTES, ctx(false, raw, false));
      expect(hit?.id, raw).not.toBe('tab'); expect(hit?.id, raw).not.toBe('sections');
    }
  });
  it('with tabs ON, the same commands are tab commands', () => {
    for (const raw of ['ROOM 4 CHECKOUT', 'OPEN ROOM 4 Mr Okon', 'ROOM 4 ordered 2 jollof 6k', 'TABS']) expect(classifyCommand(COMMAND_ROUTES, ctx(false, raw, true))?.id, raw).toBe('tab');
    expect(classifyCommand(COMMAND_ROUTES, ctx(false, 'SECTIONS', true))?.id).toBe('sections');
  });
  it('staff may open, add, deposit, look and check out; only the owner may cancel a tab or see the section totals', () => {
    const cap = (raw: string) => classifyCommand(COMMAND_ROUTES, ctx(true, raw, true))!.capability;
    for (const raw of ['OPEN ROOM 4 Mr Okon', 'ROOM 4 ordered 2 jollof 6k', 'ROOM 4 deposit 20k', 'ROOM 4', 'TABS', 'ROOM 4 CHECKOUT', 'ROOM 4 name Ada', 'ROOM 4 phone 08031234567']) expect(can({ isStaff: true, business: business() as never }, cap(raw)), raw).toBe(true);
    for (const raw of ['CANCEL ROOM 4', 'SECTIONS']) expect(can({ isStaff: true, business: business() as never }, cap(raw)), raw).toBe(false);
  });
  it('spoken (the router\'s TAB intent) is decided by the action, and an unknown or missing action is refused to staff', () => {
    const staff = { isStaff: true, business: business() as never };
    for (const a of ['open', 'charge', 'deposit', 'show', 'checkout', 'remove']) expect(reqCaps({ intent: 'TAB', tab: { action: a } }).every((c) => can(staff, c)), a).toBe(true);
    for (const a of ['cancel', 'delete', '', undefined]) expect(reqCaps({ intent: 'TAB', tab: { action: a } }).every((c) => can(staff, c)), String(a)).toBe(false);
    expect(reqCaps({ intent: 'TAB', tab: null }).every((c) => can(staff, c))).toBe(false);
    expect(Object.keys(TAB_ACTION_CAPABILITY).sort()).toEqual(['cancel', 'charge', 'checkout', 'deposit', 'open', 'remove', 'show']);
  });
  it('the plain-words commands reach the same routes as the old ones (and staff keep their permissions)', () => {
    const route = (raw: string, staff = false) => classifyCommand(COMMAND_ROUTES, ctx(staff, raw, false))?.id;
    for (const raw of ['ASK FOR MONEY', 'GET MY MONEY', 'CHASE', 'ask for my money pidgin']) expect(route(raw), raw).toBe('chase');
    for (const raw of ['BRING BACK', 'bring back customers', 'WIN BACK', 'WINBACK']) expect(route(raw), raw).toBe('win-back');
    expect(can({ isStaff: true, business: business() as never }, classifyCommand(COMMAND_ROUTES, ctx(true, 'ASK FOR MONEY', false))!.capability)).toBe(false);   // owner only, as CHASE always was
    expect(can({ isStaff: true, business: business() as never }, classifyCommand(COMMAND_ROUTES, ctx(true, 'BRING BACK', false))!.capability)).toBe(false);
  });
  it('the checkout buttons are staff-usable, with the same permission as typing CHECKOUT', () => { expect(buttonCapability('TABPM:abc:cash')).toBe('tab_checkout'); expect(can({ isStaff: true, business: business() as never }, 'tab_checkout')).toBe(true); });
});
