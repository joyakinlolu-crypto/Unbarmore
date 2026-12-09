/** CATCH-UP SLICE 1: DATES. Naming the day in a message, DATE / the 📅 button on the waiting card, and keeping the day through Edit, proven through the REAL router (harness copied from priceWarningRouter.test.ts). */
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
    photo: null as unknown, photoError: false, photoCalls: 0,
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
  return { ...real, routeMessage: vi.fn(async (input: { business: { owing?: string[] } }) => { h.state.routeCalls.push(input); return h.state.brain; }), readListPhoto: vi.fn(async () => { h.state.photoCalls++; if (h.state.photoError) throw new Error('boom'); return h.state.photo; }) };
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
  delete process.env.CATALOGUE_REVIEW_FOR;
  h.state.tables = {}; h.state.rpcs = {}; h.state.log = []; h.state.fetches = []; h.state.redis.clear(); h.state.brain = null; h.state.routeCalls = []; h.state.pdfs = []; h.state.photo = null; h.state.photoError = false; h.state.photoCalls = 0;
  h.state.rpcs = { consume_quota: true, confirm_batch: 1, undo_batch: true, refund_quota: null, ledger_summary: [{ revenue_ngn: '987654', cash_in_ngn: '500000', expenses_ngn: '100000', restock_ngn: '0', debt_collected_ngn: '40000', net_profit_ngn: '777777', tx_count: '3', cogs_ngn: '10', true_gross_ngn: '1', unpriced_revenue_ngn: '0' }] };
  session();
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
    const b = JSON.parse(init.body); h.state.fetches.push({ to: b.to, body: init.body });
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.1' }] }) };
  }));
});





const buttons = (r: string) => [...r.matchAll(/"id":"([^"]+)"/g)].map((m) => m[1]!);
const rpcArgs = (name: string) => h.state.log.filter((e) => e.k === 'rpc' && e.name === name).map((e) => e.args as Record<string, unknown>);
const pic = (from: string, caption?: string, id = 'media-1') => ({ from, id: `m${++seq}`, type: 'image', timestamp: String(Math.floor(Date.now() / 1000)), image: { id, mime_type: 'image/jpeg', ...(caption ? { caption } : {}) } }) as never;
function servePhoto() {
  const sent = (globalThis.fetch as unknown as (u: string, i: unknown) => Promise<unknown>);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body?: string }) => {
    if (url.startsWith('https://files.example/')) return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer };
    if (/\/media-1$/.test(url)) return { ok: true, status: 200, json: async () => ({ url: 'https://files.example/media-1', mime_type: 'image/jpeg', file_size: 4 }) };
    return sent(url, init);
  }));
}
const customersPhoto = (rows: Record<string, string>[] = [{ name: 'Mama Tunde', phone: '0803 123 4567' }, { name: 'Femi Bello', phone: '08051234567' }, { name: 'Kalu' }]) => { h.state.photo = { kind: 'customers', rows }; };
const pendingOf = (tk: string) => JSON.parse(String(h.state.redis.get(`pending:${OWNER}:${tk}`)));

