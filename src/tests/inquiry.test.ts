/** The inquiry notebook: recording by voice or text, INQUIRIES, WON / DROP, the morning follow-up, closing on a sale, and the pure rules. Real router, fake records. (harness from catchupDates) CATCH-UP SLICE 1: DATES. Naming the day in a message, DATE / the 📅 button on the waiting card, and keeping the day through Edit, proven through the REAL router (harness copied from priceWarningRouter.test.ts). */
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

import { dueInquiries, markInquiriesNudged } from '../flows/inquiry.js';
import { composeMorning, type MorningFacts } from '../flows/morning.js';
import { addDaysYmd, eveningPromptLine, firstFollowUpOn, nextAfterNudge, nudgeText, sameCustomer, isDue } from '../lib/inquiry.js';

const Q = (over: Record<string, unknown> = {}) => ({
  id: 'q1', business_id: BID, customer_name: 'Chinedu Okafor', customer_key: 'chinedu okafor', customer_phone: '2348031234567', item: '3 bags of rice', quoted_ngn: 30_000,
  status: 'open', created_at: '2026-12-05T10:00:00Z', next_follow_up_on: '2026-12-07', nudges_sent: 0, ...over,
});
const inqWrites = () => writes('inquiries');
const spoken = (inquiry: Record<string, unknown>) => brain({ intent: 'RECORD_INQUIRY', inquiry });

describe('pure rules', () => {
  it('first follow-up: the day the owner said if sensible, else 2 days after', () => {
    expect(firstFollowUpOn('2026-12-07')).toBe('2026-12-09');
    expect(firstFollowUpOn('2026-12-07', '2026-12-11')).toBe('2026-12-11');
    expect(firstFollowUpOn('2026-12-07', '2026-12-07')).toBe('2026-12-09');          // today is not "later"
    expect(firstFollowUpOn('2026-12-07', '2025-01-01')).toBe('2026-12-09');          // the past is ignored
    expect(firstFollowUpOn('2026-12-07', '2027-06-01')).toBe('2026-12-09');          // too far ahead is ignored
    expect(firstFollowUpOn('2026-12-07', 'Friday')).toBe('2026-12-09');              // not a date
  });
  it('after nudge 1: again in 3 days; after nudge 2: 5 days of silence, then closed', () => {
    expect(nextAfterNudge('2026-12-07', 1)).toBe('2026-12-10'); expect(nextAfterNudge('2026-12-07', 2)).toBe('2026-12-12');
    expect(isDue({ next_follow_up_on: '2026-12-07' }, '2026-12-07')).toBe(true); expect(isDue({ next_follow_up_on: '2026-12-08' }, '2026-12-07')).toBe(false);
  });
  it('the message the owner sends: polite, with the price, no invented deadline or discount', () => {
    const a = nudgeText({ customer: 'Chinedu Okafor', item: '3 bags of rice', quotedNgn: 30_000, nudge: 1, business: 'Acenook' });
    expect(a).toBe('Good day Chinedu, this is Acenook. I am checking if you are still interested in the 3 bags of rice at ₦30,000. I can keep it for you. Just let me know. Thank you.');
    expect(nudgeText({ customer: 'Ada', item: 'lace', quotedNgn: null, nudge: 2, business: 'Acenook' })).toBe('Hello Ada, Acenook here. The lace is still available. If you would like me to reserve it for you, send me a message. Thank you.');
    expect(a).not.toMatch(/discount|today only|last chance/i);
  });
  it('a later sale matches the same person, even if one side gave only a first name', () => {
    expect(sameCustomer('Chinedu Okafor', 'chinedu okafor')).toBe(true); expect(sameCustomer('Chinedu', 'Chinedu Okafor')).toBe(true);
    expect(sameCustomer('Chinedu Okafor', 'Chinedu Eze')).toBe(false); expect(sameCustomer('Ada', 'Adaeze')).toBe(false); expect(sameCustomer('', 'Ada')).toBe(false);
  });
  it('the evening question is asked on Monday, Wednesday and Friday only', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map((d) => eveningPromptLine(d) !== null)).toEqual([false, true, false, true, false, true, false]);
    expect(eveningPromptLine(1)).toMatch(/Did anyone ask your price today/);
  });
});

