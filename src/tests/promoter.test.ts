/** PROMOTER PACK: each promoter gets their own tagged link and a ready message; PROMOTERS shows who brought which shops. Harness copied from onboardingRouter.test.ts. */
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


import { isPromoterTag, promoterLink, promoterMessage, promoterPaste, promoterTag, tagSurvivesMessage } from '../lib/promoter.js';
import { extractSource } from '../lib/source.js';
import { parseArrival } from '../lib/arrival.js';
import { adminAlertCommand } from '../flows/adminAlerts.js';

const ADMIN = '2348000000000';
const body = (r: { toPayload(): Record<string, unknown> } | null) => JSON.stringify(r?.toPayload() ?? {});

describe('promoter tags', () => {
  it.each([['Ada', 'p-ada'], ['Ada Obi', 'p-adaobi'], ['  Chioma_Eze! ', 'p-chiomaeze'], ['Ṣọlá', 'p-sola'], ['Mama Tunde Stores Nigeria Ltd', 'p-mamatundestoresnig']])('%s → %s', (name, tag) => { expect(promoterTag(name)).toBe(tag); });
  it.each(['', ' ', 'A', '!!', '😀'])('"%s" gives no tag', (name) => { expect(promoterTag(name)).toBeNull(); });
  it('a tag is never longer than the 20 characters a source tag may have, and always survives the message it goes in', () => {
    for (const n of ['Ada', 'Oluwaseunayomidemicheal Adebayo-Johnson', 'Ngozi', 'X1']) {
      const t = promoterTag(n)!;
      expect(t.length).toBeLessThanOrEqual(20);
      expect(tagSurvivesMessage(t)).toBe(true);
    }
  });
  it('a promoter tag cannot be confused with a channel tag', () => {
    expect(isPromoterTag('p-ada')).toBe(true);
    for (const c of ['radio', 'fb', 'status', 'friend', 'fb-flyer', 'page', null]) expect(isPromoterTag(c)).toBe(false);
  });
});

describe('what the promoter shares', () => {
  const link = promoterLink('2347044539190', 'p-ada');
  it('the link opens the bot\'s chat with the tagged message already typed', () => {
    expect(link.startsWith('https://wa.me/2347044539190?text=')).toBe(true);
    const typed = decodeURIComponent(link.split('text=')[1]!);
    expect(typed).toBe(promoterMessage('p-ada'));
    expect(extractSource(typed)).toBe('p-ada');
  });
  it('a new person arriving from it is recorded under that promoter and gets the normal welcome (no special hook)', () => {
    expect(parseArrival(promoterMessage('p-ada'))).toEqual({ source: 'p-ada', hook: 'generic' });
  });
  it('the paste text says what it is, makes only true claims, and ends with the link', () => {
    const t = promoterPaste(link);
    expect(t).toContain('Busy is not profitable');
    expect(t).toContain('business assistant on WhatsApp');
    expect(t).toContain('14 days free, no card');
    expect(t.trimEnd().endsWith(link)).toBe(true);
    expect(t).not.toMatch(/guarantee|double your|make money fast|₦\s?\d/i);
  });
});

describe('admin: PROMOTER <name>', () => {
  it('gives the link, the paste text and the tag, and the same name always gives the same link', async () => {
    const a = body(await adminAlertCommand(ADMIN, 'PROMOTER Ada Obi'));
    expect(a).toContain('p-adaobi');
    expect(a).toContain('wa.me/2348000000000?text=');
    expect(a).toContain('Busy is not profitable');
    expect(body(await adminAlertCommand(ADMIN, 'promoter  Ada Obi'))).toContain('p-adaobi');
  });
  it('a name with no letters is refused politely', async () => {
    expect(body(await adminAlertCommand(ADMIN, 'PROMOTER !!'))).toContain('at least 2 letters');
  });
  it('only the admin function answers it: it is not a route a customer can reach', async () => {
    h.state.tables.business_users = [];
    h.state.tables.businesses = [business({ name: 'My Business', owner_phone: NEWCOMER })];
    const r = await handle(text(NEWCOMER, 'PROMOTER Ada'), null);
    expect(body(r)).not.toContain('Promoter pack');
    expect(body(r)).toContain('Welcome to *Unbarmore*');
  });
});

const NEWCOMER = '2348077777777';
const shop = (id: string, tag: string | null, over: Record<string, unknown> = {}) => ({ id, name: id, owner_phone: `23480${id.replace(/\D/g, '').padEnd(8, '0')}`, created_at: new Date().toISOString(), signup_source: tag, subscription_tier: 'trial', ...over });

describe('admin: PROMOTERS', () => {
  it('ranks promoters, counts who started using it and who pays, and ignores channel tags and test numbers', async () => {
    h.state.tables.businesses = [
      shop('b1', 'p-ada'), shop('b2', 'p-ada'), shop('b3', 'p-ada', { subscription_tier: 'starter_5k' }), shop('b4', 'p-tunde'),
      shop('b5', 'radio'), shop('b6', null), shop('b7', 'p-ghost', { owner_phone: '2349000000777' }),
    ];
    h.state.tables.transactions = [{ business_id: 'b1', status: 'confirmed' }, { business_id: 'b3', status: 'confirmed' }];
    const r = body(await adminAlertCommand(ADMIN, 'PROMOTERS'));
    expect(r).toContain('*p-ada*: 3 signed up · 2 started using it · 1 paying');
    expect(r).toContain('*p-tunde*: 1 signed up · 0 started using it · 0 paying');
    expect(r.indexOf('p-ada')).toBeLessThan(r.indexOf('p-tunde'));
    expect(r).not.toMatch(/radio|p-ghost|direct/);
  });
  it('says so, and how to start, when nobody has come from a promoter yet', async () => {
    h.state.tables.businesses = [shop('b5', 'radio')];
    expect(body(await adminAlertCommand(ADMIN, 'PROMOTERS 7'))).toContain('Send *PROMOTER Ada*');
  });
});
