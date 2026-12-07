/** CATCH-UP SLICE 2: a receipt for everybody, and the full 'which sale?' list, proven through the REAL router (harness copied from receiptsAfterBuyer.test.ts). */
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

import { receiptPdf } from '../services/pdfGenerator.js';
import { bulkTargets, pickWindow } from '../flows/receipts.js';

// ───────────── a catch-up batch: many sales, many buyers ─────────────
const MIN = 60_000; const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
type Tx = Record<string, unknown>;
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const tx = (n: number, who: number | null, over: Tx = {}): Tx => ({
  id: `t${n}`, business_id: BID, batch_id: 'b1', tx_type: 'sale', status: 'confirmed', customer_id: who === null ? null : uid(who), customers: who === null ? null : { name: `Buyer ${who}`, phone_number: '2348031234567' },
  description: `${n} × Honey`, quantity: n, unit_price_ngn: 7000, total_amount_ngn: 7000 * n, amount_paid_ngn: 7000 * n, payment_method: 'cash',
  transaction_date: ago(60 * MIN), confirmed_at: ago(9 * MIN), receipt_pdf_url: null, source_channel: 'whatsapp_text', logged_by_user_id: 'u-owner', product_id: 'p1', ...over,
});
/** 20 sales: 17 of them to 14 buyers (3 buyers bought twice), 3 with no name at all */
const catchUp = (): Tx[] => {
  const who: (number | null)[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 1, 2, 3, null, null, null];
  return who.map((w, i) => tx(i + 1, w));
};
const owner = (biz: Record<string, unknown> = {}) => { as('owner', { logo_url: 'none', ...biz }); session('IDLE', {}, OWNER); };
const docs = () => h.state.fetches.filter((f) => JSON.parse(f.body).type === 'document');
const texts = () => h.state.fetches.map((f) => JSON.parse(f.body)).filter((b) => b.type === 'text').map((b) => b.text.body as string);
const btns = (r: string) => [...r.matchAll(/"id":"([^"]+)","title":"([^"]+)"/g)].map((m) => ({ id: m[1]!, title: m[2]! }));
const pdfFor = (name: string | null) => h.state.pdfs.filter((p) => p.customerName === name);
const quotaAfter = (okCalls: number) => { let n = 0; Object.defineProperty(h.state.rpcs, 'consume_quota', { configurable: true, get: () => ++n <= okCalls }); };