describe('telling the bot about an inquiry', () => {
  beforeEach(() => { as('owner'); session('IDLE', {}, OWNER); h.state.tables.inquiries = [Q({ id: 'q9', customer_name: 'Old One', customer_key: 'old one', next_follow_up_on: '2027-01-01' })]; });

  it('"Chinedu asked for 3 bags of rice, I said 30k each": saved as open, follow-up in 2 days, a Remove button, no money recorded', async () => {
    spoken({ customer_name: 'Chinedu', item: '3 bags of rice', quoted_ngn: 30_000 });
    const r = await say(OWNER, 'Chinedu asked for 3 bags of rice, I told him 30k each');
    expect(r).toMatch(/Saved:\* Chinedu asked about 3 bags of rice \(₦30,000\)/); expect(r).toMatch(/Wednesday 9 Dec/); expect(buttons(r)).toEqual(['INQX:q9']);
    const ins = inqWrites().find((w) => w.op === 'insert')!.args as Record<string, unknown>;
    expect(ins).toMatchObject({ business_id: BID, customer_name: 'Chinedu', customer_key: 'chinedu', item: '3 bags of rice', quoted_ngn: 30_000, next_follow_up_on: '2026-12-09', source: 'text' });
    expect(touched('transactions')).toBe(false);                                         // an inquiry is never a sale
  });

  it('"he will decide Friday" sets the follow-up for Friday, and a spoken one is marked as voice', async () => {
    spoken({ customer_name: 'Mama Ngozi', item: 'lace', follow_up_on: '2026-12-11', customer_phone: '0803 123 4567' });
    await say(OWNER, 'Mama Ngozi asked about the lace, she will decide Friday');
    const ins = inqWrites().find((w) => w.op === 'insert')!.args as Record<string, unknown>;
    expect(ins).toMatchObject({ next_follow_up_on: '2026-12-11', customer_phone: '2348031234567', quoted_ngn: null });
  });

  it('with no name it STILL saves (nobody is forced to give a name), keeps it as "someone", and asks once, optionally, who it is', async () => {
    spoken({ item: 'rice' });
    const r = await say(OWNER, 'somebody asked about rice');
    expect(r).toMatch(/someone asked about rice/); expect(r).toMatch(/Who is this\? \*Optional/);
    expect(inqWrites().find((w) => w.op === 'insert')!.args).toMatchObject({ customer_name: null, customer_key: null, item: 'rice' });
  });
  it('with neither a name nor anything they asked about, it asks what they asked (a name stays optional)', async () => {
    spoken({});
    expect(await say(OWNER, 'somebody asked')).toMatch(/Tell me what they asked about[\s\S]*A name is optional/);
  });

  it('staff cannot add to the owner\'s pipeline', async () => {
    as('staff'); session('IDLE', {}, STAFF); spoken({ customer_name: 'Chinedu', item: 'rice' });
    const r = await say(STAFF, 'Chinedu asked for rice');
    expect(inqWrites().some((w) => w.op === 'insert')).toBe(false); expect(r).not.toMatch(/Saved/);
  });

  it('the Remove button closes it as lost (only the owner\'s own)', async () => {
    h.state.tables.inquiries = [Q({ id: 'q1' })];
    expect(await press(OWNER, 'INQX:q1')).toMatch(/Removed: Chinedu Okafor/);
    const u = inqWrites().find((w) => w.op === 'update')!; expect((u.args as { status?: string }).status).toBe('lost'); expect(u.eq).toMatchObject({ id: 'q1', business_id: BID });
  });
});

describe('INQUIRIES, WON and DROP', () => {
  beforeEach(() => { as('owner'); session('IDLE', {}, OWNER); });

  it('lists what is open with a tap-to-send link for those with a number', async () => {
    h.state.tables.inquiries = [Q(), Q({ id: 'q2', customer_name: 'Bode', customer_key: 'bode', customer_phone: null, item: 'ankara gown', quoted_ngn: null })];
    const r = await say(OWNER, 'INQUIRIES');
    expect(r).toMatch(/People who asked but have not bought \(2\)/); expect(r).toMatch(/Chinedu Okafor\*: 3 bags of rice \(₦30,000\), 2 days ago/); expect(r).toMatch(/https:\/\/wa\.me\/2348031234567\?text=/);
    expect(r).toMatch(/Bode\*: ankara gown, 2 days ago/); expect(r).toMatch(/DROP name/);
  });
  it('says plainly when there are none, and shows how to add one', async () => {
    h.state.tables.inquiries = [];
    expect(await say(OWNER, 'inquiries')).toMatch(/Nobody is waiting on a price from you[\s\S]*Chinedu asked for 3 bags of rice/);
  });
  it('WON Chinedu closes it as a sale; DROP closes it as lost; a name nobody asked under goes to the AI as before', async () => {
    h.state.tables.inquiries = [Q()];
    expect(await say(OWNER, 'WON Chinedu')).toMatch(/Chinedu Okafor: marked as a sale/);
    expect((inqWrites().find((w) => w.op === 'update')!.args as { status?: string }).status).toBe('won');
    h.state.log = []; expect(await say(OWNER, 'drop chinedu okafor')).toMatch(/Chinedu Okafor: closed/);
    expect((inqWrites().find((w) => w.op === 'update')!.args as { status?: string }).status).toBe('lost');
    h.state.log = []; brain({ intent: 'ACKNOWLEDGE' });
    expect(await say(OWNER, 'won 5 dollars')).not.toMatch(/marked as a sale/);
    expect(inqWrites().some((w) => w.op === 'update')).toBe(false);
  });
});

