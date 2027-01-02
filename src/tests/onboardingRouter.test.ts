/** FIRST-TIME USER: the welcome, the three quick questions (name → what you sell → how you heard), the escape hatches, and the team view NEW SHOPS. Through the REAL router (harness copied from importRouter.test.ts). */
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
    heard: '' as string,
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
    async sadd(k: string, ...v: string[]) { const set = (state.redis.get(k) as Set<string> | undefined) ?? new Set<string>(); v.forEach((x) => set.add(x)); state.redis.set(k, set); return v.length; }
    async scard(k: string) { const set = state.redis.get(k); return set instanceof Set ? set.size : 0; }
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
  return { ...real, transcribeVoice: vi.fn(async () => h.state.heard), routeMessage: vi.fn(async (input: { business: { owing?: string[] } }) => { h.state.routeCalls.push(input); return h.state.brain; }) };
});

vi.mock('../services/whatsapp.js', async (orig) => {
  const real = await orig<typeof import('../services/whatsapp.js')>();
  return { ...real, downloadMedia: vi.fn(async () => ({ data: Buffer.from('x'), mimeType: 'audio/ogg' })) };
});

import { handle, processInbound } from '../workers/messageWorker.js';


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
  h.state.tables = {}; h.state.rpcs = {}; h.state.log = []; h.state.fetches = []; h.state.redis.clear(); h.state.brain = null; h.state.routeCalls = []; h.state.pdfs = []; h.state.heard = '';
  h.state.rpcs = { consume_quota: true, confirm_batch: 1, undo_batch: true, refund_quota: null, ledger_summary: [{ revenue_ngn: '987654', cash_in_ngn: '500000', expenses_ngn: '100000', restock_ngn: '0', debt_collected_ngn: '40000', net_profit_ngn: '777777', tx_count: '3', cogs_ngn: '10', true_gross_ngn: '1', unpriced_revenue_ngn: '0' }] };
  session();
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
    const b = JSON.parse(init.body); h.state.fetches.push({ to: b.to, body: init.body });
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.1' }] }) };
  }));
});


// ───────────── the scenarios ─────────────
const NEWBIE = '2348099999999';
const buttonIds = (r: string) => [...r.matchAll(/"id":"([^"]+)"/g)].map((m) => m[1]!);
const sessionWrites = () => writes('whatsapp_sessions').map((w) => (w.args as { current_state: string; pending_payload: Record<string, unknown> }));
const lastState = () => sessionWrites().at(-1)?.current_state;
const bizUpdates = () => writes('businesses').filter((w) => w.op === 'update').map((w) => w.args as Record<string, unknown>);
/** Put the person mid-questions: they already have a shop (created on their first message) and sit at `state`. */
const midway = (state: string, payload: Record<string, unknown> = {}, biz: Record<string, unknown> = { name: 'My Business' }) => {
  as('owner', biz);
  session(state, { hook: 'generic', skipHeard: false, _at: Date.now(), ...payload }, OWNER);
};

describe('first contact: explain, then ask for ONE TAP', () => {
  it('a plain "Hi" gets the shop at once: a two-line welcome and the first win, with NO setup questions in front of it', async () => {
    h.state.tables.businesses = [business({ name: 'My Business', owner_phone: NEWBIE })];
    const r = await say(NEWBIE, 'Hi');
    expect(r).toContain('Welcome to *Unbarmore*'); expect(r).toContain('14 days free'); expect(r).toContain('No long forms');
    expect(r).toContain('What do you forget most'); expect(buttonIds(r)).toEqual(['PAIN_OWE', 'PAIN_STOCK', 'PAIN_FOLLOW']);
    expect(r).not.toContain('One tap to start'); expect(buttonIds(r).some((b) => b.startsWith('ONB_'))).toBe(false);   // no products/services/both, no "how did you hear"
    expect(r).not.toContain('What is your business name?');   // the NAME is asked after the first win
    expect(lastState()).toBe('IDLE');
    expect(h.state.redis.has(`heard_ask:${NEWBIE}`)).toBe(true);    // "how did you hear" is asked later, after the first win
    expect(h.state.redis.has(`unnamed:${NEWBIE}`)).toBe(true);
  });

  it('a flyer link lands straight on the flyer task, and a tagged link means "how did you hear" is never asked', async () => {
    h.state.tables.businesses = [business({ name: 'My Business', owner_phone: NEWBIE })];
    const r = await say(NEWBIE, 'Make a flyer for me #fb-flyer');
    expect(r).toMatch(/Send ONE product photo/); expect(r).not.toContain('One tap to start');
    expect(lastState()).toBe('IDLE');
    expect(h.state.redis.has(`heard_ask:${NEWBIE}`)).toBe(false);
    expect(bizUpdates().some((u) => u.signup_source === 'fb-flyer')).toBe(true);
  });
});

describe('a shop that signs up from an outreach lead\'s own link', () => {
  it('the code in the first message ties the new shop to that lead, even from another phone; an ordinary tagged link touches no lead by code', async () => {
    h.state.tables.businesses = [business({ name: 'My Business', owner_phone: NEWBIE })];
    await say(NEWBIE, 'Hi #outreach k7m2p9xa');
    const byCode = () => writes('outreach_leads').filter((w) => w.op === 'update' && w.eq?.code === 'k7m2p9xa');
    expect(byCode()).toHaveLength(1);
    expect(byCode()[0]!.args).toMatchObject({ status: 'converted' });
    expect(bizUpdates().some((u) => u.signup_source === 'outreach')).toBe(true);
    h.state.log.length = 0;
    await say(NEWBIE, 'Make a flyer for me #fb-flyer');
    expect(writes('outreach_leads').some((w) => w.eq?.code)).toBe(false);
  });
});

describe('arriving from the founder\'s outreach link: the promised task comes first, in two lines of welcome', () => {
  const arrive = async (body: string) => { h.state.tables.businesses = [business({ name: 'My Business', owner_phone: NEWBIE })]; return say(NEWBIE, body); };
  it('the profit link: a short welcome, then "tell me your last sale", with NO shop questions in front of it', async () => {
    const r = await arrive('Help me see what I really made #outreach k7m2p9xa');
    expect(r).toContain('Welcome to *Unbarmore*'); expect(r).toContain('14 days free'); expect(r).toContain('No long forms');
    expect(r).toContain('Let\'s see what you really made'); expect(r).toContain('Sold 2 lace 40k');
    expect(r).not.toMatch(/quick questions|1\. What do you sell or do\?/);
    expect(r).not.toContain('record your sales and expenses, so you know');       // the long list of benefits is not repeated
    expect(lastState()).toBe('IDLE'); expect(bizUpdates().some((u) => u.signup_source === 'outreach')).toBe(true);
    expect([...h.state.redis.keys()].some((k) => k.startsWith('unnamed:'))).toBe(true);           // the business name is still asked softly after the first result
  });
  it('the owed-money link lands on the debt task, the quiet-customers link on the win-back task, the plain link on the pick-one menu', async () => {
    expect(await arrive('Help me track who owes me #outreach k7m2p9xa')).toContain('get your debts on the record');
    h.state.redis.clear(); session();
    expect(await arrive('Remind my quiet customers #outreach k7m2p9xa')).toContain('bring quiet customers back');
    h.state.redis.clear(); session();
    const plain = await arrive('Hi #outreach k7m2p9xa');
    expect(plain).toContain('What do you forget most'); expect(buttonIds(plain)).toContain('PAIN_OWE');
    expect(plain).not.toMatch(/quick questions/);
  });
  it('the free-receipt link lands on "your first customer receipt" (Confirm, then Customer Receipt), and a receipt tag does the same', async () => {
    const r = await arrive('Make a receipt for my customer #outreach k7m2p9xa');
    expect(r).toContain('Welcome to *Unbarmore*'); expect(r).toContain('Your first customer receipt'); expect(r).toContain('then tap *Customer Receipt*'); expect(r).not.toMatch(/quick questions/);
    h.state.redis.clear(); session();
    const tag = await arrive('Hi #receipt-fb');                                                     // any tagged link now lands on its own first win too, with no questions first
    expect(tag).toContain('Your first customer receipt'); expect(lastState()).toBe('IDLE');
  });
  it('the three new pain links land on their own first win, with no questions first', async () => {
    const alert = await arrive('Help me check a transfer alert #outreach k7m2p9xa'); expect(alert).toContain('Welcome to *Unbarmore*'); expect(alert).toContain('check a transfer alert'); expect(alert).not.toMatch(/quick questions/);
    h.state.redis.clear(); session(); const prices = await arrive('Help me never sell too cheap #outreach k7m2p9xa'); expect(prices).toContain('never sell too cheap'); expect(prices).not.toMatch(/quick questions/);
    h.state.redis.clear(); session(); const asked = await arrive('Remind me who asked my price #outreach k7m2p9xa'); expect(asked).toContain('does not go cold'); expect(asked).not.toMatch(/quick questions/);
  });
  it('everyone else now gets the same: welcome, then the first win, no questions', async () => {
    const other = await arrive('Hi #fb'); expect(other).toContain('No long forms'); expect(other).not.toContain('One tap to start'); expect(lastState()).toBe('IDLE');
    h.state.redis.clear(); session(); h.state.log = [];
    const plain = await arrive('Hi'); expect(plain).toContain('What do you forget most'); expect(lastState()).toBe('IDLE');
  });
  it('their answer to the task is handled normally: they are an ordinary shop now, not mid-questions', async () => {
    await arrive('Help me see what I really made #outreach k7m2p9xa');
    expect(sessionWrites().every((w) => w.current_state !== 'ONBOARDING_ABOUT')).toBe(true);
  });
});

