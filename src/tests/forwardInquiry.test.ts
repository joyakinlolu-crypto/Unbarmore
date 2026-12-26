/** Forward as inquiry: a forwarded message is recorded as an inquiry (no name needed), or the owner is asked; names arrive later by text or a shared contact. Real router, fake records. (harness from catchupDates) CATCH-UP SLICE 1: DATES. Naming the day in a message, DATE / the 📅 button on the waiting card, and keeping the day through Edit, proven through the REAL router (harness copied from priceWarningRouter.test.ts). */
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

import { GENERIC_REPLY, labelOf, nudgeText, previewOf, safeSuggestedReply } from '../lib/inquiry.js';
import { dueInquiries, winInquiriesFor } from '../flows/inquiry.js';
import { composeMorning, type MorningFacts } from '../flows/morning.js';
import { isForwarded } from '../flows/forwardInquiry.js';

const fwd = (from: string, body: string) => ({ from, id: `m${++seq}`, type: 'text', timestamp: String(Math.floor(Date.now() / 1000)), text: { body }, context: { forwarded: true } }) as never;
const forward = async (from: string, body: string) => out(await handle(fwd(from, body), null));
const contact = (from: string, name: string, phone: string) => ({ from, id: `m${++seq}`, type: 'contacts', timestamp: String(Math.floor(Date.now() / 1000)), contacts: [{ name: { formatted_name: name }, phones: [{ phone, wa_id: phone.replace(/\D/g, '') }] }] }) as never;
const sentCtx = () => h.state.routeCalls[0] as unknown as { forwarded?: boolean; text?: string };
const insertArgs = () => writes('inquiries').find((w) => w.op === 'insert')?.args as Record<string, unknown> | undefined;
const updates = () => writes('inquiries').filter((w) => w.op === 'update').map((w) => w.args as Record<string, unknown>);
const Q0 = (over: Record<string, unknown> = {}) => ({ id: 'q1', business_id: BID, customer_name: null, customer_key: null, customer_phone: null, item: 'ankara gown size 14', quoted_ngn: null, status: 'open', created_at: '2026-12-05T10:00:00Z', next_follow_up_on: '2026-12-07', nudges_sent: 0, ...over });
const tokenOf = (r: string) => /FWD:inq:([0-9a-f-]+)/.exec(r)![1]!;

describe('pure pieces', () => {
  it('knows a forwarded message from the flags WhatsApp sets', () => {
    expect(isForwarded({ context: { forwarded: true } })).toBe(true); expect(isForwarded({ context: { frequently_forwarded: true } })).toBe(true);
    expect(isForwarded({ context: {} })).toBe(false); expect(isForwarded({})).toBe(false);
  });
  it('the suggested reply may use only what the customer wrote: an invented price, discount or deadline is replaced by a safe reply', () => {
    const msg = 'Good evening, how much is the ankara gown?';
    expect(safeSuggestedReply('Good evening! Thank you for asking. I will confirm the price and get back to you shortly.', msg)).toMatch(/confirm the price/);
    expect(safeSuggestedReply('It is ₦45,000 only', msg)).toBe(GENERIC_REPLY);
    expect(safeSuggestedReply('Special offer today only, 20% off!', msg)).toBe(GENERIC_REPLY);
    expect(safeSuggestedReply('Yes, 2 pieces at 50,000 is fine', 'I want 2 pieces, can you do 50,000?')).toMatch(/50,000/);
    expect(safeSuggestedReply('The price is ₦30,000', 'how much', 30_000)).toMatch(/30,000/);        // the price the owner gave is allowed
    expect(safeSuggestedReply('', msg)).toBe(GENERIC_REPLY); expect(safeSuggestedReply(undefined, msg)).toBe(GENERIC_REPLY);
  });
  it('an unnamed inquiry is called "Someone", and its message has no name in the greeting', () => {
    expect(labelOf({ customer_name: null })).toBe('Someone'); expect(labelOf({ customer_name: '  ' })).toBe('Someone'); expect(labelOf({ customer_name: 'Ada' })).toBe('Ada');
    expect(nudgeText({ customer: null, item: 'rice', quotedNgn: 30_000, nudge: 1, business: 'Acenook' })).toBe('Good day, this is Acenook. I am checking if you are still interested in the rice at ₦30,000. I can keep it for you. Just let me know. Thank you.');
    expect(previewOf('  a   b  ', 90)).toBe('a b'); expect(previewOf('x'.repeat(200), 50).length).toBe(50);
  });
});