describe('"Send all": one receipt per buyer, only after an explicit tap', () => {
  it('the same-customer question gets a third button: 📤 Send all', async () => {
    owner(); h.state.tables.transactions = catchUp();
    const q = await say(OWNER, 'RECEIPT');
    expect(q).toMatch(/same customer/i); expect(btns(q).map((b) => b.id)).toEqual(['RCPT:b1:one', 'RCPT:b1:pick', 'RCPT:b1:all']);
  });

  it('20 sales / 14 buyers / 3 unnamed: the first tap only COUNTS (17 receipts), sends nothing, makes nothing', async () => {
    owner(); h.state.tables.transactions = catchUp();
    const r = await press(OWNER, 'RCPT:b1:all+anon');
    expect(r).toMatch(/20 sales, 14 buyers and 3 with no name/); expect(r).toMatch(/Walk-in customer/); expect(r).toMatch(/17 receipts/);
    expect(btns(r)).toEqual([{ id: 'RCPT:b1:go', title: '📤 Send all 17' }]);
    expect(h.state.pdfs).toHaveLength(0); expect(docs()).toHaveLength(0); expect(rpcCalled('consume_quota')).toBe(false);
  });

  it('the typed ways in all count first too: RECEIPTS, RECEIPT ALL, receipt everyone', async () => {
    owner(); h.state.tables.transactions = catchUp();
    // 3 of the 20 sales have no name, so the first answer is the names question; "Receipts anyway" then shows the count.
    for (const t of ['RECEIPTS', 'receipt all', 'Receipt everyone', 'receipt each']) {
      const r = await say(OWNER, t); expect(r, t).toMatch(/3 of your 20 sales have no buyer name yet/); expect(btns(r).map((b) => b.id), t).toEqual(['TXB:b1', 'RCPT:b1:all+anon']);
    }
    const counted = await press(OWNER, 'RCPT:b1:all+anon'); expect(counted).toMatch(/17 receipts/); expect(btns(counted)[0]!.id).toBe('RCPT:b1:go');
    expect(h.state.pdfs).toHaveLength(0);
  });

  it('a name that merely starts with "all" is still a name', async () => {
    owner(); h.state.tables.transactions = catchUp();
    const r = await say(OWNER, 'receipt all saints');
    expect(r).not.toMatch(/17 receipts/);
  });

  it('tapping Send all makes 17 receipts: a buyer\'s lines together, each walk-in alone, in the order recorded, as separate PDF messages', async () => {
    owner(); h.state.tables.transactions = catchUp();
    const final = await press(OWNER, 'RCPT:b1:go');
    expect(h.state.pdfs).toHaveLength(17); expect(docs()).toHaveLength(17);
    expect(h.state.pdfs.map((p) => p.customerName)).toEqual([...Array.from({ length: 14 }, (_, i) => `Buyer ${i + 1}`), null, null, null]);
    expect((pdfFor('Buyer 1')[0]!.lines as unknown[]).length).toBe(2);           // bought twice: one receipt with both lines
    expect((pdfFor('Buyer 4')[0]!.lines as unknown[]).length).toBe(1);
    expect(new Set(h.state.pdfs.map((p) => p.receiptNumber)).size).toBe(17);     // no two receipts share a file name
    expect(final).toMatch(/17 of 17 receipts sent/);
    expect(texts().some((t) => /Sending 17 receipts/.test(t))).toBe(true);
    expect(texts().filter((t) => /\d+ of 17 sent/.test(t))).toEqual(['…5 of 17 sent', '…10 of 17 sent', '…15 of 17 sent']);
  });

  it('every message goes to the person who tapped, and the walk-in receipts say Walk-in customer', async () => {
    owner(); h.state.tables.transactions = catchUp();
    await press(OWNER, 'RCPT:b1:go');
    expect(new Set(h.state.fetches.map((f) => f.to))).toEqual(new Set([OWNER]));
    expect(h.state.fetches.filter((f) => /Walk-in customer/.test(f.body))).toHaveLength(3);
  });

  it('a small catch-up sends no progress messages (5 or fewer)', async () => {
    owner(); h.state.tables.transactions = [tx(1, 1), tx(2, 2), tx(3, null)];
    await press(OWNER, 'RCPT:b1:go');
    expect(docs()).toHaveLength(3); expect(texts().filter((t) => /of 3 sent/.test(t))).toEqual([]);
  });

  it('one receipt failing does not stop the others, is named, and the monthly allowance is given back for it', async () => {
    owner(); h.state.tables.transactions = [tx(1, 1), tx(2, 2), tx(3, 3)];
    vi.mocked(receiptPdf).mockImplementationOnce(async () => { throw new Error('pdf boom'); });
    const final = await press(OWNER, 'RCPT:b1:go');
    expect(docs()).toHaveLength(2); expect(final).toMatch(/2 of 3 receipts sent/); expect(final).toMatch(/Could not make: Buyer 1/);
    expect(rpcCalled('refund_quota')).toBe(true);
  });

  it('receipts that already exist are sent again without using the plan allowance', async () => {
    owner({ subscription_tier: 'free_limited', pdf_receipts_used_this_month: 3 });
    h.state.tables.transactions = [tx(1, 1, { receipt_pdf_url: 'x/1.pdf' }), tx(2, 2, { receipt_pdf_url: 'x/2.pdf' })];
    const preview = await press(OWNER, 'RCPT:b1:all'); expect(preview).toMatch(/Send all 2/); expect(preview).not.toMatch(/free receipt/);
    const final = await press(OWNER, 'RCPT:b1:go');
    expect(docs()).toHaveLength(2); expect(final).toMatch(/2 of 2/); expect(rpcCalled('consume_quota')).toBe(false);
  });
});

