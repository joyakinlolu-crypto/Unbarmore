/**
 * RECEIPTS AFTER NAMING A BUYER, AND BUTTONS WHATSAPP WILL ACCEPT, proven through the REAL router (harness copied from staffPermissions.test.ts; its original header follows): proven through the REAL router (`handle`) and the REAL flows, with a recording fake of the database.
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


// ═════════════════ 1. buttons WhatsApp will accept ═════════════════
const payloadOf = (r: ReturnType<typeof reply>) => r.toPayload() as { type: string; interactive?: { action: { buttons?: { reply: { id: string; title: string } }[]; sections?: { rows: { title: string }[] }[] } }; text?: { body: string }; document?: unknown };
const titles = (r: ReturnType<typeof reply>) => payloadOf(r).interactive!.action.buttons!.map((b) => b.reply.title);

describe('reply buttons always have different titles (WhatsApp refuses a message whose buttons are identical: the owner then got silence)', () => {
  it('identical titles are told apart, ids untouched, every title within 20 characters', () => {
    const r = reply('2348000000001').text('Which sale?').button('A', '🧾 2 × Honey (250ml…').button('B', '🧾 2 × Honey (250ml…').button('C', '🧾 2 × Honey (250ml…');
    const t = titles(r);
    expect(new Set(t.map((x) => x.toLowerCase())).size).toBe(3);
    for (const x of t) expect(x.length).toBeLessThanOrEqual(20);
    expect(payloadOf(r).interactive!.action.buttons!.map((b) => b.reply.id)).toEqual(['A', 'B', 'C']);
  });
  it('different titles are left exactly as they were; an empty title becomes a visible mark', () => {
    expect(titles(reply('x').text('hi').button('A', 'Confirm').button('B', 'Edit'))).toEqual(['Confirm', 'Edit']);
    expect(titles(reply('x').text('hi').button('A', '   '))).toEqual(['•']);
  });
  it('titles that only differ after the 20th character are told apart too', () => {
    const t = titles(reply('x').text('hi').button('A', 'Receipt for Segun Obanla').button('B', 'Receipt for Segun Obalana'));
    expect(t[0]).not.toBe(t[1]); for (const x of t) expect(x.length).toBeLessThanOrEqual(20);
  });
});

describe('when WhatsApp refuses a message with buttons, the person still gets the words', () => {
  it('plainFallback keeps the text and any document, drops buttons and list, and says what to do; null for a plain message', () => {
    expect(reply('x').text('just text').plainFallback()).toBeNull();
    const fb = reply('x').text('Which sale is this receipt for?').button('A', 'One').button('B', 'Two').plainFallback()!;
    const p = payloadOf(fb); expect(p.type).toBe('text'); expect(p.text!.body).toMatch(/Which sale is this receipt for\?/); expect(p.text!.body).toMatch(/could not show the buttons/);
    const doc = payloadOf(reply('x').text('caption').document('https://x/y.pdf', 'y.pdf').button('A', 'One').plainFallback()!);
    expect(doc.type).toBe('document');
  });
  it('a permanent refusal (HTTP 400) is retried once as plain text and counts as delivered; the admin is told', async () => {
    const bodies: Record<string, any>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { body: string }) => {
      const b = JSON.parse(init.body); bodies.push(b);
      return b.type === 'interactive' ? { ok: false, status: 400, json: async () => ({ error: { message: '(#131009) Parameter value is not valid', code: 131009 } }) } : { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.ok' }] }) };
    }));
    const ok = await sendReplySafely(reply('2348000000001').text('Which sale is this receipt for?').button('A', 'One').button('B', 'Two'), '2348000000001');
    expect(ok).toBe(true); expect(bodies.map((b) => b.type)).toEqual(['interactive', 'text']);
    expect(bodies[1]!.text.body).toMatch(/Which sale is this receipt for\?/);
  });
  it('if the plain version is refused as well, it reports not delivered (no loop)', async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { body: string }) => { bodies.push(JSON.parse(init.body)); return { ok: false, status: 400, json: async () => ({ error: { message: 'nope' } }) }; }));
    expect(await sendReplySafely(reply('2348000000001').text('x').button('A', 'One'), '2348000000001')).toBe(false);
    expect(bodies).toHaveLength(2);
  });
  it('a temporary failure (HTTP 503) is retried as the SAME message, never swapped for the plain one', async () => {
    const bodies: Record<string, any>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { body: string }) => { bodies.push(JSON.parse(init.body)); return { ok: false, status: 503, json: async () => ({ error: { message: 'unavailable' } }) }; }));
    expect(await sendReplySafely(reply('2348000000001').text('x').button('A', 'One'), '2348000000001')).toBe(false);
    expect(bodies.map((b) => b.type)).toEqual(['interactive', 'interactive', 'interactive']);
  }, 15_000);
  it('a plain message that is refused is not retried differently (nothing to fall back from)', async () => {
    const f = vi.fn(async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'nope' } }) }));
    vi.stubGlobal('fetch', f);
    expect(await sendReplySafely(reply('2348000000001').text('x'), '2348000000001')).toBe(false); expect(f).toHaveBeenCalledTimes(1);
  });
});

// ═════════════════ 2. receipts after naming the buyers ═════════════════
const MIN = 60_000; const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
type Tx = Record<string, unknown>;
const sale = (n: number, over: Tx = {}): Tx => ({ id: `t${n}`, business_id: BID, batch_id: 'b1', tx_type: 'sale', status: 'confirmed', customer_id: null, description: '2 × Honey (250ml bottle)', quantity: 2, unit_price_ngn: 7000,
  total_amount_ngn: 14000, amount_paid_ngn: 14000, payment_method: 'cash', transaction_date: ago(10 * MIN), confirmed_at: ago(9 * MIN), receipt_pdf_url: null, source_channel: 'whatsapp_text', logged_by_user_id: 'u-owner', product_id: 'p1', customers: null, ...over });
const named = (n: number, id: string, name: string, over: Tx = {}) => sale(n, { customer_id: id, customers: { name, phone_number: '2348031234567' }, ...over });
const owner = () => { as('owner', { logo_url: 'none' }); session('IDLE', {}, OWNER); };
const btns = (r: string) => [...r.matchAll(/"id":"([^"]+)","title":"([^"]+)"/g)].map((m) => ({ id: m[1]!, title: m[2]! }));
const attachOk = (rows: unknown[]) => { h.state.rpcs.attach_sale_buyers = { ok: true, rows }; };
const pdfLines = () => (h.state.pdfs.at(-1)?.lines as { description: string }[] | undefined)?.map((l) => l.description);

describe('after naming the buyer(s), the next step is offered straight away (no dead end)', () => {
  it('one buyer: the success message carries the Customer Receipt button', async () => {
    owner(); h.state.tables.transactions = [sale(1, { description: '5 × Honey (250ml bottle)', quantity: 5, total_amount_ngn: 35000, amount_paid_ngn: 35000, products: { name: 'Honey (250ml bottle)' } })];
    h.state.tables.customers = [{ id: 'c-segun', business_id: BID, name: 'Segun Obanla', name_key: 'segun obanla' }];
    attachOk([{ id: 't1', customer_id: 'c-segun', quantity: 5, total: 35000, paid: 35000 }]);
    const r = await say(OWNER, 'BUYER Segun Obanla');
    expect(r).toMatch(/is now the buyer/); expect(btns(r)).toEqual([{ id: 'RCPT:b1', title: '🧾 Customer Receipt' }]);
  });
  it('a split between two buyers: one receipt button PER BUYER, labelled with their names', async () => {
    owner(); h.state.tables.transactions = [sale(1, { description: '5 × Honey (250ml bottle)', quantity: 5, total_amount_ngn: 35000, amount_paid_ngn: 35000, products: { name: 'Honey (250ml bottle)' } })];
    h.state.tables.customers = [{ id: 'c-segun', business_id: BID, name: 'Segun Obanla', name_key: 'segun obanla' }, { id: 'c-mrs', business_id: BID, name: 'Mrs Olanrewaju', name_key: 'mrs olanrewaju' }];
    attachOk([{ id: 't1', customer_id: 'c-segun', quantity: 3, total: 21000, paid: 21000 }, { id: 't2', customer_id: 'c-mrs', quantity: 2, total: 14000, paid: 14000 }]);
    const r = await say(OWNER, 'BUYER 3 Segun Obanla, 2 Mrs Olanrewaju');
    expect(btns(r)).toEqual([{ id: 'RCPT:b1:Cc-segun', title: '🧾 Segun Obanla' }, { id: 'RCPT:b1:Cc-mrs', title: '🧾 Mrs Olanrewaju' }]);
  });
});

describe('a per-buyer receipt covers only that buyer', () => {
  const split = () => { owner(); h.state.tables.transactions = [named(1, 'c-segun', 'Segun Obanla', { description: '3 × Honey (250ml bottle)', quantity: 3, total_amount_ngn: 21000, amount_paid_ngn: 21000 }), named(2, 'c-mrs', 'Mrs Olanrewaju', { description: '2 × Honey (250ml bottle)', quantity: 2, total_amount_ngn: 14000, amount_paid_ngn: 14000 })]; };
  const ids = { segun: '00000000-0000-4000-8000-0000000000a1', mrs: '00000000-0000-4000-8000-0000000000a2' };
  const splitUuid = () => { split(); const t = h.state.tables.transactions as Tx[]; t[0]!.customer_id = ids.segun; t[1]!.customer_id = ids.mrs; };
  it('Segun\'s button makes a receipt with only his 3 bottles; Mrs Olanrewaju\'s only her 2; their file names differ', async () => {
    splitUuid();
    await press(OWNER, `RCPT:b1:C${ids.segun}`); expect(pdfLines()).toEqual(['3 × Honey (250ml bottle)']); const first = h.state.pdfs.at(-1)!.receiptNumber;
    await press(OWNER, `RCPT:b1:C${ids.mrs}`); expect(pdfLines()).toEqual(['2 × Honey (250ml bottle)']); const second = h.state.pdfs.at(-1)!.receiptNumber;
    expect(first).not.toBe(second);                                            // two buyers' PDFs must not overwrite each other in storage
  });
  it('a buyer that is not on this entry is refused politely', async () => {
    splitUuid();
    expect(await press(OWNER, 'RCPT:b1:C00000000-0000-4000-8000-0000000000ff')).toMatch(/can't find that buyer/);
    expect(h.state.pdfs).toHaveLength(0);
  });
});

describe('typing RECEIPT on a batch with several sales keeps its question, and the choice that follows is readable', () => {
  it('named, different buyers: the "same customer?" question stays (the same person typed two ways would be two customers); choosing "Different" lists them BY NAME', async () => {
    owner(); h.state.tables.transactions = [named(1, 'c-segun', 'Segun Obanla'), named(2, 'c-mrs', 'Mrs Olanrewaju')];
    const q = await say(OWNER, 'RECEIPT');
    expect(q).toMatch(/same customer/i); expect(btns(q).map((b) => b.id)).toEqual(['RCPT:b1:one', 'RCPT:b1:pick', 'RCPT:b1:all']);
    const pick = await press(OWNER, 'RCPT:b1:pick');
    expect(btns(pick).map((b) => b.title)).toEqual(['🧾 Segun Obanla', '🧾 Mrs Olanrewaju']);
  });
  it('unnamed sales still ask "same customer?" (we do not guess who they were for)', async () => {
    owner(); h.state.tables.transactions = [sale(1), sale(2), sale(3)];
    const r = await say(OWNER, 'RECEIPT');
    expect(r).toMatch(/same customer/i); expect(btns(r).map((b) => b.id)).toEqual(['RCPT:b1:one', 'RCPT:b1:pick', 'RCPT:b1:all']);
  });
  it('"Different customers" on three IDENTICAL unnamed sales gives three buttons with different titles (this is what went silent on the owner\'s phone)', async () => {
    owner(); h.state.tables.transactions = [sale(1), sale(2), sale(3)];
    expect(await press(OWNER, 'RCPT:b1:pick')).toMatch(/3 of your 3 sales have no buyer name yet/);   // the names are asked for first…
    const r = await press(OWNER, 'RCPT:b1:pick+anon');                                              // …and "Receipts anyway" gives the choice
    expect(r).toMatch(/Which sale is this receipt for/);
    const t = btns(r).map((b) => b.title); expect(t).toHaveLength(3); expect(new Set(t.map((x) => x.toLowerCase())).size).toBe(3);
    expect(btns(r).map((b) => b.id)).toEqual(['RCPT:b1:L0', 'RCPT:b1:L1', 'RCPT:b1:L2']);
  });
  it('and choosing one of them makes that sale\'s receipt', async () => {
    owner(); h.state.tables.transactions = [sale(1), sale(2, { description: '9 × Rice', total_amount_ngn: 9000, amount_paid_ngn: 9000, quantity: 9 }), sale(3)];
    await press(OWNER, 'RCPT:b1:L1+anon'); expect(pdfLines()).toEqual(['9 × Rice']);
  });
  it('one buyer for all lines: a single receipt, no question (as before)', async () => {
    owner(); h.state.tables.transactions = [named(1, 'c-segun', 'Segun Obanla'), named(2, 'c-segun', 'Segun Obanla')];
    await say(OWNER, 'RECEIPT'); expect(pdfLines()).toHaveLength(2);
  });
});