describe('forwarding a message', () => {
  beforeEach(() => { as('owner'); session('IDLE', {}, OWNER); h.state.tables.inquiries = [Q0({ id: 'q9', next_follow_up_on: '2027-01-01' })]; });

  it('a customer asking about something: saved with NO name needed, a reply to send, the follow-up day, a Remove button, and a gentle "who is this?"', async () => {
    brain({ intent: 'RECORD_INQUIRY', inquiry: { item: 'ankara gown size 14', suggested_reply: 'Good evening! Thank you for asking. I will confirm the price and get back to you shortly.' } });
    const r = await forward(OWNER, 'Good evening, how much is the ankara gown size 14?');
    expect(sentCtx().forwarded).toBe(true);                                                   // the router was told it is forwarded
    expect(r).toMatch(/Saved:\* someone asked about ankara gown size 14/); expect(r).toMatch(/follow up on \*Wednesday 9 Dec/);
    expect(r).toMatch(/You can reply with/); expect(r).toMatch(/I will confirm the price and get back to you shortly/);
    expect(r).toMatch(/Who is this\? \*Optional/); expect(buttons(r)).toEqual(['INQX:q9']);
    expect(insertArgs()).toMatchObject({ customer_name: null, forwarded: true, item: 'ankara gown size 14', snippet: 'Good evening, how much is the ankara gown size 14?', source: 'text' });
    expect(touched('transactions')).toBe(false);
  });

  it('an invented price in the suggested reply never reaches the owner', async () => {
    brain({ intent: 'RECORD_INQUIRY', inquiry: { item: 'ankara gown', suggested_reply: 'Hello! It is ₦45,000 and we have only 2 left today.' } });
    const r = await forward(OWNER, 'how much is the ankara gown?');
    expect(r).not.toMatch(/45,000/); expect(r).toMatch(/Let me confirm the details and get back to you shortly/);
  });

  it('a name inside the forwarded message is kept; none is invented', async () => {
    brain({ intent: 'RECORD_INQUIRY', inquiry: { customer_name: 'Chinedu', item: '3 bags of rice', customer_message: 'Chinedu here, price of 3 bags of rice?' } });
    const r = await forward(OWNER, 'Chinedu here, price of 3 bags of rice?');
    expect(insertArgs()).toMatchObject({ customer_name: 'Chinedu', customer_key: 'chinedu' }); expect(r).not.toMatch(/Who is this/);
  });

  it('a forwarded message that LOOKS like a command is not run as one (a customer writing "PLANS")', async () => {
    brain({ intent: 'UNCLEAR_FORWARD' });
    const r = await forward(OWNER, 'PLANS');
    expect(r).not.toMatch(/Unbarmore plans/); expect(r).toMatch(/Is this from a customer asking about something you sell/);
  });

  it('not sure what it is: it ASKS, quoting the message, with two taps; nothing is saved yet', async () => {
    brain({ intent: 'UNCLEAR_FORWARD' });
    const r = await forward(OWNER, 'Thank you so much, God bless your business');
    expect(r).toMatch(/You forwarded a message/); expect(r).toMatch(/“Thank you so much, God bless your business”/); expect(r).toMatch(/Is this from a customer asking about something you sell/);
    expect(buttons(r)).toEqual([expect.stringMatching(/^FWD:inq:/), expect.stringMatching(/^FWD:no:/)]); expect(insertArgs()).toBeUndefined();
  });

  it('"Yes, an inquiry" saves what was forwarded (no second forward needed); "No" leaves it; an old question says to forward again', async () => {
    brain({ intent: 'UNCLEAR_FORWARD' });
    const ask = await forward(OWNER, 'Do you have size 14 in blue?');
    const token = tokenOf(ask);
    const yes = await press(OWNER, `FWD:inq:${token}`);
    expect(yes).toMatch(/Saved\* their message: “Do you have size 14 in blue\?”/); expect(insertArgs()).toMatchObject({ customer_name: null, forwarded: true, snippet: 'Do you have size 14 in blue?' });
    expect(await press(OWNER, `FWD:inq:${token}`)).toMatch(/expired/);                          // used once
    brain({ intent: 'UNCLEAR_FORWARD' }); h.state.log = [];
    const ask2 = await forward(OWNER, 'happy new year');
    expect(await press(OWNER, `FWD:no:${tokenOf(ask2).length ? /FWD:no:([0-9a-f-]+)/.exec(ask2)![1]! : ''}`)).toMatch(/left it alone/); expect(insertArgs()).toBeUndefined();
  });

  it('a customer saying they have PAID is not turned into a sale: the owner is asked', async () => {
    brain({ intent: 'LOG_TRANSACTION', transactions: [{ type: 'sale', item_name: 'Lace', quantity: 2, unit_price_ngn: 25_000, amount_ngn: 50_000, amount_paid_ngn: 50_000, payment_method: 'transfer', customer_name: null }] });
    const r = await forward(OWNER, 'I have sent the 50k for the lace');
    expect(r).toMatch(/Is this from a customer/); expect(touched('transactions')).toBe(false);
  });

  it('staff cannot add to the owner\'s pipeline by forwarding', async () => {
    as('staff'); session('IDLE', {}, STAFF); brain({ intent: 'RECORD_INQUIRY', inquiry: { item: 'rice' } });
    const r = await forward(STAFF, 'how much is rice');
    expect(insertArgs()).toBeUndefined(); expect(r).not.toMatch(/Saved/);
  });
});

