/** Feedback: the day-7 / stuck / day-21 questions, the answers, FEEDBACK, voice answers, and every answer reaching the admin. Real router, fake records. (harness from catchupDates) CATCH-UP SLICE 1: DATES. Naming the day in a message, DATE / the 📅 button on the waiting card, and keeping the day through Edit, proven through the REAL router (harness copied from priceWarningRouter.test.ts). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x', ADMIN_PHONE: '2348100000001',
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
  return { ...real, transcribeVoice: async () => 'the app is too slow when I send sales', routeMessage: vi.fn(async (input: { business: { owing?: string[] } }) => { h.state.routeCalls.push(input); return h.state.brain; }) };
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

vi.mock('../services/whatsapp.js', async (orig) => {
  const real = await orig<typeof import('../services/whatsapp.js')>();
  return { ...real, downloadMedia: async () => ({ data: Buffer.from('voice'), mimeType: 'audio/ogg' }) };
});
import { claimFeedbackQuestion } from '../flows/feedback.js';
import { nextAsk } from '../lib/feedback.js';

const ADMIN = '2348100000001';
const voice = (from: string) => ({ from, id: `m${++seq}`, type: 'audio', timestamp: String(Math.floor(Date.now() / 1000)), audio: { id: 'a1', mime_type: 'audio/ogg' } }) as never;
const bizAged = (days: number, over: Record<string, unknown> = {}) => ({ ...business(), name: 'Acenook', created_at: new Date(TONIGHT.getTime() - days * 86_400_000).toISOString(), ...over }) as never;
const txRows = (n: number) => Array.from({ length: n }, (_, i) => pendingRow({ id: `t${i}`, batch_id: `b${i}`, status: 'confirmed', confirmed_at: TONIGHT.toISOString() }));
const adminSeen = () => sentTo(ADMIN);
// The fake database does not apply session writes, so "the bot is now waiting for the answer" is put in place by hand, as the other router tests do.
const waiting = (stage: string) => { session('AWAITING_FEEDBACK', { stage, _at: Date.now() }, OWNER); openAdminWindow(); };
const openAdminWindow = () => { h.state.tables.whatsapp_sessions = [...(h.state.tables.whatsapp_sessions ?? []), sessionRow(ADMIN, 'IDLE', {}, NOW())]; };

describe('who is asked what (pure)', () => {
  it('nothing in the first week or after 60 days; day 7 for shops that use it; "what stopped you" for those that have not started', () => {
    expect(nextAsk({ ageDays: 6, paid: false, confirmedEntries: 50 })).toBeNull();
    expect(nextAsk({ ageDays: 7, paid: false, confirmedEntries: 3 })).toBe('d7');
    expect(nextAsk({ ageDays: 14, paid: true, confirmedEntries: 40 })).toBe('d7');
    expect(nextAsk({ ageDays: 10, paid: false, confirmedEntries: 2 })).toBe('stuck');
    expect(nextAsk({ ageDays: 10, paid: false, confirmedEntries: 0 })).toBe('stuck');
    expect(nextAsk({ ageDays: 60, paid: false, confirmedEntries: 50 })).toBeNull();
  });
  it('day 21 only for a shop that has used it and does not pay yet', () => {
    expect(nextAsk({ ageDays: 21, paid: false, confirmedEntries: 5 })).toBe('d21');
    expect(nextAsk({ ageDays: 30, paid: true, confirmedEntries: 5 })).toBeNull();
    expect(nextAsk({ ageDays: 30, paid: false, confirmedEntries: 0 })).toBeNull();
  });
});

describe('the morning question', () => {
  beforeEach(() => { as('owner'); session('IDLE', {}, OWNER); });
  it('day 7 with use: three buttons', async () => {
    h.state.tables.transactions = txRows(5);
    const t = out(await claimFeedbackQuestion(bizAged(8)));
    expect(t).toMatch(/used Unbarmore for a week/); expect(buttons(t)).toEqual(['FBK:r:good', 'FBK:r:ok', 'FBK:r:bad']);
  });
  it('a shop that has not started is asked what is in the way, with three taps', async () => {
    h.state.tables.transactions = txRows(1);
    const t = out(await claimFeedbackQuestion(bizAged(9)));
    expect(t).toMatch(/not recorded much yet/); expect(buttons(t)).toEqual(['FBK:s:time', 'FBK:s:how', 'FBK:s:fit']);
  });
  it('day 21 for a free shop: a list of reasons that would make it pay', async () => {
    h.state.tables.transactions = txRows(6);
    const t = out(await claimFeedbackQuestion(bizAged(22, { subscription_tier: 'trial' })));
    expect(t).toMatch(/worth paying for/); expect(buttons(t)).toEqual(['FBK:p:voice', 'FBK:p:debts', 'FBK:p:videos', 'FBK:p:staff', 'FBK:p:invoices', 'FBK:p:nothing']);
  });
  it('too new, too old, or a paying shop at day 21: no question', async () => {
    h.state.tables.transactions = txRows(6);
    expect(await claimFeedbackQuestion(bizAged(3))).toBeNull();
    expect(await claimFeedbackQuestion(bizAged(75))).toBeNull();
    expect(await claimFeedbackQuestion(bizAged(25, { subscription_tier: 'starter_5k' }))).toBeNull();
  });
});

describe('the answers reach the team', () => {
  beforeEach(() => { as('owner', { created_at: new Date(TONIGHT.getTime() - 9 * 86_400_000).toISOString(), name: 'Acenook' }); session('IDLE', {}, OWNER); openAdminWindow(); });

  it('👍 Well: saved, thanked, no follow-up, and the admin is told at once', async () => {
    const r = await press(OWNER, 'FBK:r:good');
    expect(r).toMatch(/glad/); expect(r).not.toMatch(/one thing that would make it better/);
    expect(writes('feedback').some((w) => w.op === 'insert' && (w.args as { rating?: string; stage?: string }).rating === 'good' && (w.args as { stage?: string }).stage === 'd7')).toBe(true);
    expect(adminSeen()).toMatch(/Feedback/); expect(adminSeen()).toMatch(/Acenook/); expect(adminSeen()).toMatch(/Well/);
  });

  it('👎 Not much: asks the one follow-up, then the typed answer is saved word for word and sent to the admin', async () => {
    const r = await press(OWNER, 'FBK:r:bad');
    expect(r).toMatch(/sorry/); expect(r).toMatch(/one thing that would make it better/);
    waiting('d7_why');
    const thanks = await say(OWNER, 'I cannot find my old sales easily');
    expect(thanks).toMatch(/sent this to the team/);
    expect(writes('feedback').some((w) => (w.args as { message?: string; stage?: string }).message === 'I cannot find my old sales easily' && (w.args as { stage?: string }).stage === 'd7_why')).toBe(true);
    expect(adminSeen()).toMatch(/I cannot find my old sales easily/);
    session('IDLE', {}, OWNER); expect(await say(OWNER, 'FEEDBACK')).toMatch(/We read everything/);           // a new ask
  });

  it('the follow-up can be answered by VOICE: it is transcribed and sent', async () => {
    await press(OWNER, 'FBK:r:ok'); waiting('d7_why');
    const r = out(await handle(voice(OWNER), null));
    expect(r).toMatch(/sent this to the team/); expect(adminSeen()).toMatch(/🎙️ “the app is too slow when I send sales”/);
  });

  it('"cancel" leaves it, and a sale typed meanwhile is a sale (the feedback question is dropped)', async () => {
    await press(OWNER, 'FBK:r:bad'); waiting('d7_why');
    expect(await say(OWNER, 'cancel')).toMatch(/OK/);
    await press(OWNER, 'FBK:r:bad'); waiting('d7_why');
    brain({ intent: 'LOG_TRANSACTION', transactions: [sale(2, 7000, 'Ada')] });
    expect(await say(OWNER, 'sold 2 honey 7k to Ada')).toMatch(/I got/);
  });

  it('"Not sure how" teaches the one thing to do, instead of asking for a reason', async () => {
    const r = await press(OWNER, 'FBK:s:how');
    expect(r).toMatch(/voice note/); expect(r).toMatch(/sold 2 bags of rice 30k cash/); expect(r).not.toMatch(/one thing that would make it better/);
  });

  it('day 21 "Nothing yet" asks why; a real reason just says thanks', async () => {
    expect(await press(OWNER, 'FBK:p:nothing')).toMatch(/one thing that would make it better/);
    session('IDLE', {}, OWNER);
    expect(await press(OWNER, 'FBK:p:debts')).toMatch(/PLANS/);
  });

  it('typing FEEDBACK with the message in it sends it straight away', async () => {
    const r = await say(OWNER, 'FEEDBACK please add a way to print receipts');
    expect(r).toMatch(/sent this to the team/); expect(adminSeen()).toMatch(/please add a way to print receipts/);
  });

  it('an unknown button value is not saved', async () => {
    await press(OWNER, 'FBK:r:banana');
    expect(writes('feedback')).toEqual([]);
  });

  it('when the admin window is closed the answer is held (not lost) for the next time the admin messages', async () => {
    h.state.tables.whatsapp_sessions = (h.state.tables.whatsapp_sessions ?? []).filter((r) => r.phone_number !== ADMIN);
    await press(OWNER, 'FBK:r:good');
    expect(adminSeen()).toBe('');
    const held = (h.state.redis.get('alerts:missed') as string[] | undefined) ?? [];
    expect(held.join('\n')).toMatch(/Feedback/);
  });
});

describe('the admin list', () => {
  it('FEEDBACK LIST shows the latest answers with shop, plan and the words', async () => {
    h.state.tables.feedback = [{ created_at: '2026-12-07T10:00:00Z', stage: 'd7_why', rating: null, choice: null, message: 'too slow', tier: 'trial', businesses: { name: 'Acenook' } }];
    as('owner'); session('IDLE', {}, OWNER);
    const { adminAlertCommand } = await import('../flows/adminAlerts.js');
    const r = out(await adminAlertCommand(ADMIN, 'FEEDBACK LIST'));
    expect(r).toMatch(/Latest feedback \(1\)/); expect(r).toMatch(/Acenook \(trial\)/); expect(r).toMatch(/“too slow”/);
  });
});