describe('the plan limit is checked first and said plainly', () => {
  it('free plan with 2 receipts left and 17 needed: says so, offers the 2 and the upgrade, sends nothing yet', async () => {
    owner({ subscription_tier: 'free_limited', pdf_receipts_used_this_month: 1 }); h.state.tables.transactions = catchUp();
    const r = await press(OWNER, 'RCPT:b1:all+anon');
    expect(r).toMatch(/2\* free receipts left this month and this needs \*17/); expect(r).toMatch(/Starter/);
    expect(btns(r)).toEqual([{ id: 'RCPT:b1:go2', title: '📤 Send first 2' }, { id: 'PLANS', title: '⭐ See plans' }]);
    expect(docs()).toHaveLength(0);
  });

  it('"Send first 2" sends exactly 2 and says 15 were not sent, with the upgrade', async () => {
    owner({ subscription_tier: 'free_limited', pdf_receipts_used_this_month: 1 }); h.state.tables.transactions = catchUp();
    const final = await press(OWNER, 'RCPT:b1:go2');
    expect(docs()).toHaveLength(2); expect(final).toMatch(/2 of 2 receipts sent/); expect(final).toMatch(/15 receipts were not sent/); expect(btns(final).map((b) => b.id)).toEqual(['PLANS']);
  });

  it('a stale "Send all" tap on the free plan can never send more than the plan allows', async () => {
    owner({ subscription_tier: 'free_limited', pdf_receipts_used_this_month: 1 }); h.state.tables.transactions = catchUp();
    await press(OWNER, 'RCPT:b1:go');
    expect(docs()).toHaveLength(2);
  });

  it('no receipts left at all: nothing is offered to send, only the upgrade', async () => {
    owner({ subscription_tier: 'free_limited', pdf_receipts_used_this_month: 3 }); h.state.tables.transactions = catchUp();
    const r = await press(OWNER, 'RCPT:b1:all+anon');
    expect(r).toMatch(/0\* free receipts left/); expect(btns(r).map((b) => b.id)).toEqual(['PLANS']);
    const sent = await press(OWNER, 'RCPT:b1:go'); expect(docs()).toHaveLength(0); expect(sent).toMatch(/0 of 0/);
  });

  it('paid and trial plans have no limit', async () => {
    for (const tier of ['starter_5k', 'growth_15k', 'trial']) {
      h.state.fetches = []; h.state.pdfs = [];
      owner({ subscription_tier: tier, pdf_receipts_used_this_month: 500 }); h.state.tables.transactions = catchUp();
      expect(btns(await press(OWNER, 'RCPT:b1:all+anon')).map((b) => b.id), tier).toEqual(['RCPT:b1:go']);
    }
  });

  it('if the allowance runs out part-way (another message used it), it stops cleanly and says where', async () => {
    owner(); h.state.tables.transactions = catchUp(); quotaAfter(3);
    const final = await press(OWNER, 'RCPT:b1:go');
    expect(docs()).toHaveLength(3); expect(final).toMatch(/3 of 17 receipts sent/); expect(final).toMatch(/I stopped at Buyer 4/);
  });
});