describe('who is this? (always optional)', () => {
  beforeEach(() => {
    as('owner'); session('IDLE', {}, OWNER); h.state.tables.inquiries = [Q0()];
    h.state.redis.set('inqname:' + OWNER, 'q1');                                                 // the bot has just asked about q1
  });
  it('a typed name goes to that inquiry', async () => {
    const r = await say(OWNER, 'Chinedu Okafor');
    expect(updates()[0]).toMatchObject({ customer_name: 'Chinedu Okafor', customer_key: 'chinedu okafor' }); expect(r).toContain('✅ *All saved.* Chinedu Okafor asked about ankara gown size 14.'); expect(r).toContain('I will remind you on *Monday 7 Dec*.'); expect(r).not.toContain('tap-to-send'); expect(h.state.redis.has('inqname:' + OWNER)).toBe(false);
  });
  it('a name and number together, or a number alone, are both fine', async () => {
    await say(OWNER, 'Chinedu 0803 123 4567');
    expect(updates()[0]).toMatchObject({ customer_name: 'Chinedu', customer_phone: '2348031234567' });
    h.state.redis.set('inqname:' + OWNER, 'q1'); h.state.log = [];
    const r = await say(OWNER, '08031234567');
    expect(updates()[0]).toMatchObject({ customer_phone: '2348031234567' }); expect(updates()[0]).not.toHaveProperty('customer_name'); expect(r).toMatch(/tap-to-send link/);
  });
  it('a shared contact card gives both', async () => {
    const r = out(await handle(contact(OWNER, 'Chinedu Okafor', '+234 803 123 4567'), null));
    expect(updates()[0]).toMatchObject({ customer_name: 'Chinedu Okafor', customer_phone: '2348031234567' }); expect(r).toContain('✅ *All saved.* Chinedu Okafor asked about ankara gown size 14.'); expect(r).toContain('*Monday 7 Dec*, with a tap-to-send link.'); expect(r).toContain('Anything else about them? Just send it. If not, you are done.');
  });
  it('something that is not a name is NOT swallowed: a normal question still goes to the AI', async () => {
    brain({ intent: 'QUERY_BUSINESS', query: { kind: 'profit', period: 'today' } });
    await say(OWNER, 'what is my profit today');
    expect(updates()).toEqual([]);
  });
  it('a contact card with nothing waiting is thanked, not an error', async () => {
    h.state.redis.clear(); h.state.tables.inquiries = [];
    expect(out(await handle(contact(OWNER, 'Ada', '08031234567'), null))).toMatch(/Thanks for the contact/);
  });
  it('the owner can simply ignore the question: the inquiry stays, unnamed, and is still followed up', async () => {
    const due = await dueInquiries({ id: BID, name: 'Acenook' }, '2026-12-07');
    expect(due).toHaveLength(1); expect(due[0]!.link).toBeNull();
    const base = { businessName: 'Acenook', yesterday: null, debts: [], quiet: [], lowStock: [], unconfirmed: 0, productsUpdated: 0, customersAdded: 0, isMonday: false, praise: null, appNudge: null, inquiries: due } as unknown as MorningFacts;
    const t = composeMorning(base).lines.join('\n');
    expect(t).toMatch(/Someone asked about ankara gown size 14, 2 days ago/); expect(t).toMatch(/Start with this one\.\* Someone asked about the ankara gown size 14/); expect(t).toMatch(/No name or number for this one. Open that chat and send:_ "Good day, this is Acenook/);
  });
  it('a sale to somebody never closes an inquiry that has no name (it would be a guess)', async () => {
    expect(await winInquiriesFor(BID, [{ name: 'Ada', amount: 14_000 }])).toEqual([]);
    expect(updates()).toEqual([]);
  });
});

describe('a forwarded message that is not the question itself (the guest-house recording)', () => {
  const MSG = 'Office has closed since 18 December to resume Jan 4.';
  // the recording was made on Thursday 24 Dec 2026, 6 PM in Lagos
  beforeEach(() => { vi.setSystemTime(new Date('2026-12-24T17:03:00Z')); as('owner'); session('IDLE', {}, OWNER); h.state.tables.inquiries = [Q0({ id: 'q9' })]; });

  it('the reminder goes on the day in their message (Mon 4 Jan), not the usual two days (Sat 26 Dec); their words are shown as their message, not as what they asked for', async () => {
    brain({ intent: 'UNCLEAR_FORWARD' });
    const yes = await press(OWNER, `FWD:inq:${tokenOf(await forward(OWNER, MSG))}`);
    expect(insertArgs()).toMatchObject({ next_follow_up_on: '2027-01-04', snippet: MSG, forwarded: true });
    expect(yes).toContain('Monday 4 Jan*, the day in their message'); expect(yes).not.toContain('26 Dec');
    expect(yes).toContain('Saved* their message: “Office has closed'); expect(yes).not.toMatch(/someone asked about Office/);
    expect(yes).toContain('Who is this, and what did they want?'); expect(yes).toContain('They asked about honey');
  });

  it('then "They asked about using Unbarmore in thier guest house" goes on THAT enquiry (no welcome message), and the date stays', async () => {
    brain({ intent: 'UNCLEAR_FORWARD' });
    await press(OWNER, `FWD:inq:${tokenOf(await forward(OWNER, MSG))}`);
    h.state.tables.inquiries = [Q0({ id: h.state.redis.get(`inqname:${OWNER}`) as string, item: MSG, next_follow_up_on: '2027-01-04' })]; h.state.log = []; h.state.routeCalls = [];
    const r = await say(OWNER, 'They asked about using Unbarmore in thier guest house');
    expect(updates()).toEqual([{ item: 'using Unbarmore in thier guest house' }]);
    expect(r).toContain('they asked about *using Unbarmore in thier guest house*'); expect(r).toContain('Monday 4 Jan'); expect(r).not.toMatch(/Hello, /);
    expect(h.state.routeCalls).toHaveLength(0);                        // the AI was not asked to guess
    expect(r).toContain('Who is this?');                               // still no name: it can still be given
  });

  it('a name leading the sentence is kept too ("Mrs Ade asked for 3 jars of honey"); a plain name still works as before', async () => {
    brain({ intent: 'UNCLEAR_FORWARD' });
    await press(OWNER, `FWD:inq:${tokenOf(await forward(OWNER, 'Good evening'))}`);
    const id = h.state.redis.get(`inqname:${OWNER}`) as string;
    h.state.tables.inquiries = [Q0({ id })]; h.state.log = [];
    await say(OWNER, 'Mrs Ade asked for 3 jars of honey');
    expect(updates()[0]).toMatchObject({ item: '3 jars of honey', customer_name: 'Mrs Ade' });
    expect(h.state.redis.has(`inqname:${OWNER}`)).toBe(false);          // named: not waiting any more
  });

  it('no day in the message: the usual two days; a day already gone is not used', async () => {
    brain({ intent: 'UNCLEAR_FORWARD' });
    await press(OWNER, `FWD:inq:${tokenOf(await forward(OWNER, 'We have been closed since 18 December'))}`);
    expect(insertArgs()).toMatchObject({ next_follow_up_on: '2026-12-26' });
  });

  it('a sale typed while it waits is still a sale', async () => {
    brain({ intent: 'UNCLEAR_FORWARD' });
    await press(OWNER, `FWD:inq:${tokenOf(await forward(OWNER, MSG))}`); h.state.log = [];
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(2, 7000, null)] });
    await say(OWNER, 'sold 2 honey 14k cash to Ada, she wants 1 more'); expect(updates()).toHaveLength(0);
  });
});

