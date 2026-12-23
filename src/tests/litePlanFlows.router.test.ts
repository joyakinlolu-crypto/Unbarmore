/** Lite in the real router: the plan menu, the pay buttons and the old-button safety, with the switch off and on. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
    REDIS_URL: 'redis://localhost:6379', PAYSTACK_SECRET_KEY: 'sk_test_realkey_12345', PAYSTACK_PLAN_LITE_MONTHLY: 'PLN_lite_monthly_1', PAYSTACK_PLAN_LITE_ANNUAL: 'PLN_lite_annual_1',
    PAYSTACK_PLAN_STARTER_MONTHLY: 'PLN_starter_monthly_1', PAYSTACK_PLAN_STARTER_ANNUAL: 'PLN_starter_annual_1', PAYSTACK_PLAN_GROWTH_MONTHLY: 'PLN_growth_monthly_1', PAYSTACK_PLAN_GROWTH_ANNUAL: 'PLN_growth_annual_1',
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
import { referralLink, shareText } from '../lib/shareText.js';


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

const buttons = (r: string) => [...r.matchAll(/"id":"([^"]+)"/g)].map((m) => m[1]!);

afterEach(() => { delete process.env.LITE_ENABLED; });
const free = () => { as('owner', { subscription_tier: 'free_limited', has_staff: 'solo' }); session('IDLE', {}, OWNER); };

describe('Lite OFF (the way every shop sees it today)', () => {
  it('plans menu is the old two-plan menu', async () => {
    free(); const r = await say(OWNER, 'PLANS');
    expect(r).not.toMatch(/Lite|Recommended/); expect(buttons(r)).not.toContain('PAY:lite:monthly');
  });
  it('an old Lite pay button shows the plans on offer, not a payment link', async () => {
    free(); const r = await press(OWNER, 'PAY:lite:monthly');
    expect(r).not.toMatch(/Tap to pay/); expect(buttons(r)).toContain('PAY:starter_5k:monthly');
  });
  it('a website link for Lite is treated as a plans request', async () => {
    free(); const r = await say(OWNER, 'Hi #shop-lite');
    expect(r).not.toMatch(/You picked/);
  });
});

describe('Lite ON', () => {
  it('plans menu shows three plans cheapest first (Lite, Starter, Growth), Starter recommended', async () => {
    process.env.LITE_ENABLED = 'true'; free(); const r = await say(OWNER, 'PLANS');
    expect(r).toMatch(/Starter\*\s*\(Recommended\)/); expect(r).toMatch(/Lite\*: ₦5,000\/mo/);
    const b = buttons(r); expect(b.slice(0, 6)).toEqual(['PAY:lite:monthly', 'PAY:lite:annual', 'PAY:starter_5k:monthly', 'PAY:starter_5k:annual', 'PAY:growth_15k:monthly', 'PAY:growth_15k:annual']);
    const t = String(r); expect(t.indexOf('*Lite*')).toBeLessThan(t.indexOf('*Starter*')); expect(t.indexOf('*Starter*')).toBeLessThan(t.indexOf('*Growth*'));   // the written plans are in the same order as the list
    expect(b.length).toBeLessThanOrEqual(10);   // WhatsApp lists hold at most 10 rows
  });
  it('a shop that told us it has staff sees Growth first (it reports every staff sale), then Lite, then Starter', async () => {
    process.env.LITE_ENABLED = 'true'; as('owner', { subscription_tier: 'free_limited', has_staff: 'yes' }); session('IDLE', {}, OWNER);
    const r = await say(OWNER, 'PLANS'); expect(buttons(r).slice(0, 6)).toEqual(['PAY:growth_15k:monthly', 'PAY:growth_15k:annual', 'PAY:lite:monthly', 'PAY:lite:annual', 'PAY:starter_5k:monthly', 'PAY:starter_5k:annual']);
  });
  it('the website link for Lite goes to paying for Lite', async () => {
    process.env.LITE_ENABLED = 'true'; free(); const r = await say(OWNER, 'Hi #shop-lite');
    expect(r).toMatch(/You picked \*Lite\*: ₦5,000\/month or ₦50,000\/year/); expect(buttons(r)).toEqual(['PAY:lite:monthly', 'PAY:lite:annual', 'PLANS']);
  });
});

describe('how to pay: card (renews itself) or transfer / bank', () => {
  const bodies: Record<string, any>[] = [];
  beforeEach(() => { bodies.length = 0; vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { body: string }) => { bodies.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({ status: true, message: 'ok', data: { authorization_url: 'https://checkout.paystack.com/abc', reference: `ref_${bodies.length}` } }) }; })); });
  afterEach(() => { vi.unstubAllGlobals(); });
  it('picking a plan asks how to pay, with two buttons, and starts NO payment yet', async () => {
    process.env.LITE_ENABLED = 'true'; free(); const r = await press(OWNER, 'PAY:growth_15k:monthly');
    expect(r).toMatch(/how do you want to pay/); expect(r).toMatch(/OPay, Moniepoint/); expect(buttons(r)).toEqual(['PAY:growth_15k:monthly:card', 'PAY:growth_15k:monthly:transfer']); expect(bodies).toHaveLength(0);
  });
  it('Card starts a Paystack PLAN (renews itself); Transfer starts a one-off charge with no plan, at the same price', async () => {
    process.env.LITE_ENABLED = 'true'; free();
    const c = await press(OWNER, 'PAY:growth_15k:monthly:card'); expect(c).toMatch(/Tap to pay \*₦25,000\*/); expect(c).toContain('https://checkout.paystack.com/abc');
    const t = await press(OWNER, 'PAY:growth_15k:monthly:transfer'); expect(t).toMatch(/Tap to pay \*₦25,000\*/); expect(t).toMatch(/bank, transfer or USSD/); expect(t).toMatch(/remind you before it ends/);
    expect(bodies[0]!.plan).toBe('PLN_growth_monthly_1'); expect(bodies[1]!.plan).toBeUndefined(); expect(bodies[1]!.amount).toBe(2_500_000); expect(bodies[1]!.metadata).toMatchObject({ tier: 'growth_15k', interval: 'monthly', pay_method: 'transfer' });
  });
  it('yearly works the same way, and the question says "year"', async () => {
    process.env.LITE_ENABLED = 'true'; free();
    const q = await press(OWNER, 'PAY:starter_5k:annual'); expect(q).toMatch(/renews itself every year/); expect(buttons(q)).toEqual(['PAY:starter_5k:annual:card', 'PAY:starter_5k:annual:transfer']);
    await press(OWNER, 'PAY:starter_5k:annual:transfer'); expect(bodies[0]!.amount).toBe(10_000_000); expect(bodies[0]!.plan).toBeUndefined();
  });
  it('a shop whose referral wallet applies is not asked (it is always a one-off charge) and still pays the reduced price', async () => {
    process.env.LITE_ENABLED = 'true'; as('owner', { subscription_tier: 'free_limited', has_staff: 'solo', referral_apply_to_renewal: true, referral_wallet_ngn: 3000 }); session('IDLE', {}, OWNER);
    const r = await press(OWNER, 'PAY:starter_5k:monthly'); expect(r).not.toMatch(/how do you want to pay/); expect(r).toMatch(/Tap to pay \*₦7,000\* \(₦3,000 wallet applied\)/); expect(bodies[0]!.plan).toBeUndefined();
  });
  it('a made-up method is ignored, and an old Lite button still cannot start Lite while it is off', async () => {
    process.env.LITE_ENABLED = 'true'; free(); await press(OWNER, 'PAY:growth_15k:monthly:crypto'); expect(bodies).toHaveLength(0);
    delete process.env.LITE_ENABLED; const r = await press(OWNER, 'PAY:lite:monthly:transfer'); expect(r).not.toMatch(/Tap to pay/); expect(bodies).toHaveLength(0);
  });
  it('every payment link given is remembered for the admin (plan, period, way, amount, Paystack reference); asking the question alone remembers nothing', async () => {
    process.env.LITE_ENABLED = 'true'; free(); h.state.log.length = 0;
    await press(OWNER, 'PAY:growth_15k:monthly');   // only the question
    expect(h.state.log.filter((e) => e.k === 'write' && e.name === 'checkout_attempts')).toHaveLength(0);
    await press(OWNER, 'PAY:growth_15k:monthly:card'); await press(OWNER, 'PAY:lite:annual:transfer');
    const rows = h.state.log.filter((e) => e.k === 'write' && e.name === 'checkout_attempts').map((e) => e.args as Record<string, unknown>);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ business_id: 'b1', tier: 'growth_15k', cycle: 'monthly', method: 'card', source: 'whatsapp', amount_ngn: 25_000, paystack_reference: 'ref_1' });
    expect(rows[1]).toMatchObject({ tier: 'lite', cycle: 'annual', method: 'transfer', source: 'whatsapp', amount_ngn: 50_000, paystack_reference: 'ref_2' });
  });
});