describe('question 1: business name', () => {
  it('saves the name (even from a sentence) and asks question 2', async () => {
    midway('ONBOARDING_NAME');
    const r = await say(OWNER, 'My business name is Ada Fabrics. We sell lace.');
    expect(bizUpdates().some((u) => u.name === 'Ada Fabrics')).toBe(true);
    expect(r).toContain('Ada Fabrics');
    expect(r).toContain('What do you sell or do?');
    expect(buttonIds(r)).toContain('ONB_ASKIP');
    expect(lastState()).toBe('ONBOARDING_ABOUT');
  });
  it('"Hi" at this question is NOT swallowed by the greeting: it asks again once, with a Skip', async () => {
    midway('ONBOARDING_NAME');
    const r = await say(OWNER, 'Hi');
    expect(r).toContain('short name');
    expect(buttonIds(r)).toContain('ONB_NSKIP');
    expect(r).not.toContain('Hello, *My Business*');
    expect(lastState()).toBe('ONBOARDING_NAME');
    expect(bizUpdates().some((u) => 'name' in u)).toBe(false);
  });
  it('a second unusable answer moves on instead of trapping them; they stay unnamed (the soft ask continues later)', async () => {
    midway('ONBOARDING_NAME', { tries: 1 });
    const r = await say(OWNER, 'ok');
    expect(r).toContain('What do you sell or do?');
    expect(bizUpdates().some((u) => 'name' in u)).toBe(false);
    expect(lastState()).toBe('ONBOARDING_ABOUT');
  });
  it('typing skip, or tapping Skip for now, moves on', async () => {
    midway('ONBOARDING_NAME');
    expect(await say(OWNER, 'skip')).toContain('What do you sell or do?');
    midway('ONBOARDING_NAME');
    expect(await press(OWNER, 'ONB_NSKIP')).toContain('What do you sell or do?');
  });
});

describe('question 2: what you sell', () => {
  it.each([['Ankara and lace', 'Ankara and lace'], ['I dey sell pure honey', 'pure honey'], ['we deal in hair and wigs', 'hair and wigs'], ['I Sell radio air time for adverts', 'radio air time for adverts'], ['I sell air time as slots on radio', 'air time as slots on radio']])('"%s" is saved as "%s", then question 3 with buttons', async (said, saved) => {
    midway('ONBOARDING_ABOUT', {}, { name: 'Ada Fabrics' });
    const r = await say(OWNER, said);
    expect(bizUpdates().some((u) => u.about_business === saved)).toBe(true);
    expect(r).toContain('Do you sell products, offer services, or both?');
    expect(buttonIds(r)).toEqual(['ONB_KIND:products', 'ONB_KIND:services', 'ONB_KIND:both']);
    expect(lastState()).toBe('ONBOARDING_KIND');
  });
  it('when the link already told us how they heard, "how did you hear" is skipped and they land on the first win after the kind tap', async () => {
    midway('ONBOARDING_ABOUT', { skipHeard: true, hook: 'flyer' }, { name: 'Ada Fabrics' });
    expect(await say(OWNER, 'Ankara and lace')).toContain('Do you sell products');
    midway('ONBOARDING_KIND', { skipHeard: true, hook: 'flyer', about: 'Ankara and lace' }, { name: 'Ada Fabrics' });
    const r = await press(OWNER, 'ONB_KIND:products');
    expect(r).not.toContain('How did you hear');
    expect(r).toContain("You're all set, *Ada Fabrics*");
    expect(r).toContain('*Ankara and lace* business');
    expect(r).toContain('flyer Ankara gown 15k');
    expect(lastState()).toBe('IDLE');
  });
  it('skip is fine: nothing is saved and the next question still comes', async () => {
    midway('ONBOARDING_ABOUT', {}, { name: 'Ada Fabrics' });
    const r = await press(OWNER, 'ONB_ASKIP');
    expect(r).toContain('Do you sell products');
    expect(bizUpdates().some((u) => 'about_business' in u)).toBe(false);
  });
});

describe('question 3: how you heard (the one that went missing)', () => {
  it.each([['ONB_SRC:facebook', 'facebook'], ['ONB_SRC:radio', 'radio']])('tapping %s records %s and shows the first win', async (id, heard) => {
    midway('ONBOARDING_REFERRAL', { about: 'Ankara and lace' }, { name: 'Ada Fabrics' });
    const r = await press(OWNER, id);
    expect(bizUpdates().some((u) => u.heard_from === heard)).toBe(true);
    expect(r).toContain("You're all set, *Ada Fabrics*");
    expect(r).toContain('What do you forget most');
    expect(buttonIds(r)).toEqual(['PAIN_OWE', 'PAIN_STOCK', 'PAIN_FOLLOW']);
    expect(lastState()).toBe('IDLE');
  });
  it.each([['Instagram', 'instagram'], ['i saw you on tiktok', 'tiktok'], ['radio', 'radio']])('typing "%s" records %s', async (said, heard) => {
    midway('ONBOARDING_REFERRAL', {}, { name: 'Ada Fabrics' });
    await say(OWNER, said);
    expect(bizUpdates().some((u) => u.heard_from === heard)).toBe(true);
    expect(lastState()).toBe('IDLE');
  });
  it('"a friend" asks WHICH friend, so they can be thanked, and waits', async () => {
    midway('ONBOARDING_REFERRAL', {}, { name: 'Ada Fabrics' });
    const r = await say(OWNER, 'a friend told me');
    expect(r).toContain('business name or phone number');
    expect(buttonIds(r)).toContain('ONB_SKIP');
    expect(bizUpdates().some((u) => u.heard_from === 'friend')).toBe(true);
    expect(lastState()).not.toBe('IDLE');
  });
  it('Skip, typed or tapped, finishes without recording anything', async () => {
    midway('ONBOARDING_REFERRAL', {}, { name: 'Ada Fabrics' });
    expect(await say(OWNER, 'skip')).toContain("You're all set");
    midway('ONBOARDING_REFERRAL', {}, { name: 'Ada Fabrics' });
    expect(await press(OWNER, 'ONB_SKIP')).toContain("You're all set");
    expect(bizUpdates().some((u) => 'heard_from' in u)).toBe(false);
  });
});