describe('reading a later day from their words', () => {
  it('finds the earliest day ahead, ignores days gone, and never reads 4/1', async () => {
    const { laterDayIn } = await import('../lib/inquiry.js');
    const T = '2026-12-24';
    expect(laterDayIn('Office has closed since 18 December to resume Jan 4.', T)).toBe('2027-01-04');
    expect(laterDayIn('we resume on 4th January', T)).toBe('2027-01-04');
    expect(laterDayIn('call me Monday', T)).toBe('2026-12-28');
    expect(laterDayIn('tomorrow please', T)).toBe('2026-12-25');
    expect(laterDayIn('closed since 18 December', T)).toBeNull();
    expect(laterDayIn('see you 4/1', T)).toBeNull();
    expect(laterDayIn('How much is honey?', T)).toBeNull();
    expect(laterDayIn('back on 31 January', T)).toBeNull();            // more than 30 days ahead: the usual reminder
  });
});

describe('"All saved": the one closing summary, and "anything else?"', () => {
  const MSG = 'Office has closed since 18 December to resume Jan 4.';
  beforeEach(() => { vi.setSystemTime(new Date('2026-12-24T17:03:00Z')); as('owner'); session('IDLE', {}, OWNER); h.state.tables.inquiries = [Q0({ id: 'q9' })]; });
  const forwardedRow = (over: Record<string, unknown> = {}) => Q0({ id: 'q9', item: MSG, snippet: MSG, forwarded: true, next_follow_up_on: '2027-01-04', ...over });

  it('what they asked, then the contact: the contact reply is the summary (with the tap-to-send link)', async () => {
    brain({ intent: 'UNCLEAR_FORWARD' }); await press(OWNER, `FWD:inq:${tokenOf(await forward(OWNER, MSG))}`);
    h.state.tables.inquiries = [forwardedRow()];
    const a = await say(OWNER, 'They asked about using Unbarmore in their guest house');
    expect(a).not.toContain('All saved');                                      // no name yet: not finished
    h.state.tables.inquiries = [forwardedRow({ item: 'using Unbarmore in their guest house' })];
    const r = out(await handle(contact(OWNER, 'Mr Bayo', '+234 803 123 4567'), null));
    expect(r).toContain('✅ *All saved.* Mr Bayo asked about using Unbarmore in their guest house.');
    expect(r).toContain('📅 I will remind you on *Monday 4 Jan*, with a tap-to-send link.');
    expect(r).toContain('Anything else about them? Just send it. If not, you are done.');
    expect(buttons(r)).toEqual(['INQX:q9']); expect(h.state.redis.get(`inqmore:${OWNER}`)).toBe('q9');
  });

  it('the other order: the name first (only their forwarded words so far) asks what they wanted; then the summary', async () => {
    brain({ intent: 'UNCLEAR_FORWARD' }); await press(OWNER, `FWD:inq:${tokenOf(await forward(OWNER, MSG))}`);
    h.state.tables.inquiries = [forwardedRow()];
    const a = await say(OWNER, 'Mr Bayo');
    expect(a).not.toContain('All saved'); expect(a).toContain('What did they want?'); expect(h.state.redis.get(`inqname:${OWNER}`)).toBe('q9');
    h.state.tables.inquiries = [forwardedRow({ customer_name: 'Mr Bayo' })];
    const r = await say(OWNER, 'They asked about using Unbarmore in their guest house');
    expect(r).toContain('✅ *All saved.* Mr Bayo asked about using Unbarmore in their guest house.'); expect(r).toContain('*Monday 4 Jan*.');
  });

  it('"he wants 3 rooms" after the summary is added as a note; a sale, a question or a command is not', async () => {
    h.state.redis.set(`inqmore:${OWNER}`, 'q9'); h.state.tables.inquiries = [forwardedRow({ customer_name: 'Mr Bayo', item: 'guest house', note: null })];
    const r = await say(OWNER, 'he wants 3 rooms');
    expect(updates()).toEqual([{ note: 'he wants 3 rooms' }]); expect(r).toContain('Added to Mr Bayo enquiry: _he wants 3 rooms_');
    h.state.tables.inquiries = [forwardedRow({ customer_name: 'Mr Bayo', item: 'guest house', note: 'he wants 3 rooms' })]; h.state.log = [];
    await say(OWNER, 'They will pay after the holidays'); expect(updates()).toEqual([{ note: 'he wants 3 rooms; They will pay after the holidays' }]);
    h.state.log = []; brain({ intent: 'LOG_TRANSACTION', transactions: [sale(2, 7000, null)] });
    await say(OWNER, 'sold 2 honey 14k cash, she wants 1 more'); expect(updates()).toHaveLength(0);
    h.state.log = []; brain({ intent: 'QUERY_BUSINESS', query: { kind: 'profit', period: 'today' } });
    await say(OWNER, 'what is my profit today?'); expect(updates()).toHaveLength(0);
    h.state.log = []; await say(OWNER, 'MENU'); expect(updates()).toHaveLength(0);
  });

  it('a staff member never gets the note window', async () => {
    h.state.redis.set(`inqmore:${STAFF}`, 'q9'); as('staff'); session('IDLE', {}, STAFF); brain({ intent: 'QUERY_BUSINESS', query: { kind: 'profit', period: 'today' } });
    await say(STAFF, 'he wants 3 rooms'); expect(updates()).toHaveLength(0);
  });
});