describe('a photo of a notebook list', () => {
  it('IMPORT PHOTO asks for the photo; the next photo is read and shown line by line with Confirm / Cancel', async () => {
    as('owner'); session('IDLE', {}, OWNER); servePhoto(); customersPhoto();
    expect(await say(OWNER, 'IMPORT PHOTO')).toMatch(/Send me a clear photo/);
    const r = out(await handle(pic(OWNER), null));
    expect(r).toMatch(/I read 3 customers from your photo/);
    expect(r).toMatch(/Check this against your page/); expect(r).toMatch(/Mama Tunde/); expect(r).toMatch(/Handwriting is easy to misread/);
    expect(buttons(r).map((b) => b.split(':')[0])).toEqual(['ACTOK', 'ACTNO']);
    expect(h.state.routeCalls).toHaveLength(0);                       // the general AI router never saw it
    expect(writes('customers')).toHaveLength(0);                      // nothing saved before Confirm
    expect(rpcArgs('consume_quota').some((a) => a.p_metric === 'ocr_scans_used_this_month' || a.metric === 'ocr_scans_used_this_month' || JSON.stringify(a).includes('ocr_scans_used_this_month'))).toBe(true);
  });
  it('a photo captioned "my customers" works without typing anything first', async () => {
    as('owner'); session('IDLE', {}, OWNER); servePhoto(); customersPhoto();
    expect(out(await handle(pic(OWNER, 'my customers'), null))).toMatch(/I read 3 customers/);
  });
  it('a second page sent right after is read too', async () => {
    as('owner'); session('IDLE', {}, OWNER); servePhoto(); customersPhoto();
    await say(OWNER, 'IMPORT PHOTO');
    await handle(pic(OWNER), null);
    expect(out(await handle(pic(OWNER), null))).toMatch(/I read 3 customers/);
    expect(h.state.photoCalls).toBe(2);
  });
  it('the saved list holds names and phones only: an amount beside a name is never saved, and the owner is told how to record debts', async () => {
    as('owner'); session('IDLE', {}, OWNER); servePhoto(); customersPhoto([{ name: 'Femi', phone: '08051234567', amount: '14,000' }, { name: 'Kalu', amount: '28k' }]);
    const r = out(await handle(pic(OWNER, 'customers'), null));
    expect(r).toMatch(/amount next to 2 names/); expect(r).toMatch(/Femi owes me 14k/);
    const pending = pendingOf(/ACTOK:(\w+)/.exec(r)![1]!);
    expect(pending.kind).toBe('clients');
    expect(JSON.stringify(pending.items)).not.toMatch(/14|28|amount/);
  });
  it('a product list photo opens the line-by-line catalogue review (nothing saved), with the buttons in a short second message', async () => {
    process.env.CATALOGUE_REVIEW_FOR = 'all';
    as('owner'); session('IDLE', {}, OWNER); servePhoto();
    h.state.photo = { kind: 'products', rows: [{ name: 'Lace', price: '15,000', cost: '9k', quantity: '10' }, { name: 'Ankara', price: '8000' }], supplier: 'Mama Ngozi' };
    const rep = await handle(pic(OWNER, 'price list'), null);
    const r = out(rep);
    expect(r).toMatch(/I read 2 products from your photo/); expect(r).toMatch(/Nothing is saved yet/); expect(r).toMatch(/Supplier on the page: Mama Ngozi/);
    expect(buttons(r)).toEqual([]);                                            // the long review is plain text (button messages are cut at 1,024 characters)
    expect(rep!.followUps).toHaveLength(1);
    expect(buttons(out(rep!.followUps[0]!)).map((b) => b.split(':')[0])).toEqual(['ACTOK', 'ACTNO']);
    expect(writes('products')).toHaveLength(0);
  });
  it('CONTROLLED RELEASE: with the switch off (the default) a product-list photo gets the old preview exactly as before; a business on the test list gets the new review', async () => {
    as('owner'); session('IDLE', {}, OWNER); servePhoto();
    h.state.photo = { kind: 'products', rows: [{ name: 'Lace', price: '15,000', cost: '9k', quantity: '10' }] };
    const old = out(await handle(pic(OWNER, 'price list'), null));
    expect(old).toMatch(/I read 1 product from your photo/); expect(old).toMatch(/Check this against your page/); expect(old).not.toMatch(/Nothing is saved yet/);
    process.env.CATALOGUE_REVIEW_FOR = 'someone-else';
    expect(out(await handle(pic(OWNER, 'price list'), null))).not.toMatch(/Nothing is saved yet/);
    process.env.CATALOGUE_REVIEW_FOR = `x, ${BID}`;
    expect(out(await handle(pic(OWNER, 'price list'), null))).toMatch(/Nothing is saved yet/);
  });
  it('the IMPORT PHOTO prompt only promises the new behaviour to businesses that have it', async () => {
    as('owner'); session('IDLE', {}, OWNER);
    expect(await say(OWNER, 'IMPORT PHOTO')).not.toMatch(/keep their stock/);
    process.env.CATALOGUE_REVIEW_FOR = 'all';
    expect(await say(OWNER, 'IMPORT PHOTO')).toMatch(/keep their stock/);
  });
  it('typing FIX / REMOVE / OK while the review is open edits it; the same words with no review go to the normal router', async () => {
    process.env.CATALOGUE_REVIEW_FOR = 'all';
    as('owner'); session('IDLE', {}, OWNER); servePhoto();
    h.state.photo = { kind: 'products', rows: [{ name: 'Soap', price: '500' }, { name: 'Rice', price: '900' }] };
    brain({ intent: 'UNCLEAR', clarification_needed: 'what?' });
    expect(await say(OWNER, 'REMOVE 1')).not.toMatch(/Line 1/);                // no review open: not taken over
    expect(h.state.routeCalls.length).toBeGreaterThan(0);
    const before = h.state.routeCalls.length;
    await handle(pic(OWNER, 'price list'), null);
    const r = await say(OWNER, 'FIX 2 price 950');
    expect(r).toMatch(/Line 2 \(Rice\): price is now ₦950/);
    expect(await say(OWNER, 'REMOVE 1')).toMatch(/Soap\) removed/);
    expect(h.state.routeCalls.length).toBe(before);                            // none of that reached the AI router
    expect(writes('products')).toHaveLength(0);
  });
  it('tapping Save adds only the new product and never writes stock to one already on the list', async () => {
    process.env.CATALOGUE_REVIEW_FOR = 'all';
    as('owner'); session('IDLE', {}, OWNER); servePhoto();
    h.state.tables.products = [{ id: 'p1', business_id: BID, name: 'Lace', name_key: 'lace', sku_code: 'UNB-7K2', stock_qty: 10, cost_price_ngn: 15000, selling_price_ngn: 20000 }];
    h.state.photo = { kind: 'products', rows: [{ name: 'Soap', price: '500', quantity: '30' }, { name: 'Lace', price: '99000', quantity: '500' }] };
    const rep = await handle(pic(OWNER, 'price list'), null);
    const tk = /ACTOK:(\w+)/.exec(out(rep!.followUps[0]!))![1]!;
    expect(out(rep)).toMatch(/₦20,000 → ₦99,000/); expect(out(rep)).toMatch(/big change/);
    await press(OWNER, `ACTOK:${tk}`);
    const w = writes('products');
    expect(w.map((x) => x.op)).toEqual(['insert']);                            // one insert, no update of Lace
    expect(JSON.stringify(w[0]!.args)).toMatch(/Soap/); expect(JSON.stringify(w[0]!.args)).not.toMatch(/Lace/);
  });
  it('staff typing review words cannot touch the owner\'s open review', async () => {
    process.env.CATALOGUE_REVIEW_FOR = 'all';
    as('owner'); session('IDLE', {}, OWNER); servePhoto();
    h.state.photo = { kind: 'products', rows: [{ name: 'Soap', price: '500' }] };
    await handle(pic(OWNER, 'price list'), null);
    h.state.tables.business_users = [{ id: 'u-staff', business_id: BID, phone_number: STAFF, full_name: 'Ngozi', role: 'staff', is_active: true, businesses: business() }];
    await say(STAFF, 'REMOVE 1');
    expect([...h.state.redis.keys()].some((k) => k.startsWith('catreview:' + STAFF))).toBe(false);
    expect(String(h.state.redis.get(`catreview:${OWNER}`))).not.toBe('');
  });
  it('a product photo with no readable names gives the photo reading back and opens no review', async () => {
    process.env.CATALOGUE_REVIEW_FOR = 'all';
    as('owner'); session('IDLE', {}, OWNER); servePhoto();
    h.state.photo = { kind: 'products', rows: [{ name: '12' }] };
    expect(out(await handle(pic(OWNER, 'price list'), null))).toMatch(/could not find product names/);
    expect(rpcCalled('refund_quota')).toBe(true);
    expect(h.state.redis.get(`catreview:${OWNER}`)).toBeUndefined();
  });
  it('a product photo for a video is NOT swallowed: no command, a price in the caption, or a photo that arrives after other words', async () => {
    as('owner'); session('IDLE', {}, OWNER); servePhoto(); customersPhoto();
    await handle(pic(OWNER), null);                                     // no command, no caption
    await handle(pic(OWNER, 'Lace for my customers 15000'), null);      // price in the caption
    await say(OWNER, 'IMPORT PHOTO'); await say(OWNER, 'Hi');           // asked, then said something else
    await handle(pic(OWNER), null);
    expect(h.state.photoCalls).toBe(0);
  });
  it('staff cannot import: even with a captioned photo nothing is read', async () => {
    as('staff'); session('IDLE', {}, STAFF); servePhoto(); customersPhoto();
    await handle(pic(STAFF, 'my customers'), null);
    expect(h.state.photoCalls).toBe(0);
    expect(await say(STAFF, 'IMPORT PHOTO')).toMatch(/owner/i);
  });
  it('a photo that is not a list is refused kindly and the photo allowance is given back', async () => {
    as('owner'); session('IDLE', {}, OWNER); servePhoto(); h.state.photo = { kind: 'other', rows: [] };
    expect(out(await handle(pic(OWNER, 'customers'), null))).toMatch(/does not look like a list/);
    expect(rpcCalled('refund_quota')).toBe(true);
  });
  it('when the AI is down the owner is told to try again or use a file, and the allowance is given back', async () => {
    as('owner'); session('IDLE', {}, OWNER); servePhoto(); h.state.photoError = true;
    const r = out(await handle(pic(OWNER, 'customers'), null));
    expect(r).toMatch(/could not read that photo just now/); expect(r).toMatch(/Excel or CSV/);
    expect(rpcCalled('refund_quota')).toBe(true);
  });
  it('out of photo readings: told plainly, and the list is not read', async () => {
    as('owner', { subscription_tier: 'free_limited' }); session('IDLE', {}, OWNER); servePhoto(); customersPhoto(); h.state.rpcs.consume_quota = false;
    expect(out(await handle(pic(OWNER, 'customers'), null))).toMatch(/paid plans.*Excel or CSV/s);
    expect(h.state.photoCalls).toBe(0);
  });
});