describe('nobody is trapped', () => {
  it('a sale typed in answer to a question is real work: the questions are dropped and the name is NOT "sold 2 lace…"', async () => {
    midway('ONBOARDING_NAME');
    brain({ intent: 'CHAT', reply_text: 'ok' });
    await say(OWNER, 'sold 2 lace 50k cash').catch(() => '');
    expect(bizUpdates().some((u) => 'name' in u)).toBe(false);
    expect(lastState()).toBe('IDLE');
  });
  it('someone who comes back after two days is not interrogated mid-way', async () => {
    midway('ONBOARDING_ABOUT', { _at: Date.now() - 3 * 86_400_000 }, { name: 'Ada Fabrics' });
    brain({ intent: 'CHAT', reply_text: 'ok' });
    await say(OWNER, 'Good evening, I want to record my stock').catch(() => '');
    expect(bizUpdates().some((u) => 'about_business' in u)).toBe(false);
    expect(lastState()).toBe('IDLE');
  });
  it('typing MENU in the middle still works (commands run before the questions)', async () => {
    midway('ONBOARDING_ABOUT', {}, { name: 'Ada Fabrics' });
    expect(await say(OWNER, 'MENU')).not.toContain('2. What do you sell');
  });
  it('staff can never answer the owner\'s onboarding questions', async () => {
    as('staff');
    session('ONBOARDING_ABOUT', { hook: 'generic', _at: Date.now() }, STAFF);
    expect(await say(STAFF, 'Ankara and lace')).toMatch(/owner/i);
    expect(bizUpdates().some((u) => 'about_business' in u)).toBe(false);
  });
});

describe('the team can see who signed up', () => {
  it('NEW SHOPS lists name, what they sell, how they heard, and whether they have started', async () => {
    const { newShopsReply } = await import('../flows/sources.js');
    h.state.tables.businesses = [
      { id: 'b1', name: 'Ada Fabrics', owner_phone: '2348031111111', created_at: new Date(Date.now() - 2 * 3_600_000).toISOString(), signup_source: 'radio', about_business: 'Ankara and lace', heard_from: 'radio', subscription_tier: 'trial' },
      { id: 'b2', name: 'My Business', owner_phone: '2348032222222', created_at: new Date().toISOString(), signup_source: null, about_business: null, heard_from: null, subscription_tier: 'trial' },
      { id: 'b3', name: 'Fake Test', owner_phone: '2349000000555', created_at: new Date().toISOString(), signup_source: null, about_business: null, heard_from: null, subscription_tier: 'trial' },
    ];
    h.state.tables.transactions = [{ business_id: 'b1', status: 'confirmed' }];
    const text = JSON.stringify((await newShopsReply('2348000000000')).toPayload());
    expect(text).toContain('Ada Fabrics');
    expect(text).toContain('Ankara and lace');
    expect(text).toContain('via radio');
    expect(text).toContain('has logged');
    expect(text).toContain('not told yet');
    expect(text).toContain('not logged yet');
    expect(text).not.toContain('Fake Test');
  });
});


describe('voice notes during setup, and message spacing', () => {
  const voice = (from: string) => ({ from, id: `m${++seq}`, type: 'audio', timestamp: String(Math.floor(Date.now() / 1000)), audio: { id: 'a1' } }) as never;
  it('a voice note answers question 2 exactly like typing', async () => {
    midway('ONBOARDING_ABOUT', {}, { name: 'Ada Fabrics' });
    h.state.heard = 'I dey sell pure honey';
    const r = out(await handle(voice(OWNER), null));
    expect(bizUpdates().some((u) => u.about_business === 'pure honey')).toBe(true);
    expect(r).toContain('Do you sell products');
    expect(h.state.routeCalls.length).toBe(0);
  });
  it('a voice note answers question 1 (the name)', async () => {
    midway('ONBOARDING_NAME');
    h.state.heard = 'Ada Fabrics';
    expect(out(await handle(voice(OWNER), null))).toContain('What do you sell or do?');
  });
  it('an unintelligible voice note gets a kind retry with a Skip button, and keeps the question open', async () => {
    midway('ONBOARDING_ABOUT', {}, { name: 'Ada Fabrics' });
    h.state.heard = '';
    const r = out(await handle(voice(OWNER), null));
    expect(r).toContain('could not hear that clearly');
    expect(buttonIds(r)).toEqual(['ONB_ASKIP']);
    expect(sessionWrites().length).toBe(0);
  });
  it('a voice note that is really a sale leaves setup and goes to the brain', async () => {
    midway('ONBOARDING_ABOUT', {}, { name: 'Ada Fabrics' });
    h.state.heard = 'sold 2 lace to Mama Tunde for 40000';
    brain({ intent: 'unknown' });
    await handle(voice(OWNER), null);
    expect(h.state.routeCalls.length).toBe(1);
  });
  it('blank lines are kept as spacing, but never doubled or at the ends', async () => {
    const { reply } = await import('../services/whatsapp.js');
    const body = (reply('2348000000001').text('', 'A', '', '', 'B', '') as unknown as { toPayload(): { text: { body: string } } }).toPayload().text.body;
    expect(body).toBe('A\n\nB');
  });
});

describe('question 2 versus a real sale', () => {
  it('a sale with an amount still leaves setup and goes to the brain', async () => {
    midway('ONBOARDING_ABOUT', {}, { name: 'Ada Fabrics' });
    brain({ intent: 'unknown' });
    await say(OWNER, 'I sold 2 lace for 40000');
    expect(h.state.routeCalls.length).toBe(1);
  });
});

describe('people who sell services, not stock', () => {
  it('question 2 gives a service example, and the first win shows how to log a service', async () => {
    midway('ONBOARDING_ABOUT', { skipHeard: true }, { name: 'Ada Braids' });
    await say(OWNER, 'I do braiding and makeup');
    expect(bizUpdates().some((u) => u.about_business === 'braiding and makeup')).toBe(true);
    const r = await press(OWNER, 'ONB_KIND:services');
    expect(bizUpdates().some((u) => u.business_kind === 'services')).toBe(true);
    expect(r).toContain('Did braids for Ada 15k');
    expect(r).not.toContain('Sold 2 lace');
    expect(buttonIds(r)).toContain('PAIN_PROFIT');          // no "Stock & prices" button for someone with no stock
    expect(buttonIds(r)).not.toContain('PAIN_STOCK');
  });
  it('products get the stock example and the stock button; both get both examples', async () => {
    midway('ONBOARDING_KIND', { skipHeard: true }, { name: 'Ada Fabrics' });
    const a = await press(OWNER, 'ONB_KIND:products');
    expect(a).toContain('Sold 2 lace 40k'); expect(a).not.toContain('Did braids'); expect(buttonIds(a)).toContain('PAIN_STOCK');
    midway('ONBOARDING_KIND', { skipHeard: true }, { name: 'Ada Fabrics' });
    const b = await press(OWNER, 'ONB_KIND:both');
    expect(b).toContain('Sold 2 lace 40k'); expect(b).toContain('Did braids');
  });
  it.each([['services', 'services'], ['I sell goods', 'products'], ['both o', 'both'], ['products and services', 'both']])('typing "%s" at the kind question means %s', async (said, kind) => {
    midway('ONBOARDING_KIND', {}, { name: 'Ada Fabrics' });
    const r = await say(OWNER, said);
    expect(bizUpdates().some((u) => u.business_kind === kind)).toBe(true);
    expect(r).toContain('How did you hear about Unbarmore?');
    expect(lastState()).toBe('ONBOARDING_REFERRAL');
  });
  it('an unclear answer is asked once more with the buttons, then we move on without saving', async () => {
    midway('ONBOARDING_KIND', {}, { name: 'Ada Fabrics' });
    expect(buttonIds(await say(OWNER, 'hmm'))).toEqual(['ONB_KIND:products', 'ONB_KIND:services', 'ONB_KIND:both']);
    midway('ONBOARDING_KIND', { tries: 1 }, { name: 'Ada Fabrics' });
    expect(await say(OWNER, 'hmm')).toContain('How did you hear');
    expect(bizUpdates().some((u) => 'business_kind' in u)).toBe(false);
  });
  it('a voice note answers the kind question', async () => {
    const { handle: h2 } = await import('../workers/messageWorker.js');
    midway('ONBOARDING_KIND', {}, { name: 'Ada Fabrics' });
    h.state.heard = 'na services I dey do';
    const v = { from: OWNER, id: `m${++seq}`, type: 'audio', timestamp: String(Math.floor(Date.now() / 1000)), audio: { id: 'a1' } } as never;
    expect(out(await h2(v, null))).toContain('How did you hear');
    expect(bizUpdates().some((u) => u.business_kind === 'services')).toBe(true);
  });
  it('the "no usable answer" retry also shows a service example', async () => {
    midway('ONBOARDING_ABOUT', {}, { name: 'Ada Braids' });
    expect(await say(OWNER, '👍')).toContain('braiding and makeup');
  });
});