describe('owner-sent follow-ups (V1): a customer answers about paying', () => {
  // Monday 7 Dec 2026, 21:30 in Lagos (the file's clock)
  const DEBTORS = () => [
    { id: 'c1', business_id: BID, name: 'Femi Ade', outstanding_debt_ngn: 14000, last_reminder_sent_at: '2026-12-07T08:00:00Z', debt_due_date: null },
    { id: 'c2', business_id: BID, name: 'Kalu Obi', outstanding_debt_ngn: 28000, last_reminder_sent_at: null, debt_due_date: null },
  ];
  beforeEach(() => { as('owner'); session('IDLE', {}, OWNER); h.state.tables.customers = DEBTORS(); });

  it('knows a promise to pay later from "I have sent it" and from a price question', async () => {
    const { isPaymentPromise } = await import('../flows/followUps.js');
    for (const t of ['I will pay on Friday', 'I go send am next week', "I'm travelling, I will transfer when I'm back", 'Sorry, I will settle the balance at month end', 'I will pay you on 15 December'])
      expect(isPaymentPromise(t, '2026-12-07'), t).toBe(true);
    for (const t of ['I have sent the 50k for the lace', 'I already sent the money, sorry for the delay', 'How much is the lace?', 'Thank you so much', 'pay']) expect(isPaymentPromise(t, '2026-12-07'), t).toBe(false);
  });

  it('a forwarded "I will pay on Friday" asks WHO it is from (the person reminded most recently first), not "is this a price question?"', async () => {
    brain({ intent: 'UNCLEAR_FORWARD' });
    const r = await forward(OWNER, 'I will pay on Friday');
    expect(r).toContain('A customer\'s answer about paying.'); expect(r).toContain('They said *Friday 11 Dec*');
    expect(buttons(r)).toEqual(['PRM:c1', 'PRM:c2', 'PRM:other']); expect(r).toContain('Femi ₦14,000');
    expect(r).not.toMatch(/Is this from a customer asking about something you sell/); expect(insertArgs()).toBeUndefined();
  });
  it('tapping the name keeps Friday with THAT debt, and says the reminder comes that morning', async () => {
    brain({ intent: 'UNCLEAR_FORWARD' }); await forward(OWNER, 'I will pay on Friday'); h.state.log = [];
    const r = await press(OWNER, 'PRM:c1');
    expect(writes('customers').find((w) => w.op === 'update')).toMatchObject({ args: { debt_due_date: '2026-12-11' }, eq: { id: 'c1', business_id: BID } });
    expect(r).toContain('*Femi Ade* (₦14,000) will pay on *Friday 11 Dec*'); expect(r).toContain('7 AM');
  });
  it('no day in their message ("I am travelling"): reminded again in 3 days', async () => {
    brain({ intent: 'UNCLEAR_FORWARD' }); await forward(OWNER, "Sorry I'm travelling, I will transfer when I'm back"); h.state.log = [];
    const r = await press(OWNER, 'PRM:c2');
    expect(writes('customers').find((w) => w.op === 'update')?.args).toEqual({ debt_due_date: '2026-12-10' }); expect(r).toContain('has no day, so I\'ll remind you again on *Thursday 10 Dec*');
  });
  it('"Someone else" asks for the name; nobody owes anything: the usual question; staff: never asked', async () => {
    brain({ intent: 'UNCLEAR_FORWARD' }); await forward(OWNER, 'I will pay on Friday');
    expect(await press(OWNER, 'PRM:other')).toContain('Femi will pay Friday');
    h.state.tables.customers = []; brain({ intent: 'UNCLEAR_FORWARD' });
    expect(await forward(OWNER, 'I will pay on Friday')).toMatch(/Is this from a customer asking about something you sell/);
    h.state.tables.customers = DEBTORS(); as('staff'); session('IDLE', {}, STAFF); brain({ intent: 'UNCLEAR_FORWARD' });
    expect(await forward(STAFF, 'I will pay on Friday')).not.toContain('answer about paying');
  });
});