describe('guards', () => {
  it('more than 30 receipts at once is refused with a way forward, and nothing is sent', async () => {
    owner(); h.state.tables.transactions = Array.from({ length: 31 }, (_, i) => tx(i + 1, i + 1));
    expect(await press(OWNER, 'RCPT:b1:all')).toMatch(/31 receipts.*up to 30/);
    expect(await press(OWNER, 'RCPT:b1:go')).toMatch(/up to 30/); expect(docs()).toHaveLength(0);
  });

  it('the one-time logo question still comes first (no sends)', async () => {
    as('owner', { logo_url: null }); session('IDLE', {}, OWNER); h.state.tables.transactions = catchUp();
    const r = await press(OWNER, 'RCPT:b1:go');
    expect(r).toMatch(/logo/i); expect(docs()).toHaveLength(0); expect(h.state.pdfs).toHaveLength(0);
  });

  it('another shop\'s batch, or a staff member\'s view of the owner\'s batch, is refused: nothing is made', async () => {
    as('staff', { logo_url: 'none' }); session('IDLE', {}, STAFF); h.state.tables.transactions = catchUp();      // logged by the owner, not this staff member
    expect(await press(STAFF, 'RCPT:b1:go')).toMatch(/can't find that entry/); expect(await press(STAFF, 'RCPT:b1:all')).toMatch(/can't find that entry/);
    expect(h.state.pdfs).toHaveLength(0);
    owner(); h.state.tables.transactions = catchUp().map((t) => ({ ...t, business_id: 'other-shop' }));
    expect(await press(OWNER, 'RCPT:b1:go')).toMatch(/can't find that entry/); expect(h.state.pdfs).toHaveLength(0);
  });

  it('staff can send receipts for entries THEY logged, and the receipts show no total balance', async () => {
    as('staff', { logo_url: 'none' }); session('IDLE', {}, STAFF);
    h.state.tables.transactions = [tx(1, 1, { logged_by_user_id: 'u-staff' }), tx(2, 2, { logged_by_user_id: 'u-staff' })];
    await press(STAFF, 'RCPT:b1:go');
    expect(docs()).toHaveLength(2); expect(h.state.pdfs.every((p) => p.balanceScope !== 'total')).toBe(true);
    expect(new Set(h.state.fetches.map((f) => f.to))).toEqual(new Set([STAFF]));
  });

  it('only confirmed sales get receipts (a waiting or undone line is never sent)', async () => {
    owner(); h.state.tables.transactions = [tx(1, 1), tx(2, 2, { status: 'pending_confirm' }), tx(3, 3, { status: 'undone' })];
    await press(OWNER, 'RCPT:b1:go'); expect(docs()).toHaveLength(1);
  });
});

describe('the "which sale?" list never hides a sale', () => {
  it('pickWindow: every sale appears exactly once across pages, no page has more than 10 rows (incl. the next row)', () => {
    for (let total = 1; total <= 80; total++) {
      const seen: number[] = []; let page = 0;
      for (;;) {
        const w = pickWindow(total, page);
        const rowsOnPage = w.to - w.from + (w.hasNext ? 1 : 0);
        expect(rowsOnPage, `total ${total} page ${page}`).toBeLessThanOrEqual(10);
        for (let i = w.from; i < w.to; i++) seen.push(i);
        if (!w.hasNext) break; page++;
      }
      expect(seen, `total ${total}`).toEqual(Array.from({ length: total }, (_, i) => i));
    }
  });

  it('25 sales: page 1 shows 9 and "Next 9 of 16"; following the next rows reaches all 25; the last page needs no next', async () => {
    owner(); h.state.tables.transactions = Array.from({ length: 25 }, (_, i) => tx(i + 1, i + 1));
    const seen: string[] = []; let id = 'RCPT:b1:pick'; let pages = 0;
    for (;;) {
      const r = await press(OWNER, id); const rows = btns(r); pages++;
      expect(rows.length).toBeLessThanOrEqual(10);
      if (pages === 1) expect(rows.at(-1)).toEqual({ id: 'RCPT:b1:pick1', title: '➡ Next 9 of 16' });
      seen.push(...rows.filter((x) => /:L\d+$/.test(x.id)).map((x) => x.id));
      const next = rows.find((x) => /:pick\d+$/.test(x.id)); if (!next) break; id = next.id;
    }
    expect(seen).toEqual(Array.from({ length: 25 }, (_, i) => `RCPT:b1:L${i}`)); expect(pages).toBe(3);
  });

  it('choosing a sale from a later page makes that sale\'s receipt', async () => {
    owner(); h.state.tables.transactions = Array.from({ length: 25 }, (_, i) => tx(i + 1, i + 1));
    await press(OWNER, 'RCPT:b1:L22'); expect(h.state.pdfs.at(-1)!.customerName).toBe('Buyer 23');
  });

  it('exactly 10 sales fit one page (no next row); 11 do not', async () => {
    owner(); h.state.tables.transactions = Array.from({ length: 10 }, (_, i) => tx(i + 1, i + 1));
    expect(btns(await press(OWNER, 'RCPT:b1:pick')).filter((x) => /pick\d/.test(x.id))).toEqual([]);
    h.state.tables.transactions = Array.from({ length: 11 }, (_, i) => tx(i + 1, i + 1));
    expect(btns(await press(OWNER, 'RCPT:b1:pick')).filter((x) => /pick\d/.test(x.id))).toHaveLength(1);
  });
});

describe('bulkTargets', () => {
  it('groups a named buyer\'s lines, keeps each unnamed sale separate, and counts only unmade receipts as using the allowance', () => {
    const rows = [tx(1, 1), tx(2, null), tx(3, 1, { receipt_pdf_url: 'x' }), tx(4, null, { receipt_pdf_url: 'y' })] as never[];
    expect(bulkTargets(rows)).toEqual([
      { mode: `C${uid(1)}`, label: 'Buyer 1', first: false },
      { mode: 'L1', label: 'Walk-in customer', first: true },
      { mode: 'L3', label: 'Walk-in customer', first: false },
    ]);
  });
});