describe('service mode in the live router', () => {
  it('the AI is told a service shop has no stock, and the Stock button shows profit instead', async () => {
    as('owner', { business_kind: 'services' });
    brain({ intent: 'unknown' });
    await say(OWNER, 'I bought hair for 20k');
    expect((h.state.routeCalls[0] as { business: { kind?: string } }).business.kind).toBe('services');
    const r = await press(OWNER, 'PAIN_STOCK');
    expect(r).not.toContain('never run out');
  });
  it('a shop with products is unchanged: no hint, Stock button still shows stock', async () => {
    as('owner', { business_kind: 'products' });
    brain({ intent: 'unknown' });
    await say(OWNER, 'I bought lace for 20k');
    expect((h.state.routeCalls[0] as { business: { kind?: string } }).business.kind).toBe('products');
    expect(await press(OWNER, 'PAIN_STOCK')).toContain('never run out');
  });
});

describe('event kit', () => {
  it('a bare LCCI from a new person is counted as the LCCI event and greeted as a guest', async () => {
    h.state.tables.businesses = [business({ name: 'My Business', owner_phone: NEWBIE })];
    const r = await say(NEWBIE, 'LCCI');
    expect(r).toContain('meet you at the *LCCI* event');
    expect(r).toContain('No long forms');      // straight to the first win; the link already says how they heard
    expect(h.state.redis.has(`heard_ask:${NEWBIE}`)).toBe(false);
    expect(writes('businesses').some((w) => (w.args as { heard_from?: string }).heard_from === 'lcci')).toBe(true);
  });
  it('EVENT shows who came through lcci, who has started using it, and the video line; fake test numbers are left out', async () => {
    const { eventReply } = await import('../flows/sources.js');
    h.state.tables.businesses = [
      { id: 'e1', name: 'Ada Fabrics', owner_phone: '2348031111111', created_at: new Date(Date.now() - 3_600_000).toISOString(), signup_source: 'lcci', about_business: 'Ankara and lace', subscription_tier: 'trial' },
      { id: 'e2', name: 'Bola Braids', owner_phone: '2348032222222', created_at: new Date(Date.now() - 7_200_000).toISOString(), signup_source: 'lcci', about_business: 'braiding', subscription_tier: 'starter_5k' },
      { id: 'e3', name: 'Fake Test', owner_phone: '2349000000555', created_at: new Date().toISOString(), signup_source: 'lcci', about_business: null, subscription_tier: 'trial' },
      { id: 'e4', name: 'Radio Person', owner_phone: '2348033333333', created_at: new Date().toISOString(), signup_source: 'radio', about_business: null, subscription_tier: 'trial' },
    ];
    h.state.tables.transactions = [{ business_id: 'e1', status: 'confirmed' }];
    const t = JSON.stringify((await eventReply('2348000000000')).toPayload());
    expect(t).toContain('*2* signed up');
    expect(t).toContain('*1* started using it');
    expect(t).toContain('*1* paying');
    expect(t).toContain('Ada Fabrics'); expect(t).toContain('Bola Braids');
    expect(t).not.toContain('Fake Test'); expect(t).not.toContain('Radio Person');
    expect(t).toContain('Videos right now');
  });
  it('EVENT with no signups says how people get in', async () => {
    const { eventReply } = await import('../flows/sources.js');
    h.state.tables.businesses = [];
    expect(JSON.stringify((await eventReply('2348000000000', 'lcci')).toPayload())).toContain('typing *LCCI*');
  });
});

describe('9 PM check-in names entries that were never confirmed', () => {
  const run = async () => { const { __test } = await import('../jobs/cronJobs.js'); await __test.dailyCheckin(); };
  const pending = (id: string, batch: string, minsAgo: number) => ({ id, business_id: BID, batch_id: batch, status: 'pending_confirm', created_at: new Date(Date.now() - minsAgo * 60_000).toISOString() });
  it('shows the warning and a Confirm tap for the latest batch; never says "nothing recorded" when entries are waiting', async () => {
    as('owner', { subscription_tier: 'starter_5k' });
    h.state.tables.businesses = [business({ subscription_tier: 'starter_5k' })];
    h.state.tables.whatsapp_sessions = [sessionRow(OWNER)];
    h.state.rpcs.ledger_summary = [{ revenue_ngn: '0', cash_in_ngn: '0', expenses_ngn: '0', restock_ngn: '0', debt_collected_ngn: '0', net_profit_ngn: '0', tx_count: '0' }];
    h.state.tables.transactions = [pending('t1', 'batchA', 180), pending('t2', 'batchB', 120)];
    await run();
    const sent = sentTo(OWNER);
    expect(sent).toContain('waiting for your ✅ *Confirm*');
    expect(sent).toContain('Nothing is *confirmed* yet today');
    expect(sent).not.toContain('nothing recorded today');
    expect(sent).toContain('TXC:batchB');
    expect(sent).toContain('Tap Confirm for the latest one now');
  });
  it('an entry made in the last few minutes is not nagged about', async () => {
    as('owner', { subscription_tier: 'starter_5k' });
    h.state.tables.businesses = [business({ subscription_tier: 'starter_5k' })];
    h.state.tables.whatsapp_sessions = [sessionRow(OWNER)];
    h.state.rpcs.ledger_summary = [{ revenue_ngn: '0', cash_in_ngn: '0', expenses_ngn: '0', restock_ngn: '0', debt_collected_ngn: '0', net_profit_ngn: '0', tx_count: '0' }];
    h.state.tables.transactions = [pending('t3', 'batchC', 2)];
    await run();
    expect(sentTo(OWNER)).not.toContain('waiting for your');
    expect(sentTo(OWNER)).toContain('nothing recorded today');
  });
  it('a customer added today (not a sale) is thanked, instead of "nothing recorded today"', async () => {
    as('owner', { subscription_tier: 'starter_5k' });
    h.state.tables.businesses = [business({ subscription_tier: 'starter_5k' })];
    h.state.tables.whatsapp_sessions = [sessionRow(OWNER)];
    h.state.rpcs.ledger_summary = [{ revenue_ngn: '0', cash_in_ngn: '0', expenses_ngn: '0', restock_ngn: '0', debt_collected_ngn: '0', net_profit_ngn: '0', tx_count: '0' }];
    h.state.tables.transactions = [];
    h.state.tables.customers = [{ id: 'c9', business_id: BID, name: 'Mama Tunde', created_at: new Date().toISOString() }];
    await run();
    const sent = sentTo(OWNER);
    expect(sent).toContain('You added 1 customer today');
    expect(sent).not.toContain('nothing recorded today');
  });
});

import { nameAskDue, nameFirstReply, needsBusinessName } from '../lib/nameGate.js';