describe('owner-sent follow-ups (V1): the morning note', () => {
  it('each person gets their own link; no number says so; one line explains, and the old single link is gone', async () => {
    const { composeMorning } = await import('../flows/morning.js');
    const m = composeMorning({ businessName: 'Ada Fabrics', yesterday: null, isMonday: false, lowStock: [],
      debts: [{ id: 'c1', name: 'Femi Ade', amount: 14000, late: 2, age: 10, link: 'https://bot.example/f/abcdefghjk' }, { id: 'c2', name: 'Kalu Obi', amount: 28000, late: null, age: 20, link: null }],
      quiet: [{ name: 'Mama Tunde', days: 41, spent: 90000, link: 'https://bot.example/f/mnpqrstuvw' }] });
    const t = m.lines.join('\n');
    expect(t).toContain('• Femi Ade owes you ₦14,000'); expect(t).toContain('   👉 Send: https://bot.example/f/abcdefghjk');
    expect(t).toContain('   _(no number saved)_'); expect(t).toContain('   👉 Send: https://bot.example/f/mnpqrstuvw');
    expect(t).toContain('Each link opens your WhatsApp with the message typed. Check it, then send. Someone answers? Forward me their reply.');
    expect(t).not.toContain('Tap to send Femi');
  });
  it('the come-back message is short, warm and the owner\'s own', async () => {
    const { winbackText } = await import('../flows/followUps.js');
    expect(winbackText('Mama Tunde', 'Ada Fabrics')).toBe("Hello Mama, it's Ada Fabrics. We have not seen you in a while and we miss you. Is there anything you need this week? We would be happy to help.");
  });
  it('someone messaged from a link in the last 3 days is left out (unless due today); quiet means 30 to 60 days and not messaged in 14', async () => {
    const { recentlyFollowed } = await import('../flows/followUps.js');
    const now = Date.parse('2026-12-07T20:30:00Z'), at = (d: number) => new Date(now - d * 86_400_000).toISOString();
    h.state.tables.follow_ups = [
      { business_id: BID, customer_id: 'c1', kind: 'debt', tapped_at: at(1) }, { business_id: BID, customer_id: 'c2', kind: 'debt', tapped_at: at(5) },
      { business_id: BID, customer_id: 'q1', kind: 'winback', tapped_at: at(10) }, { business_id: BID, customer_id: 'q2', kind: 'winback', tapped_at: at(20) },
    ];
    const r = await recentlyFollowed(BID, now);
    expect([...r.debt]).toEqual(['c1']); expect([...r.winback]).toEqual(['q1']);
  });
});