describe('bringing another shop: SHARE and REFER', () => {
  const link = () => referralLink('2348000000000', 'UNBAR-TEST');
  const body = (r: string) => (JSON.parse(r) as { text?: { body?: string }; interactive?: { body?: { text?: string } } }).text?.body ?? (JSON.parse(r) as { interactive?: { body?: { text?: string } } }).interactive?.body?.text ?? r;
  it('SHARE gives the English message and nothing else, ready to post or forward, with the shop\'s own link; the buttons switch language', async () => {
    free(); const r = await say(OWNER, 'SHARE');
    expect(body(r)).toBe(shareText('english', link())); expect(buttons(r)).toEqual(['SHARE:pidgin', 'SHARE:friend']);
    expect(link()).toBe('https://wa.me/2348000000000?text=Hi%20Unbarmore%20UNBAR-TEST');
  });
  it('SHARE PIDGIN and SHARE FRIEND give those; the buttons offer the other two', async () => {
    free();
    for (const [word, kind] of [['PIDGIN', 'pidgin'], ['FRIEND', 'friend'], ['ENGLISH', 'english']] as const) {
      const r = await say(OWNER, `share ${word.toLowerCase()}`); expect(body(r), word).toBe(shareText(kind, link())); expect(buttons(r), word).not.toContain(`SHARE:${kind}`); expect(buttons(r)).toHaveLength(2);
    }
  });
  it('tapping a button gives that message; a made-up one, or Yoruba (not offered yet), gives nothing', async () => {
    free(); expect(body(await press(OWNER, 'SHARE:pidgin'))).toBe(shareText('pidgin', link()));
    const yo = await press(OWNER, 'SHARE:yoruba'); expect(yo).not.toContain('14 days'); expect(yo).not.toContain('Unbarmore on WhatsApp');
    const bad = await press(OWNER, 'SHARE:klingon'); expect(bad).not.toContain('14 days'); expect(bad).not.toContain('Unbarmore on WhatsApp');
  });
  it('REFER shows how many shops were brought and how many paid, with names and a status only, and points to SHARE (no bare link any more)', async () => {
    free();
    h.state.tables.businesses = [
      { id: 'x1', name: 'Kemi Stores', created_at: '2026-12-20T10:00:00Z', referred_by_business_id: 'b1', referral_reward_paid: true, subscription_tier: 'starter_5k', subscription_expires_at: new Date(Date.now() + 86_400_000).toISOString() },
      { id: 'x2', name: 'Bola Shop', created_at: '2026-12-19T10:00:00Z', referred_by_business_id: 'b1', referral_reward_paid: false, subscription_tier: 'trial', subscription_expires_at: null },
      { id: 'x4', name: 'Ada Lapsed', created_at: '2026-12-01T10:00:00Z', referred_by_business_id: 'b1', referral_reward_paid: true, subscription_tier: 'free_limited', subscription_expires_at: '2026-12-10T10:00:00Z' },
      { id: 'x3', name: 'Tunde Fabrics', created_at: '2026-12-18T10:00:00Z', referred_by_business_id: 'b1', referral_reward_paid: false, subscription_tier: 'trial', subscription_expires_at: null },
    ];
    h.state.tables.transactions = [{ business_id: 'x2', status: 'confirmed' }];
    const t = body(await say(OWNER, 'REFER'));
    expect(t).toContain('You have brought *4 shops*: *2* paid.'); expect(t).toContain('✅ Kemi Stores: paid'); expect(t).toContain('✅ Ada Lapsed: paid');   // a shop that paid once and has since lapsed still counts: the reward was earned
    expect(t).toContain('✅ Kemi Stores: paid'); expect(t).toContain('🟢 Bola Shop: using it'); expect(t).toContain('⏳ Tunde Fabrics: joined');
    expect(t).toContain('send *SHARE*'); expect(t).not.toMatch(/wa\.me/); expect(t).not.toMatch(/₦[\d,]+ (in sales|revenue)/);
  });
  it('REFER with nobody brought yet tells them how to start', async () => {
    free(); h.state.tables.businesses = []; const t = body(await say(OWNER, 'REFER'));
    expect(t).toContain('You have not brought a shop yet. Send *SHARE*');
  });
});