describe('the business NAME is asked AFTER the first win, never before it', () => {
  it('a new person gets the first win first, and the "ask the name softly" counter starts at once (the name comes on a later reply, never the first)', async () => {
    h.state.tables.businesses = [business({ name: 'My Business', owner_phone: NEWBIE })];
    const r = await say(NEWBIE, 'Hi');
    expect(r).toContain('What do you forget most');
    expect(r).not.toContain('What is your business name?');
    expect(h.state.redis.has(`unnamed:${NEWBIE}`)).toBe(true);
    expect(lastState()).toBe('IDLE');
  });
  it('questions are answered with the shop still unnamed; when they finish, the first win arrives and the name counter starts', async () => {
    midway('ONBOARDING_REFERRAL', { hook: 'debt' }, { name: 'My Business' });
    const r = await press(OWNER, 'ONB_SKIP');
    expect(r).toContain("You're all set");
    expect(r).toContain('Femi owes me 14k');                              // the debt first win
    expect(r).not.toContain('What is your business name?');
    expect(h.state.redis.get(`unnamed:${OWNER}`)).toBe('0');            // from here on, the name is asked softly after the win
  });
  it('someone who goes straight to real work (a sale typed at a question) is not stopped, and the name ask is armed for later', async () => {
    midway('ONBOARDING_ABOUT', {}, { name: 'My Business' });
    brain({ intent: 'LOG_TRANSACTION', transactions: [{ type: 'sale', item_name: 'Lace', quantity: 2, unit_price_ngn: 20000, amount_paid_ngn: 40000, payment_method: 'cash' }] });
    await say(OWNER, 'sold 2 lace 40k cash');
    expect(h.state.redis.get(`unnamed:${OWNER}`)).toBe('0');
  });
  it('a shop that already has a name is never asked again', async () => {
    midway('ONBOARDING_REFERRAL', { hook: 'generic' }, { name: 'Ada Fabrics' });
    await press(OWNER, 'ONB_SKIP');
    expect(h.state.redis.has(`unnamed:${OWNER}`)).toBe(false);
  });
  it('the soft ask is due on the 3rd and 6th reply only: reply 1 is the win itself, reply 2 the entry', () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(nameAskDue)).toEqual([false, false, true, false, false, true, false]);
  });
  it('a receipt or invoice is never made under "My Business": the name is asked first and nothing is used up', () => {
    expect(needsBusinessName({ name: 'My Business' })).toBe(true);
    expect(needsBusinessName({ name: 'Ada Fabrics' })).toBe(false);
    const owner = JSON.stringify(nameFirstReply({ phone: OWNER, isStaff: false }, 'receipt').toPayload());
    expect(owner).toContain('What name should be on your receipt?'); expect(owner).toContain('my business is Ada Fabrics'); expect(owner).toContain('Nothing has been used up');
    expect(JSON.stringify(nameFirstReply({ phone: STAFF, isStaff: true }, 'invoice').toPayload())).toContain('The owner needs to set the business name first');
  });
  it('through the real router: asking for a receipt on an unnamed shop asks for the name and touches no allowance', async () => {
    as('owner', { name: 'My Business' });
    session('IDLE', {}, OWNER);
    h.state.tables.transactions = [{ id: 't1', business_id: BID, batch_id: 'b1', tx_type: 'sale', status: 'confirmed', description: '2 × Lace', quantity: 2, unit_price_ngn: 20000, total_amount_ngn: 40000, amount_paid_ngn: 40000, payment_method: 'cash', logged_by_user_id: 'u-owner', confirmed_at: new Date().toISOString(), created_at: new Date().toISOString(), customers: { name: 'Mama Tunde', phone_number: null }, source_channel: 'whatsapp_text' }];
    const r = await press(OWNER, 'RCPT:b1');
    expect(r).toContain('What name should be on your receipt?');
    expect(rpcCalled('consume_quota')).toBe(false);
    expect(h.state.pdfs.length).toBe(0);
  });
});

describe('brand colour reaches the receipt the owner asks for', () => {
  const sale = () => [{ id: 't1', business_id: BID, batch_id: 'b1', tx_type: 'sale', status: 'confirmed', description: '2 × Lace', quantity: 2, unit_price_ngn: 20000, total_amount_ngn: 40000, amount_paid_ngn: 40000, payment_method: 'cash', logged_by_user_id: 'u-owner', confirmed_at: new Date().toISOString(), created_at: new Date().toISOString(), transaction_date: new Date().toISOString(), customers: { name: 'Mama Tunde', phone_number: null }, source_channel: 'whatsapp_text' }];
  const receiptFor = async (biz: Record<string, unknown>) => {
    as('owner', { name: 'Bareeju Farms', ...biz });
    session('IDLE', {}, OWNER);
    h.state.tables.transactions = sale();
    await press(OWNER, 'RCPT:b1');
    return h.state.pdfs[0] as { brand?: string | null } | undefined;
  };
  it('Starter with a saved navy: the receipt is drawn in navy', async () => { expect((await receiptFor({ subscription_tier: 'starter_5k', brand_color: 'navy' }))?.brand).toBe('#1E3A8A'); });
  it('Growth with royal blue: royal blue', async () => { expect((await receiptFor({ subscription_tier: 'growth_15k', brand_color: 'royal_blue' }))?.brand).toBe('#1D4ED8'); });
  it('trial with a saved colour (for example a shop that downgraded): default green, nothing passed', async () => { expect((await receiptFor({ subscription_tier: 'trial', brand_color: 'navy' }))?.brand ?? null).toBeNull(); });
  it('Starter that never chose a colour: default green', async () => { expect((await receiptFor({ subscription_tier: 'starter_5k', brand_color: null }))?.brand ?? null).toBeNull(); });
});

describe('a photo sent on its own, then "make flyer" typed (real router)', () => {
  const asStarterOwner = () => { as('owner', { name: 'Bareeju Farms', subscription_tier: 'starter_5k' }); session('IDLE', {}, OWNER); };
  it('with no photo kept, "Make flyer with this." gets the how-to exactly as before', async () => {
    asStarterOwner();
    const r = await say(OWNER, 'Make flyer with this.');
    expect(r).toContain('Make a free'); expect(r).toContain('Send ONE product photo');
  });
  it('with a photo kept, it uses it (no how-to), instead of asking for a photo again', async () => {
    asStarterOwner();
    h.state.redis.set(`lastphoto:${OWNER}`, JSON.stringify({ mediaId: 'MID9', mime: 'image/jpeg', at: Date.now() }));
    const r = await say(OWNER, 'Make flyer. Premium Non smelly palm oil 4k per lit');
    expect(r).not.toContain('Send ONE product photo');
  });
  it('the "Make a flyer" button under a lone photo: with no photo kept it says to send it again with the word flyer', async () => {
    asStarterOwner();
    expect(await press(OWNER, 'PHOTO:flyer')).toContain('Send the product photo again, with the word *flyer*');
  });
  it('staff are treated like any other flyer command (the same rule as typing it)', async () => {
    as('staff', { subscription_tier: 'growth_15k' });
    const r = await press(STAFF, 'PHOTO:flyer');
    expect(typeof r).toBe('string');
  });
});

describe('the photo and the words arrive within seconds of each other', () => {
  const asStarterOwner = () => { as('owner', { name: 'Bareeju Farms', subscription_tier: 'starter_5k' }); session('IDLE', {}, OWNER); };
  const imageMsg = (caption?: string) => ({ from: OWNER, id: `m${++seq}`, type: 'image', timestamp: String(Math.floor(Date.now() / 1000)), image: { id: 'MIDARRIVE', mime_type: 'image/jpeg', ...(caption ? { caption } : {}) } }) as never;

  it('a photo with no words is remembered the moment it ARRIVES (before the wait for more photos), so words typed right after can use it', async () => {
    asStarterOwner();
    await handle(imageMsg(), null);
    expect(JSON.parse(h.state.redis.get(`lastphoto:${OWNER}`) as string)).toMatchObject({ mediaId: 'MIDARRIVE', mime: 'image/jpeg' });
  });
  it('a photo that already has words on it is not remembered (those words are its instructions)', async () => {
    asStarterOwner();
    await handle(imageMsg('flyer Honey 4500'), null);
    expect(h.state.redis.has(`lastphoto:${OWNER}`)).toBe(false);
  });
  it('"AI flyer <name> <price>" typed right after the photo goes to the AI-flyer flow with that photo, NOT to the video flow', async () => {
    asStarterOwner();
    h.state.redis.set(`lastphoto:${OWNER}`, JSON.stringify({ mediaId: 'MID9', mime: 'image/jpeg', at: Date.now() }));
    const r = await say(OWNER, 'Ai Flyer Premium Non smelly Palm Oil 4k per lit');
    expect(r).not.toContain('Send 2–5 photos');                       // the video question the owner got before
    expect(h.state.redis.get('photo_used:MID9')).toBe('1');            // the photo's own "what should I do with it?" will be skipped
  });
  it('a plain "flyer Honey 4500" typed with no photo kept still gets the how-to (and never the video question)', async () => {
    asStarterOwner();
    const r = await say(OWNER, 'flyer Honey 4500');
    expect(r).toContain('Send ONE product photo'); expect(r).not.toContain('Send 2–5 photos');
  });
  it('at the "name and price?" step, "AI flyer …" means the AI poster (1 video credit), not the free template', async () => {
    asStarterOwner();
    session('AWAITING_FLYER_INFO', { path: 'b1/flyers/pending-1.jpg', palette: 0, tag: null, _at: Date.now() }, OWNER);
    const r = await say(OWNER, 'Ai Flyer Premium Non smelly Palm Oil 4k per lit');
    expect(r).toContain('uses *1 video credit*');                      // no credit on this test shop: the AI-poster flow answered, not the template
    expect(r).not.toContain('is ready. Post it');
  });
  it('at the same step, a plain name and price still makes the free template flyer path', async () => {
    asStarterOwner();
    session('AWAITING_FLYER_INFO', { path: 'b1/flyers/pending-1.jpg', palette: 0, tag: null, _at: Date.now() }, OWNER);
    const r = await say(OWNER, 'Premium Non smelly Palm Oil 4k per lit');
    expect(r).not.toContain('uses *1 video credit*');
  });
});