describe('owner-sent follow-ups (V1): the tap link', () => {
  const ROW = (over: Record<string, unknown> = {}) => ({ id: 'f1', business_id: BID, customer_id: 'c1', kind: 'debt', token: 'abcdefghjk', phone: '2348031234567', message: 'Hello Femi, a gentle reminder', created_at: '2026-12-07T06:00:00Z', tapped_at: null, ...over });
  it('a real tap is remembered (and the reminder date on the debt), then WhatsApp opens with the message', async () => {
    const { tapFollowUp } = await import('../flows/followUps.js');
    h.state.tables.follow_ups = [ROW()];
    const to = await tapFollowUp('abcdefghjk', true, new Date('2026-12-07T09:00:00Z'));
    expect(to).toBe(`https://wa.me/2348031234567?text=${encodeURIComponent('Hello Femi, a gentle reminder')}`);
    expect(writes('follow_ups').find((w) => w.op === 'update')?.args).toEqual({ tapped_at: '2026-12-07T09:00:00.000Z' });
    expect(writes('customers').find((w) => w.op === 'update')).toMatchObject({ args: { last_reminder_sent_at: '2026-12-07T09:00:00.000Z' }, eq: { id: 'c1', business_id: BID } });
  });
  it('a link preview opens nothing new: not remembered; a come-back link does not touch the debt; old or wrong links do nothing', async () => {
    const { tapFollowUp } = await import('../flows/followUps.js');
    h.state.tables.follow_ups = [ROW()]; await tapFollowUp('abcdefghjk', false, new Date('2026-12-07T09:00:00Z')); expect(writes('follow_ups')).toHaveLength(0);
    h.state.tables.follow_ups = [ROW({ kind: 'winback' })]; h.state.log = []; await tapFollowUp('abcdefghjk', true, new Date('2026-12-07T09:00:00Z')); expect(writes('customers')).toHaveLength(0);
    h.state.tables.follow_ups = [ROW()]; expect(await tapFollowUp('abcdefghjk', true, new Date('2026-12-20T09:00:00Z'))).toBeNull();
    expect(await tapFollowUp('../etc', true)).toBeNull();
  });
});