describe('the sale closes the inquiry', () => {
  it('confirming a sale to the person who had asked: their inquiry becomes won, with the sale amount, and one line says so', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    h.state.tables.inquiries = [Q({ customer_name: 'Ada', customer_key: 'ada' })];
    h.state.tables.transactions = [pendingRow({ total_amount_ngn: 14_000, customers: { name: 'Ada' } })];
    const r = await press(OWNER, 'TXC:b-pend');
    expect(r).toMatch(/Ada asked about this earlier, and it is now a sale/);
    const u = inqWrites().find((w) => w.op === 'update')!.args as { status?: string; won_ngn?: number }; expect(u).toMatchObject({ status: 'won', won_ngn: 14_000 });
  });
  it('a sale to someone who never asked changes nothing', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    h.state.tables.inquiries = [Q({ customer_name: 'Femi', customer_key: 'femi' })];
    h.state.tables.transactions = [pendingRow({ customers: { name: 'Ada' } })];
    expect(await press(OWNER, 'TXC:b-pend')).not.toMatch(/asked about this earlier/); expect(inqWrites().some((w) => w.op === 'update')).toBe(false);
  });
});

describe('the morning follow-up', () => {
  const biz = { id: BID, name: 'Acenook' };
  it('shows what is due today (at most 3, oldest first), leaves the not-yet-due alone, and closes the ones that went silent', async () => {
    h.state.tables.inquiries = [Q({ id: 'a' }), Q({ id: 'b', next_follow_up_on: '2026-12-20' }), Q({ id: 'c', nudges_sent: 2, customer_name: 'Silent One' })];
    const due = await dueInquiries(biz, '2026-12-07');
    expect(due.map((d) => d.id)).toEqual(['a']); expect(due[0]).toMatchObject({ nudge: 1 }); expect(due[0]!.link).toMatch(/^https:\/\/wa\.me\/2348031234567\?text=/);
    const closing = inqWrites().find((w) => w.op === 'update')!; expect((closing.args as { status?: string }).status).toBe('lost');
  });
  it('the second visit uses the second wording; after the note went out the nudge is counted and the next day is set', async () => {
    h.state.tables.inquiries = [Q({ id: 'a', nudges_sent: 1 })];
    expect((await dueInquiries(biz, '2026-12-07'))[0]).toMatchObject({ nudge: 2 });
    h.state.log = []; await markInquiriesNudged(['a'], '2026-12-07');
    expect(inqWrites().find((w) => w.op === 'update')!.args).toMatchObject({ nudges_sent: 2, next_follow_up_on: '2026-12-12' });
  });
  it('the note names them, puts "message X today" first when nothing else is urgent, and carries the tap-to-send link', async () => {
    h.state.tables.inquiries = [Q()];
    const due = await dueInquiries(biz, '2026-12-07');
    const base = { businessName: 'Acenook', yesterday: null, debts: [], quiet: [], lowStock: [], unconfirmed: 0, productsUpdated: 0, customersAdded: 0, isMonday: false, praise: null, appNudge: null, inquiries: due } as unknown as MorningFacts;
    const t = composeMorning(base).lines.join('\n');
    expect(t).toMatch(/Chinedu Okafor asked about 3 bags of rice \(₦30,000\), 2 days ago/); expect(t).toMatch(/Message Chinedu Okafor today/); expect(t).toMatch(/Tap to send Chinedu's message: https:\/\/wa\.me\/2348031234567/);
    const noPhone = composeMorning({ ...base, inquiries: [{ ...due[0]!, link: null, customer_phone: null }] } as MorningFacts).lines.join('\n');
    expect(noPhone).toMatch(/no number for Chinedu/); expect(noPhone).toMatch(/Good day Chinedu/);
  });
  it('an overdue debt still comes first; on Mondays last week\'s inquiries are summed up', async () => {
    h.state.tables.inquiries = [Q()];
    const due = await dueInquiries(biz, '2026-12-07');
    const base = { businessName: 'Acenook', yesterday: null, debts: [{ name: 'Kalu', amount: 28_000, late: 3, age: 20 }], quiet: [], lowStock: [], unconfirmed: 0, productsUpdated: 0, customersAdded: 0, isMonday: true, praise: null, appNudge: null, inquiries: due, inquiryWeek: { opened: 6, won: 2, wonNgn: 85_000, lost: 3, lostQuotedNgn: 120_000 } } as unknown as MorningFacts;
    const t = composeMorning(base).lines.join('\n');
    expect(t).toContain('Start with Kalu'); expect(t).toMatch(/Asked your price last week:\* 6\. 2 bought \(₦85,000\), 3 got no answer \(about ₦120,000\)/);
    expect(composeMorning({ ...base, isMonday: false } as MorningFacts).lines.join('\n')).not.toMatch(/Asked your price last week/);
  });
});

describe('the table is not there yet (migration 036 not applied)', () => {
  it('addDaysYmd is exact', () => { expect(addDaysYmd('2026-12-30', 3)).toBe('2027-01-02'); });
});