describe('words with "flyer" in them at the name-and-price step answer that step', () => {
  it('"flyer Honey 4500" typed while the bot waits for the name and price makes the flyer; it does not restart the how-to', async () => {
    as('owner', { name: 'Bareeju Farms', subscription_tier: 'starter_5k' }); session('AWAITING_FLYER_INFO', { path: 'b1/flyers/pending-1.jpg', palette: 0, tag: null, _at: Date.now() }, OWNER);
    const r = await say(OWNER, 'flyer Honey 4500');
    expect(r).not.toContain('Send ONE product photo');
  });
});

import { sendReplyOutcome } from '../workers/messageWorker.js';
import { reply as makeReply } from '../services/whatsapp.js';
describe('a message with follow-ups (the flyer, then what to do next)', () => {
  const sentBodies = () => h.state.fetches.filter((f) => f.to === OWNER).map((f) => JSON.parse(f.body) as { type: string; image?: { caption?: string }; text?: { body: string } });
  it('sends the first message, then each follow-up, in order', async () => {
    const r = makeReply(OWNER).image('https://x/a.png').text('the words to post').followUp(makeReply(OWNER).text('how to post it')).followUp(makeReply(OWNER).text('third'));
    const out = await sendReplyOutcome(r, OWNER);
    expect(out.sent).toBe(true);
    const b = sentBodies();
    expect(b).toHaveLength(3); expect(b[0]!.type).toBe('image'); expect(b[0]!.image?.caption).toBe('the words to post'); expect(b[1]!.text?.body).toBe('how to post it'); expect(b[2]!.text?.body).toBe('third');
  });
  it('a message with no follow-ups is sent exactly as before (one message)', async () => {
    await sendReplyOutcome(makeReply(OWNER).text('hello'), OWNER);
    expect(sentBodies()).toHaveLength(1);
  });
  it('with a dedupe key each message is sent once even if the job runs again (the follow-up has its own key)', async () => {
    const make = () => makeReply(OWNER).text('first').followUp(makeReply(OWNER).text('second'));
    await sendReplyOutcome(make(), OWNER, 'reply:mX'); await sendReplyOutcome(make(), OWNER, 'reply:mX');
    expect(sentBodies()).toHaveLength(2);
  });
});

describe('room and table bills: asked once, only of shops that look like they need them', () => {
  const followUps = async (biz: Record<string, unknown>, payload: Record<string, unknown> = {}) => {
    midway('ONBOARDING_REFERRAL', payload, biz);
    const r = await handle(tap(OWNER, 'ONB_SRC:facebook'), null) as { followUps: { toPayload(): Record<string, unknown> }[] } | null;
    return (r?.followUps ?? []).map((f) => out(f));
  };
  it('a guest house, hotel, lodge, restaurant or bar (in its name or in what it does) is asked after the welcome, with two buttons, and nothing is switched on by the question', async () => {
    for (const [biz, payload] of [[{ name: 'Sunrise Guest House' }, {}], [{ name: 'Ada Ventures' }, { about: 'a small hotel in Ikeja' }], [{ name: 'Mama Put Kitchen' }, {}], [{ name: 'The Bar' }, {}]] as const) {
      const f = await followUps({ ...biz }, { ...payload });
      expect(f, JSON.stringify(biz)).toHaveLength(1); expect(f[0]).toContain('running bill for each room or table'); expect(buttonIds(f[0]!)).toEqual(['ROOMS:on', 'ROOMS:off']);
    }
    expect(bizUpdates().some((u) => 'tabs_enabled' in u)).toBe(false);
  });
  it('a fabric shop, a barber or a shop that already has it on is not asked', async () => {
    expect(await followUps({ name: 'Ada Fabrics' }, { about: 'Ankara and lace' })).toEqual([]);
    expect(await followUps({ name: 'Barber Kings' })).toEqual([]);
    expect(await followUps({ name: 'Sunrise Guest House', tabs_enabled: true })).toEqual([]);
  });
  it('tapping Yes switches room bills on and says how to start; tapping No leaves them off', async () => {
    as('owner', { name: 'Sunrise Guest House' }); session('IDLE', {}, OWNER);
    const yes = await press(OWNER, 'ROOMS:on');
    expect(bizUpdates().some((u) => u.tabs_enabled === true)).toBe(true); expect(yes).toContain('Room and table bills are on'); expect(yes).toContain('OPEN ROOM 4');
    const before = bizUpdates().length;
    const no = await press(OWNER, 'ROOMS:off');
    expect(bizUpdates().slice(before).some((u) => u.tabs_enabled === false)).toBe(true); expect(no).toContain('ROOMS ON');
  });
  it('typing ROOMS ON / ROOMS OFF / ROOM BILLS ON does the same, for the owner, even when they are already on', async () => {
    as('owner', { name: 'Sunrise Guest House', tabs_enabled: true }); session('IDLE', {}, OWNER);
    expect(await say(OWNER, 'ROOMS OFF')).toContain('are off');
    expect(bizUpdates().some((u) => u.tabs_enabled === false)).toBe(true);
    as('owner', { name: 'Sunrise Guest House' }); session('IDLE', {}, OWNER);
    expect(await say(OWNER, 'room bills on')).toContain('are on'); expect(bizUpdates().some((u) => u.tabs_enabled === true)).toBe(true);
  });
});