describe('aftercare: thank them 3 days after they buy, then ask for a referral only after a happy reply', () => {
  const NOW = Date.parse('2026-12-07T20:30:00Z'), at = (d: number) => new Date(NOW - d * 86_400_000).toISOString();
  beforeEach(() => { as('owner'); session('IDLE', {}, OWNER); });

  it('the two messages are short and fixed (no AI), and change with the item', async () => {
    const { aftercareText, referralText } = await import('../flows/followUps.js');
    expect(aftercareText('Ada Bello', 'Ankara gown', 'Kemi Styles')).toBe("Hello Ada, it's Kemi Styles. Thank you for buying the Ankara gown from us. We hope you are enjoying it! Is there anything we can do better?");
    expect(referralText('Ada Bello', 'Ankara gown', 'Kemi Styles')).toBe('So glad you love it, Ada! If a friend needs Ankara gown, please send them to Kemi Styles. Thank you!');
    expect(referralText('Ada', null, 'Kemi Styles')).toContain('If a friend needs anything we sell');
  });
  it('who is due: named, with a number, owes nothing, bought 3 to 5 days ago, not thanked in 60 days; one per person (their latest purchase)', async () => {
    const { aftercareDue } = await import('../flows/followUps.js');
    const c = (name: string, phone: string | null, owes = 0) => ({ name, phone_number: phone, outstanding_debt_ngn: owes });
    h.state.tables.transactions = [
      { business_id: BID, status: 'confirmed', tx_type: 'sale', customer_id: 'a', description: '1 × Ankara gown', transaction_date: at(3), customers: c('Ada Bello', '2348031111111') },
      { business_id: BID, status: 'confirmed', tx_type: 'sale', customer_id: 'a', description: '2 × Lace', transaction_date: at(4), customers: c('Ada Bello', '2348031111111') },
      { business_id: BID, status: 'confirmed', tx_type: 'sale', customer_id: 'b', description: 'Wig', transaction_date: at(3), customers: c('Bisi', null) },
      { business_id: BID, status: 'confirmed', tx_type: 'sale', customer_id: 'd', description: 'Shoes', transaction_date: at(3), customers: c('Dayo', '2348032222222', 5000) },
      { business_id: BID, status: 'confirmed', tx_type: 'sale', customer_id: 'e', description: 'Bag', transaction_date: at(4), customers: c('Efe', '2348033333333') },
    ];
    const due = await aftercareDue(BID, new Set(['e']), NOW);
    expect(due).toEqual([{ id: 'a', name: 'Ada Bello', phone: '2348031111111', item: 'Ankara gown', days: 3 }]);
  });
  it('in the morning note, with its own link and the reason to do it', async () => {
    const { composeMorning } = await import('../flows/morning.js');
    const m = composeMorning({ businessName: 'Kemi Styles', yesterday: null, isMonday: false, lowStock: [], debts: [], quiet: [],
      aftercare: [{ name: 'Ada Bello', item: 'Ankara gown', days: 3, link: 'https://bot.example/f/abcdefghjk' }] });
    const t = m.lines.join('\n');
    expect(t).toContain('• Thank Ada Bello for the Ankara gown (bought 3 days ago) and check they are happy'); expect(t).toContain('   👉 Send: https://bot.example/f/abcdefghjk');
    expect(t).toContain('Thank Ada Bello today.* A customer who feels cared for comes back, and tells a friend.');
  });
  it('a happy reply is not a complaint, a question or a payment message', async () => {
    const { isHappyReply } = await import('../flows/followUps.js');
    for (const s of ['I love it, thank you!', 'E sweet well done', 'It fits perfectly, God bless you', 'Very beautiful, my husband loved it']) expect(isHappyReply(s), s).toBe(true);
    for (const s of ['I love it but it is too tight', 'Thank you, how much is the red one?', 'Thank you, I will pay Friday', 'It spoilt after one day', 'ok']) expect(isHappyReply(s), s).toBe(false);
  });
  it('a forwarded happy reply asks who it is from (people thanked lately first); the tap gives the referral message with its link', async () => {
    h.state.tables.follow_ups = [{ business_id: BID, kind: 'aftercare', customer_id: 'a', tapped_at: at(1), customers: { name: 'Ada Bello' } }];
    brain({ intent: 'UNCLEAR_FORWARD' });
    const r = await forward(OWNER, 'I love it, thank you!');
    expect(r).toContain('A happy customer!'); expect(buttons(r)).toEqual(['HAP:a', 'HAP:other']);
    h.state.tables.customers = [{ id: 'a', business_id: BID, name: 'Ada Bello', phone_number: '2348031111111' }];
    h.state.tables.transactions = [{ business_id: BID, customer_id: 'a', status: 'confirmed', tx_type: 'sale', description: '1 × Ankara gown' }];
    const p = await press(OWNER, 'HAP:a');
    expect(p).toContain('Ask Ada for a referral.'); expect(p).toContain('So glad you love it, Ada! If a friend needs Ankara gown, please send them to');
    expect(p).toMatch(/👉 Send: https:\/\/wa\.me\/2348031111111\?text=|👉 Send: https?:\/\/.+\/f\/[a-z2-9]{10}/);
  });
  it('nobody was thanked lately: a happy forward is not guessed at (the usual question); staff never get it', async () => {
    h.state.tables.follow_ups = []; brain({ intent: 'UNCLEAR_FORWARD' });
    expect(await forward(OWNER, 'I love it, thank you!')).toMatch(/Is this from a customer asking about something you sell/);
    h.state.tables.follow_ups = [{ business_id: BID, kind: 'aftercare', customer_id: 'a', tapped_at: at(1), customers: { name: 'Ada Bello' } }];
    as('staff'); session('IDLE', {}, STAFF); brain({ intent: 'UNCLEAR_FORWARD' });
    expect(await forward(STAFF, 'I love it, thank you!')).not.toContain('A happy customer');
  });
});
