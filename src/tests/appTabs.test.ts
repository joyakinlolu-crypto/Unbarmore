/** Room bills from the web app: the same flows as WhatsApp, owner and staff permissions, nothing twice, and the board the page shows. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
vi.mock('@supabase/supabase-js', async () => { const { mem } = await import('./helpers/memDbSingleton.js'); return { createClient: () => mem }; });
vi.mock('ioredis', () => ({ Redis: class { on() { return this; } } }));
vi.mock('bullmq', () => ({ Queue: class { add = vi.fn(); upsertJobScheduler = vi.fn(); }, Worker: class { on() { return this; } }, DelayedError: class extends Error {} }));
const spy = vi.hoisted(() => ({ confirmed: [] as string[], notices: [] as { action: string }[] }));
vi.mock('../flows/ledger.js', () => ({
  confirmAndRespond: vi.fn(async (_a: unknown, id: string) => { spy.confirmed.push(id); return (await import('../services/whatsapp.js')).reply('2348000000001').text('✅ Saved'); }),
  quotaReply: vi.fn(() => (globalThis as any).__reply('2348000000001').text('QUOTA')),
}));
vi.mock('../flows/staffNotices.js', () => ({ notifyOwner: vi.fn(async (_a: unknown, action: string) => { spy.notices.push({ action }); return 'sent'; }) }));

import { mem } from './helpers/memDbSingleton.js';
import { reply } from '../services/whatsapp.js';
import { AppTabRequestSchema, internalTabs, tabsForApp, type AppTabRequest } from '../flows/appTabs.js';
(globalThis as any).__reply = reply;

const KEY = 'k'.repeat(24);
const actor = (o: { staff?: boolean; tabs?: boolean } = {}) => ({
  phone: o.staff ? '2348000000002' : '2348000000001', isStaff: !!o.staff, user: { id: o.staff ? 'u-staff' : 'u-owner', full_name: o.staff ? 'Ngozi' : 'Bareeju' },
  business: { id: 'b1', name: 'Sunrise Guest House', owner_phone: '2348000000001', subscription_tier: 'growth_15k', tx_logged_this_month: 0, tabs_enabled: o.tabs ?? true },
}) as never;
const B = { business_id: 'business-one', user_id: 'user-owner-1' };
let n = 0; const rid = () => `req-${++n}-abcdefgh`;
const req = (r: Record<string, unknown>) => AppTabRequestSchema.parse({ ...B, ...r }) as AppTabRequest;
const OPEN = { action: 'open', label: 'room 4', guest: 'Mr Okon', nights: 3, rate: 30000, deposit: 50000, method: 'transfer' };
const tabs = () => mem.tables.tabs ?? [];
const items = () => mem.tables.tab_items ?? [];

beforeEach(() => { mem.reset(); spy.confirmed.length = 0; spy.notices.length = 0; });

describe('the board', () => {
  it('lists every open room with charges, deposit and what is left to pay', async () => {
    const a = actor();
    await tabsForApp(a, req({ ...OPEN, request_id: rid() }));
    await tabsForApp(a, req({ action: 'charge', request_id: rid(), label: 'Room 4', item: 'Jollof rice', qty: 2, amount: 6000 }));
    const r = await tabsForApp(a, req({ action: 'board' }));
    expect(r.ok && r.board.tabs).toMatchObject([{ label: 'Room 4', guest: 'Mr Okon', charged: 96000, held: 50000, balance: 46000, refund: 0 }]);
    expect(r.ok && r.board.tabs[0]!.items.map((i) => i.section)).toEqual(['Rooms', 'Food']);
  });
  it('another shop\'s rooms never show', async () => {
    await tabsForApp(actor(), req({ ...OPEN, request_id: rid() }));
    const other = { ...(actor() as object), business: { ...((actor() as { business: object }).business), id: 'b2' } } as never;
    expect((await tabsForApp(other, req({ action: 'board' }))).ok && ((await tabsForApp(other, req({ action: 'board' }))) as { board: { tabs: unknown[] } }).board.tabs).toEqual([]);
  });
});

describe('doing things', () => {
  it('open, charge, deposit, name and phone use the same rules as WhatsApp', async () => {
    const a = actor();
    expect(await tabsForApp(a, req({ ...OPEN, request_id: rid() }))).toMatchObject({ ok: true, message: expect.stringContaining('Room 4 is open') });
    expect(tabs()).toHaveLength(1); expect(items()).toHaveLength(1);
    expect(await tabsForApp(a, req({ action: 'open', request_id: rid(), label: 'Room 4' }))).toMatchObject({ ok: true, message: expect.stringContaining('already has an open tab') });
    expect(tabs()).toHaveLength(1);
    await tabsForApp(a, req({ action: 'deposit', request_id: rid(), label: 'ROOM 4', amount: 10000, method: 'cash' }));
    expect(mem.tables.tab_payments).toHaveLength(2);
    expect(await tabsForApp(a, req({ action: 'name', label: 'room 4', guest: 'Chief Okon' }))).toMatchObject({ ok: true });
    expect(tabs()[0]!.guest_name).toBe('Chief Okon');
  });
  it('a charge tapped twice (same request) is added ONCE', async () => {
    const a = actor(); await tabsForApp(a, req({ ...OPEN, request_id: rid() }));
    const id = rid(), c = { action: 'charge', request_id: id, label: 'Room 4', item: 'Beer', qty: 1, amount: 1500 };
    await tabsForApp(a, req(c)); const again = await tabsForApp(a, req(c));
    expect(again).toMatchObject({ ok: true, already: true }); expect(items()).toHaveLength(2);
  });
  it('a charge to a room that is not open is refused with the same plain words, and nothing is written', async () => {
    const r = await tabsForApp(actor(), req({ action: 'charge', request_id: rid(), label: 'Room 9', item: 'Beer', qty: 1, amount: 1500 }));
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining('no open tab') }); expect(items()).toHaveLength(0);
  });
  it('a room written badly is asked again; amounts that are not whole naira are refused by the shape', async () => {
    expect(await tabsForApp(actor(), req({ action: 'open', request_id: rid(), label: 'banana' }))).toMatchObject({ ok: false, code: 'invalid' });
    expect(AppTabRequestSchema.safeParse({ ...B, action: 'charge', request_id: rid(), label: 'Room 4', item: 'Beer', amount: 15.5 }).success).toBe(false);
    expect(AppTabRequestSchema.safeParse({ ...B, action: 'charge', request_id: rid(), label: 'Room 4', item: 'Beer', amount: -5 }).success).toBe(false);
  });
});

describe('checking out', () => {
  it('with money still owed and no way of paying given, it asks and closes nothing', async () => {
    const a = actor(); await tabsForApp(a, req({ ...OPEN, request_id: rid() }));
    const r = await tabsForApp(a, req({ action: 'checkout', request_id: rid(), label: 'Room 4' }));
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining('paid?') }); expect(tabs()[0]!.status).toBe('open'); expect(spy.confirmed).toHaveLength(0);
  });
  it('with a way of paying: closes the room, makes the sales, and the room leaves the board', async () => {
    const a = actor(); await tabsForApp(a, req({ ...OPEN, request_id: rid() }));
    const r = await tabsForApp(a, req({ action: 'checkout', request_id: rid(), label: 'Room 4', pay: 'cash' }));
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining('checked out') }); expect(tabs()[0]!.status).toBe('closed'); expect(spy.confirmed).toHaveLength(1);
    expect(r.ok && r.board.tabs).toEqual([]);
  });
  it('the sales a checkout makes are labelled as made in the app; the same checkout on WhatsApp stays labelled WhatsApp', async () => {
    const a = actor(); await tabsForApp(a, req({ ...OPEN, request_id: rid() }));
    await tabsForApp(a, req({ action: 'checkout', request_id: rid(), label: 'Room 4', pay: 'cash' }));
    expect((mem.tables.transactions ?? []).length).toBeGreaterThan(0); expect((mem.tables.transactions ?? []).every((t) => t.source_channel === 'web_form')).toBe(true);
    mem.tables.transactions = [];
    const { openTab, checkoutTab } = await import('../flows/tabs.js');
    await openTab(a, { label: 'room 5', guest: 'Ada', nights: 1, rate: 10000, deposit: 10000, method: 'cash' });
    await checkoutTab(a, 'room 5', null);
    expect((mem.tables.transactions ?? []).length).toBeGreaterThan(0); expect((mem.tables.transactions ?? []).every((t) => t.source_channel === 'whatsapp_text')).toBe(true);
  });
  it('a second checkout of the same room records the sales once', async () => {
    const a = actor(); await tabsForApp(a, req({ ...OPEN, request_id: rid() }));
    await tabsForApp(a, req({ action: 'checkout', request_id: rid(), label: 'Room 4', pay: 'cash' }));
    expect(await tabsForApp(a, req({ action: 'checkout', request_id: rid(), label: 'Room 4', pay: 'cash' }))).toMatchObject({ ok: true, message: expect.stringContaining('no open tab') });
    expect(spy.confirmed).toHaveLength(1);
  });
});

describe('who may do what', () => {
  it('not switched on for the shop: every action refused, nothing written', async () => {
    const a = actor({ tabs: false });
    for (const r of [req({ action: 'board' }), req({ ...OPEN, request_id: rid() }), req({ action: 'cancel', label: 'Room 4' })]) expect(await tabsForApp(a, r)).toMatchObject({ ok: false, code: 'not_on' });
    expect(tabs()).toHaveLength(0);
  });
  it('staff run the front desk (open, charge, deposit, checkout, view) and the owner is told each time', async () => {
    const s = actor({ staff: true });
    expect(await tabsForApp(s, req({ ...OPEN, request_id: rid() }))).toMatchObject({ ok: true });
    await tabsForApp(s, req({ action: 'charge', request_id: rid(), label: 'Room 4', item: 'Beer', qty: 1, amount: 1500 }));
    expect(spy.notices.length).toBeGreaterThanOrEqual(2);
    expect(await tabsForApp(s, req({ action: 'checkout', request_id: rid(), label: 'Room 4', pay: 'cash' }))).toMatchObject({ ok: true });
  });
  it('staff can not cancel a room bill, and are never given the money-by-section totals', async () => {
    await tabsForApp(actor(), req({ ...OPEN, request_id: rid() }));
    const s = actor({ staff: true });
    expect(await tabsForApp(s, req({ action: 'cancel', label: 'Room 4' }))).toMatchObject({ ok: false, code: 'not_allowed' }); expect(tabs()[0]!.status).toBe('open');
    const b = await tabsForApp(s, req({ action: 'board' }));
    expect(b.ok && b.board.sections).toBeNull(); expect(b.ok && b.board.canCancel).toBe(false);
  });
  it('the owner can cancel, and sees the sections', async () => {
    const o = actor(); await tabsForApp(o, req({ ...OPEN, request_id: rid() }));
    const b = await tabsForApp(o, req({ action: 'board' })); expect(b.ok && b.board.sections).not.toBeNull(); expect(b.ok && b.board.canCancel).toBe(true);
    expect(await tabsForApp(o, req({ action: 'cancel', label: 'Room 4' }))).toMatchObject({ ok: true }); expect(tabs()[0]!.status).toBe('cancelled');
  });
});

describe('taking a mistyped charge off the bill', () => {
  const setup = async () => {
    await tabsForApp(actor(), req({ ...OPEN, request_id: rid() }));
    await tabsForApp(actor({ staff: true }), req({ action: 'charge', request_id: rid(), label: 'Room 4', item: 'Beer', qty: 1, amount: 15000 }));
    await tabsForApp(actor(), req({ action: 'charge', request_id: rid(), label: 'Room 4', item: 'Wine', qty: 1, amount: 9000 }));
    (mem.tables.tab_items ?? []).forEach((r, i) => { r.id = `00000000-0000-4000-8000-00000000000${i}`; });      // real ids look like this
  };
  const board = async (a: never) => { const r = await tabsForApp(a, req({ action: 'board' })); return r.ok ? r.board.tabs[0]!.items : []; };
  it('the owner sees a remove on every charge; a staff member only on their own recent ones', async () => {
    await setup();
    expect((await board(actor())).map((i) => [i.item, i.canRemove])).toEqual([['3 nights', true], ['Beer', true], ['Wine', true]]);
    expect((await board(actor({ staff: true }))).map((i) => [i.item, i.canRemove])).toEqual([['3 nights', false], ['Beer', true], ['Wine', false]]);
  });
  it('removes the charge that was named (or the newest when none is named) and returns the new bill', async () => {
    await setup(); const beer = String((await board(actor())).find((i) => i.item === 'Beer')!.id);
    const r = await tabsForApp(actor(), req({ action: 'remove', label: 'Room 4', item_id: beer }));
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining('removed Beer') }); expect(r.ok && r.board.tabs[0]!.items.map((i) => i.item)).toEqual(['3 nights', 'Wine']);
    const last = await tabsForApp(actor(), req({ action: 'remove', label: 'Room 4' })); expect(last).toMatchObject({ ok: true, message: expect.stringContaining('removed Wine') });
  });
  it('a staff member can not remove a charge that is not theirs (a plain refusal, nothing changes)', async () => {
    await setup(); const wine = String((await board(actor())).find((i) => i.item === 'Wine')!.id);
    const r = await tabsForApp(actor({ staff: true }), req({ action: 'remove', label: 'Room 4', item_id: wine }));
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining('Only the owner') }); expect((await board(actor())).map((i) => i.item)).toContain('Wine');
  });
  it('the same tap twice removes once, and the shape only takes a real charge id', async () => {
    await setup(); const beer = String((await board(actor())).find((i) => i.item === 'Beer')!.id);
    await tabsForApp(actor(), req({ action: 'remove', label: 'Room 4', item_id: beer })); await tabsForApp(actor(), req({ action: 'remove', label: 'Room 4', item_id: beer }));
    expect((await board(actor())).map((i) => i.item)).toEqual(['3 nights', 'Wine']);
    expect(AppTabRequestSchema.safeParse({ ...B, action: 'remove', label: 'Room 4', item_id: 'x; drop' }).success).toBe(false);
  });
});

describe('taking a mistyped deposit off the bill', () => {
  const setup = async () => {
    await tabsForApp(actor(), req({ ...OPEN, request_id: rid() }));      // a ₦50,000 deposit by the owner
    await tabsForApp(actor({ staff: true }), req({ action: 'deposit', request_id: rid(), label: 'Room 4', amount: 500000, method: 'cash' }));
    (mem.tables.tab_payments ?? []).forEach((r, i) => { r.id = `00000000-0000-4000-8000-0000000001${i}0`; });
  };
  const pays = async (a: never) => { const r = await tabsForApp(a, req({ action: 'board' })); return r.ok ? r.board.tabs[0]!.payments : []; };
  it('the board lists each deposit with a remove: the owner on all, staff only on their own recent ones', async () => {
    await setup();
    expect((await pays(actor())).map((p) => [p.amount, p.canRemove])).toEqual([[50000, true], [500000, true]]);
    expect((await pays(actor({ staff: true }))).map((p) => [p.amount, p.canRemove])).toEqual([[50000, false], [500000, true]]);
  });
  it('removes the deposit that was named, and the bill shows the deposit held without it', async () => {
    await setup(); const wrong = String((await pays(actor())).find((p) => p.amount === 500000)!.id);
    const r = await tabsForApp(actor(), req({ action: 'remove', what: 'deposit', label: 'Room 4', item_id: wrong }));
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining('deposit of ₦500,000') }); expect(r.ok && r.board.tabs[0]!.held).toBe(50000);
  });
  it('a staff member can not remove a deposit that is not theirs; "what" must be charge or deposit', async () => {
    await setup(); const owners = String((await pays(actor())).find((p) => p.amount === 50000)!.id);
    expect(await tabsForApp(actor({ staff: true }), req({ action: 'remove', what: 'deposit', label: 'Room 4', item_id: owners }))).toMatchObject({ ok: true, message: expect.stringContaining('Only the owner') });
    expect((await pays(actor())).length).toBe(2); expect(AppTabRequestSchema.safeParse({ ...B, action: 'remove', label: 'Room 4', what: 'cash' }).success).toBe(false);
  });
  it('migration 052 not run yet: the board still lists every deposit (as before)', async () => {
    await setup(); (mem as any).missingColumns.tab_payments = ['voided_at'];
    try { expect((await pays(actor())).length).toBe(2); } finally { (mem as any).missingColumns.tab_payments = []; }
  });
});

describe('the server\'s door', () => {
  const seed = (role = 'owner', tier = 'growth_15k', on = true) => { mem.tables.business_users = [{ id: 'user-owner-1', business_id: 'business-one', phone_number: '2348000000001', full_name: 'Joy', role, is_active: true, businesses: { id: 'business-one', name: 'Sunrise', owner_phone: '2348000000001', subscription_tier: tier, tx_logged_this_month: 0, tabs_enabled: on } }]; };
  it('no key: 401; a bad body: 400; another business, inactive, or staff on a plan without staff: 403', async () => {
    seed();
    expect((await internalTabs(undefined, KEY, { ...B, action: 'board' })).status).toBe(401);
    expect((await internalTabs(KEY, KEY, { ...B, action: 'dance' })).status).toBe(400);
    expect((await internalTabs(KEY, KEY, { ...B, business_id: 'business-two', action: 'board' })).status).toBe(403);
    mem.tables.business_users![0]!.is_active = false; expect((await internalTabs(KEY, KEY, { ...B, action: 'board' })).status).toBe(403);
    seed('staff', 'starter_5k'); expect((await internalTabs(KEY, KEY, { ...B, action: 'board' })).status).toBe(403);
  });
  it('the owner of a shop with rooms on: 200; rooms off: 403', async () => {
    seed(); expect((await internalTabs(KEY, KEY, { ...B, action: 'board' })).status).toBe(200);
    seed('owner', 'growth_15k', false); expect((await internalTabs(KEY, KEY, { ...B, action: 'board' })).status).toBe(403);
  });
});