// ═════════════════ sign-up in ONE TAP; "what do you sell or do?" is asked in words a few replies after the first win ═════════════════
describe('sign-up is one tap, then the first win', () => {
  it('tapping Products saves the kind and, when we do not know how they heard, asks that with taps (no number) before the first win', async () => {
    midway('ONBOARDING_KIND', { skipHeard: false }); h.state.redis.clear();
    const r = await press(OWNER, 'ONB_KIND:products');
    expect(bizUpdates().some((u) => u.business_kind === 'products')).toBe(true);
    expect(r).toContain('How did you hear about Unbarmore?'); expect(r).not.toMatch(/\*\d\. /); expect(buttonIds(r)).toEqual(['ONB_SRC:facebook', 'ONB_SRC:radio', 'ONB_SKIP']); expect(lastState()).toBe('ONBOARDING_REFERRAL');
  });
  it('when the link already said how they heard, the tap goes straight to the first win for that link, and arms the later "what do you sell" ask', async () => {
    midway('ONBOARDING_KIND', { skipHeard: true, hook: 'flyer' }); h.state.redis.clear();
    const r = await press(OWNER, 'ONB_KIND:services');
    expect(bizUpdates().some((u) => u.business_kind === 'services')).toBe(true);
    expect(r).toContain("You're all set"); expect(r).toContain('flyer Ankara gown 15k'); expect(r).not.toContain('How did you hear'); expect(lastState()).toBe('IDLE');
    expect(h.state.redis.has(`about_ask:${OWNER}`)).toBe(true); expect(h.state.redis.has(`unnamed:${OWNER}`)).toBe(true);      // the name ask and the "what do you sell" ask both start now
  });
  it('typing what they sell instead of tapping ("Ankara and lace") is accepted and saved: no second prompt, and the later ask is not armed because we already know', async () => {
    midway('ONBOARDING_KIND', { skipHeard: true, hook: 'flyer' }); h.state.redis.clear();
    const r = await say(OWNER, 'Ankara and lace');
    expect(bizUpdates().some((u) => u.about_business === 'Ankara and lace')).toBe(true); expect(r).toContain("You're all set"); expect(r).toContain('*Ankara and lace* business');
    expect(h.state.redis.has(`about_ask:${OWNER}`)).toBe(false); expect(lastState()).toBe('IDLE');
  });
  it('junk typed at the tap ("hmm", "ok", "lace?") is NOT saved as a business description: they are asked to tap once more', async () => {
    for (const junk of ['hmm', 'ok', 'lol', 'yes']) { midway('ONBOARDING_KIND', {}); h.state.log.length = 0; expect(buttonIds(await say(OWNER, junk)), junk).toEqual(['ONB_KIND:products', 'ONB_KIND:services', 'ONB_KIND:both']); expect(bizUpdates().some((u) => 'about_business' in u), junk).toBe(false); }
  });
  it('Skip at the tap still gets them to the first win (nothing saved)', async () => {
    midway('ONBOARDING_KIND', { skipHeard: true }); h.state.redis.clear(); const r = await say(OWNER, 'skip');
    expect(r).toContain("You're all set"); expect(bizUpdates().some((u) => 'business_kind' in u)).toBe(false); expect(h.state.redis.has(`about_ask:${OWNER}`)).toBe(true);
  });
  it('the founder-link welcome (no questions at all) also arms the later ask', async () => {
    h.state.tables.businesses = [business({ name: 'My Business', owner_phone: NEWBIE })]; await say(NEWBIE, 'Help me see what I really made #outreach k7m2p9xa');
    expect(h.state.redis.has(`about_ask:${NEWBIE}`)).toBe(true);
  });
  it('a voice note as the very first message is recorded straight away (no "tap first, then send it again"), and the welcome rides on that reply', async () => {
    const { handle: h2 } = await import('../workers/messageWorker.js');
    h.state.tables.businesses = [business({ name: 'My Business', owner_phone: NEWBIE })];
    let first = true;   // no shop on the first lookup (a brand-new number), the new shop on the second (createBusiness made it)
    const realUsers = h.state.tables.business_users;
    Object.defineProperty(h.state.tables, 'business_users', { configurable: true, get: () => (first ? [] : [{ id: 'u-new', business_id: h.state.tables.businesses[0]!.id, phone_number: NEWBIE, full_name: 'Newbie', role: 'owner', is_active: true, businesses: h.state.tables.businesses[0] }]), set: () => undefined });
    h.state.heard = 'sold 2 lace to Mama Tunde for 40000'; brain({ intent: 'unknown' });
    const v = { from: NEWBIE, id: `m${++seq}`, type: 'audio', timestamp: String(Math.floor(Date.now() / 1000)), audio: { id: 'a1' } } as never;
    const p = h2(v, null); first = false;
    const r = out(await p);
    Object.defineProperty(h.state.tables, 'business_users', { configurable: true, writable: true, value: realUsers });
    expect(r).not.toContain('Tap one below first'); expect(buttonIds(r).some((b) => b.startsWith('ONB_KIND'))).toBe(false);
    expect(h.state.routeCalls.length).toBe(1);                           // the voice note went to the brain, like any shop's
    expect(h.state.redis.has(`welcome_tail:${NEWBIE}`)).toBe(true);   // the reply loop adds "Welcome to Unbarmore… 14 days free" to this same reply
  });
});

describe('"what do you sell or do?" is asked a few replies after the first win', () => {
  const job = (body: string) => ({ data: { msg: text(OWNER, body), profileName: null }, id: `j${++seq}`, attemptsMade: 0, opts: { attempts: 1 }, getState: async () => 'active', moveToDelayed: async () => undefined, updateData: async () => undefined }) as never;
  const sentText = () => sentTo(OWNER);
  const armed = (nameToo = false) => { as('owner', { name: 'Ada Fabrics' }); session('IDLE', {}, OWNER); h.state.redis.clear(); h.state.redis.set(`about_ask:${OWNER}`, '0'); if (nameToo) h.state.redis.set(`unnamed:${OWNER}`, '0'); h.state.fetches.length = 0; };
  it('not before the 5th reply; on the 5th the question is added to that same reply, once, and the session waits for the answer', async () => {
    armed(); h.state.tables.customers = CUSTOMERS;
    for (let i = 1; i <= 4; i++) { await processInbound(job('MY CLIENTS')); expect(sentText(), `reply ${i}`).not.toContain('What do you sell or do?'); }
    expect(lastState()).not.toBe('ONBOARDING_ABOUT');
    h.state.fetches.length = 0; await processInbound(job('MY CLIENTS'));
    expect(sentText()).toContain('What do you sell or do?'); expect(sessionWrites().at(-1)).toMatchObject({ current_state: 'ONBOARDING_ABOUT', pending_payload: { late: true } });
    expect(h.state.redis.has(`about_ask:${OWNER}`)).toBe(false);                                                                       // asked once
  });
  it('never on the reply that already carries the business-name question: when both are due on the same reply (the 6th), the name wins and the "what do you sell" ask waits for the next reply', async () => {
    armed(true); as('owner', { name: 'My Business' }); h.state.tables.customers = CUSTOMERS;
    h.state.redis.set(`unnamed_ids:${OWNER}`, new Set(['a', 'b', 'c', 'd', 'e'])); h.state.redis.set(`about_ids:${OWNER}`, new Set(['a', 'b', 'c', 'd', 'e']));      // both counters are at 5: the next reply is the 6th for each
    h.state.fetches.length = 0; await processInbound(job('MY CLIENTS'));
    expect(sentText()).toContain('what is your business name'); expect(sentText()).not.toContain('What do you sell or do?'); expect(h.state.redis.has(`about_ask:${OWNER}`)).toBe(true);
    h.state.fetches.length = 0; await processInbound(job('MY CLIENTS'));
    expect(sentText()).toContain('What do you sell or do?'); expect(sentText()).not.toContain('what is your business name'); expect(h.state.redis.has(`about_ask:${OWNER}`)).toBe(false);
  });
  it('not while another question is waiting for an answer: the ask is kept for a later reply', async () => {
    armed(); session('AWAITING_TX_EDIT', { batch_id: 'b1' }, OWNER);
    for (let i = 1; i <= 7; i++) await processInbound(job('MY CLIENTS'));
    expect(sentTo(OWNER)).not.toContain('What do you sell or do?'); expect(h.state.redis.has(`about_ask:${OWNER}`)).toBe(true);
  });
  it('their answer is saved and thanked, and they are back to normal; Skip is fine too', async () => {
    midway('ONBOARDING_ABOUT', { late: true }, { name: 'Ada Fabrics' });
    const r = await say(OWNER, 'I sell Ankara and lace');
    expect(bizUpdates().some((u) => u.about_business === 'Ankara and lace')).toBe(true); expect(r).toContain('I will remember that you sell *Ankara and lace*'); expect(r).not.toContain('Do you sell products'); expect(lastState()).toBe('IDLE');
    midway('ONBOARDING_ABOUT', { late: true }, { name: 'Ada Fabrics' }); h.state.log.length = 0;
    const s = await press(OWNER, 'ONB_ASKIP'); expect(s).toContain('No problem'); expect(bizUpdates().some((u) => 'about_business' in u)).toBe(false); expect(lastState()).toBe('IDLE');
  });
  it('typing a sale instead of answering just records the sale (they are never trapped by the question)', async () => {
    midway('ONBOARDING_ABOUT', { late: true }, { name: 'Ada Fabrics' }); brain({ intent: 'LOG_TRANSACTION', transactions: [{ tx_type: 'sale', description: 'Lace', item_name: 'Lace', category: 'Sales', quantity: 2, unit_price_ngn: 20000, total_amount_ngn: 40000, amount_paid_ngn: 40000, payment_method: 'cash', customer_name: null }] });
    const r = await say(OWNER, 'sold 2 lace 40k cash'); expect(r).not.toContain('Thanks! 🙌 I will remember'); expect(lastState()).not.toBe('ONBOARDING_ABOUT');
  });
});

describe('no questions before the first win (30 Dec 2026): what moved to later', () => {
  const job = (body: string) => ({ data: { msg: text(OWNER, body), profileName: null }, id: `j${++seq}`, attemptsMade: 0, opts: { attempts: 1 }, getState: async () => 'active', moveToDelayed: async () => undefined, updateData: async () => undefined }) as never;
  const sentText = () => sentTo(OWNER);
  const armedHeard = () => { as('owner', { name: 'Ada Fabrics' }); session('IDLE', {}, OWNER); h.state.redis.clear(); h.state.redis.set(`heard_ask:${OWNER}`, '0'); h.state.fetches.length = 0; };
  it('a typed sale as the very first message is work, not a greeting: it goes to the brain', async () => {
    const { firstMessageIsWork } = await import('../workers/messageWorker.js');
    expect(firstMessageIsWork('text', 'sold 2 bags rice 30k cash')).toBe(true);
    expect(firstMessageIsWork('audio', '')).toBe(true); expect(firstMessageIsWork('image', '')).toBe(true);
    expect(firstMessageIsWork('text', 'Hi')).toBe(false); expect(firstMessageIsWork('text', 'How does it work?')).toBe(false);
  });
  it('the welcome rides at the end of the first work reply, once', async () => {
    as('owner', { name: 'My Business' }); session('IDLE', {}, OWNER); h.state.redis.clear(); h.state.tables.customers = CUSTOMERS;
    h.state.redis.set(`welcome_tail:${OWNER}`, '1'); h.state.fetches.length = 0;
    await processInbound(job('MY CLIENTS'));
    expect(sentText()).toContain('Welcome to Unbarmore!'); expect(sentText()).toContain('14 days free');
    h.state.fetches.length = 0; await processInbound(job('MY CLIENTS'));
    expect(sentText()).not.toContain('Welcome to Unbarmore!');
  });
  it('"how did you hear" is asked once, from the 8th reply, with its own buttons; tapping one says thank you, saves it, and sends no second welcome', async () => {
    armedHeard(); h.state.tables.customers = CUSTOMERS;
    for (let i = 1; i <= 7; i++) { await processInbound(job('MY CLIENTS')); expect(sentText(), `reply ${i}`).not.toContain('how did you hear'); }
    h.state.fetches.length = 0; await processInbound(job('MY CLIENTS'));
    expect(sentText()).toContain('how did you hear about Unbarmore'); expect(sentText()).toContain('ONB_SRC:radio');
    expect(sessionWrites().at(-1)).toMatchObject({ current_state: 'ONBOARDING_REFERRAL', pending_payload: { late: true } });
    expect(h.state.redis.has(`heard_ask:${OWNER}`)).toBe(false);
    session('ONBOARDING_REFERRAL', { late: true, hook: 'generic', _at: Date.now() }, OWNER);
    const r = await press(OWNER, 'ONB_SRC:radio');
    expect(r).toContain('Thank you'); expect(r).not.toContain('Welcome'); expect(r).not.toContain('What do you forget most');
    expect(bizUpdates().some((u) => u.heard_from === 'radio')).toBe(true); expect(lastState()).toBe('IDLE');
  });
  it('a sale typed instead of answering is simply recorded: nobody is trapped by the late question', async () => {
    as('owner', { name: 'Ada Fabrics' }); session('ONBOARDING_REFERRAL', { late: true, hook: 'generic', _at: Date.now() }, OWNER);
    brain({ intent: 'unknown' });
    await say(OWNER, 'sold 2 lace 40k to Mama Tunde');
    expect(h.state.routeCalls.length).toBe(1);
  });
});

describe('first-win guide (2 Jan 2027): a new shop with no saved entry is walked to its first sale', () => {
  const job = (body: string) => ({ data: { msg: text(OWNER, body), profileName: null }, id: `j${++seq}`, attemptsMade: 0, opts: { attempts: 1 }, getState: async () => 'active', moveToDelayed: async () => undefined, updateData: async () => undefined }) as never;
  const fresh = () => { as('owner', { name: 'Poultry', created_at: NOW() }); session('IDLE', {}, OWNER); h.state.redis.clear(); h.state.tables.customers = CUSTOMERS; h.state.tables.transactions = []; h.state.fetches.length = 0; };
  it('a plain reply ends with ONE next step, with an example written for their business (made once per shop)', async () => {
    const { setExampleMaker } = await import('../flows/firstWin.js');
    const asked: string[] = []; setExampleMaker(async (hint) => { asked.push(hint); return 'Sold 2 crates of eggs 9k cash.'; });
    fresh();
    await processInbound(job('MY CLIENTS'));
    expect(sentTo(OWNER)).toContain('Your next step'); expect(sentTo(OWNER)).toContain('sold 2 crates of eggs 9k cash');
    expect(asked[0]).toContain('Poultry');
    h.state.fetches.length = 0; await processInbound(job('MY CLIENTS'));
    expect(sentTo(OWNER)).not.toContain('Your next step');                       // never two replies in a row
    h.state.fetches.length = 0; await processInbound(job('MY CLIENTS'));
    expect(sentTo(OWNER)).toContain('sold 2 crates of eggs 9k cash'); expect(asked).toHaveLength(1);   // the example is remembered, not re-made
  });
  it('an unusable AI answer falls back to a plain example, never nonsense', async () => {
    const { setExampleMaker } = await import('../flows/firstWin.js');
    setExampleMaker(async () => 'Here is an idea for you!'); fresh();
    await processInbound(job('MY CLIENTS'));
    expect(sentTo(OWNER)).toContain('sold 2 bags rice 30k cash');
  });
  it('once the shop has ONE confirmed entry, the guide is gone for good', async () => {
    const { setExampleMaker } = await import('../flows/firstWin.js');
    setExampleMaker(async () => 'sold 2 crates of eggs 9k cash'); fresh();
    h.state.tables.transactions = [{ id: 't1', business_id: BID, status: 'confirmed', tx_type: 'sale', total_amount_ngn: 5000, amount_paid_ngn: 5000, transaction_date: NOW(), created_at: NOW() }];
    await processInbound(job('MY CLIENTS'));
    expect(sentTo(OWNER)).not.toContain('Your next step');
  });
  it('a shop older than 48 hours is never guided', async () => {
    const { setExampleMaker } = await import('../flows/firstWin.js');
    setExampleMaker(async () => 'sold 2 crates of eggs 9k cash');
    as('owner', { name: 'Poultry', created_at: new Date(Date.now() - 50 * 3_600_000).toISOString() }); session('IDLE', {}, OWNER); h.state.redis.clear(); h.state.tables.customers = CUSTOMERS; h.state.tables.transactions = []; h.state.fetches.length = 0;
    await processInbound(job('MY CLIENTS'));
    expect(sentTo(OWNER)).not.toContain('Your next step');
  });
});

describe('"how do I use Unbarmore?" (Jan 2027)', () => {
  it('answers with the guide straight away, without asking the AI', async () => {
    as('owner', { name: 'Poultry' }); session('IDLE', {}, OWNER); h.state.routeCalls.length = 0;
    const r = await say(OWNER, 'How do I use Unbarmore?');
    expect(r).toContain('How to use Unbarmore'); expect(r).toContain('ASK FOR MONEY'); expect(r).toContain('send me one sale from today');
    expect(h.state.routeCalls).toHaveLength(0);
  });
});
