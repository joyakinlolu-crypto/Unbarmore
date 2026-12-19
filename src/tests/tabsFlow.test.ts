/** Room tabs end to end against an in-memory database: open, charge, deposit, checkout into the ledger, the section split, and who may do what. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
vi.mock('@supabase/supabase-js', async () => { const { mem } = await import('./helpers/memDbSingleton.js'); return { createClient: () => mem }; });
vi.mock('ioredis', () => ({ Redis: class { on() { return this; } } }));
vi.mock('bullmq', () => ({ Queue: class { add = vi.fn(); upsertJobScheduler = vi.fn(); }, Worker: class { on() { return this; } }, DelayedError: class extends Error {} }));
const spy = vi.hoisted(() => ({ confirmed: [] as string[], fail: false, notices: [] as { action: string; rows: unknown[] }[] }));
vi.mock('../flows/ledger.js', () => ({
  confirmAndRespond: vi.fn(async (_a: unknown, id: string) => { if (spy.fail) throw new Error('boom'); spy.confirmed.push(id); return (await import('../services/whatsapp.js')).reply('2348000000001').text('✅ Saved'); }),
  quotaReply: vi.fn(() => (globalThis as any).__reply('2348000000001').text('QUOTA')),
}));
vi.mock('../flows/staffNotices.js', () => ({ notifyOwner: vi.fn(async (_a: unknown, action: string, rows: unknown[]) => { spy.notices.push({ action, rows }); return 'sent'; }) }));

import { mem } from './helpers/memDbSingleton.js';
import { reply } from '../services/whatsapp.js';
import { addCharges, addDeposit, cancelTab, checkoutById, checkoutTab, openTab, runTabCommand, sectionsReply, setGuestName, showTab, tabFromBrain, tabsList, tabsMorningLines } from '../flows/tabs.js';
import { parseTabCommand } from '../lib/tabs.js';
(globalThis as any).__reply = reply;

const body = (r: { toPayload(): Record<string, any> }) => { const p = r.toPayload() as any; return String(p.text?.body ?? p.interactive?.body?.text ?? ''); };
const buttons = (r: { toPayload(): Record<string, any> }) => ((r.toPayload() as any).interactive?.action?.buttons ?? []).map((b: any) => b.reply.id as string);
const actor = (o: { staff?: boolean; tabs?: boolean; biz?: string } = {}) => ({
  phone: o.staff ? '2348000000002' : '2348000000001', isStaff: !!o.staff, user: { id: o.staff ? 'u-staff' : 'u-owner', full_name: o.staff ? 'Ngozi' : 'Bareeju' },
  business: { id: o.biz ?? 'b1', name: 'Sunrise Guest House', owner_phone: '2348000000001', subscription_tier: 'growth_15k', tx_logged_this_month: 0, tabs_enabled: o.tabs ?? true },
}) as never;
const tabs = () => mem.tables.tabs ?? [];
const items = () => mem.tables.tab_items ?? [];
const txs = () => mem.tables.transactions ?? [];

beforeEach(() => { mem.reset(); spy.confirmed.length = 0; spy.fail = false; spy.notices.length = 0; });

const OPEN = { label: 'room 4', guest: 'Mr Okon', nights: 3, rate: 30000, deposit: 50000, method: 'transfer' as const };

describe('switched off', () => {
  it('every tab action says it is not on, and writes nothing', async () => {
    const a = actor({ tabs: false });
    for (const r of [await openTab(a, OPEN), await addCharges(a, 'room 4', [{ item: 'jollof', qty: 1, amount: 3000 }]), await showTab(a, 'room 4'), await showTab(a, null), await checkoutTab(a, 'room 4', null), await cancelTab(a, 'room 4'), await addDeposit(a, 'room 4', 1000, 'cash'), await setGuestName(a, 'room 4', 'Ada'), await tabFromBrain(a, { action: 'show' })])
      expect(body(r)).toContain('not switched on');
    expect(tabs()).toHaveLength(0);
  });
});

describe('opening a room', () => {
  it('makes the tab, the nights charge (Rooms) and the held deposit, and says so', async () => {
    const r = await openTab(actor(), OPEN);
    expect(tabs()).toHaveLength(1); expect(tabs()[0]).toMatchObject({ label: 'Room 4', label_key: 'room4', guest_name: 'Mr Okon', status: 'open', business_id: 'b1' });
    expect(items()).toMatchObject([{ item: '3 nights', qty: 3, unit_ngn: 30000, amount_ngn: 90000, section: 'Rooms' }]);
    expect(mem.tables.tab_payments).toMatchObject([{ amount_ngn: 50000, method: 'transfer' }]);
    expect(body(r)).toContain('Room 4'); expect(body(r)).toContain('₦90,000'); expect(body(r)).toContain('Deposit held: ₦50,000');
    expect(txs()).toHaveLength(0);                                    // nothing in the money books until checkout
  });
  it('a deposit is NOT income: no sale exists, so no sales figure moves', async () => { await openTab(actor(), OPEN); expect(txs().filter((t) => t.tx_type === 'sale')).toHaveLength(0); });
  it('the same room cannot be opened twice, however it is typed; another business may use the same room name', async () => {
    await openTab(actor(), OPEN);
    expect(body(await openTab(actor(), { label: 'ROOM4' }))).toContain('already has an open tab');
    expect(tabs()).toHaveLength(1);
    await openTab(actor({ biz: 'b2' }), { label: 'Room 4', guest: 'Someone' });
    expect(tabs()).toHaveLength(2);
  });
  it('an unreadable room is asked for, not guessed', async () => { expect(body(await openTab(actor(), { label: 'somewhere' }))).toContain('Which room'); expect(tabs()).toHaveLength(0); });
  it('a stay with no rate opens the tab and asks for the room charge', async () => { const r = await openTab(actor(), { label: 'Room 7', guest: 'Chika' }); expect(items()).toHaveLength(0); expect(body(r)).toContain('Add the room charge'); });
  it('a staff member opens it and the owner is told; an owner doing it tells no one', async () => {
    await openTab(actor({ staff: true }), OPEN);
    expect(spy.notices.map((n) => n.action)).toEqual(['opened Room 4 for Mr Okon']);
    spy.notices.length = 0; await openTab(actor(), { label: 'Room 5', guest: 'Ada' }); expect(spy.notices).toHaveLength(0);
  });
});

describe('the guest\'s number (so they can be won back)', () => {
  const customers = () => mem.tables.customers ?? [];
  const seed = (phone: string | null = null) => { mem.tables.customers = [{ id: 'c-okon', business_id: 'b1', name: 'Mr Okon', name_key: 'mr okon', phone_number: phone }]; };
  it('opening a room with a number saves it on the guest, and says so', async () => {
    seed(); const r = await openTab(actor(), { ...OPEN, phone: '2348031234567' });
    expect(customers()[0]!.phone_number).toBe('2348031234567'); expect(body(r)).toContain('Number saved');
  });
  it('a number already saved is NEVER replaced (not by staff either), and the reply says it kept the old one', async () => {
    seed('2348099999999'); const r = await openTab(actor({ staff: true }), { ...OPEN, phone: '2348031234567' });
    expect(customers()[0]!.phone_number).toBe('2348099999999'); expect(body(r)).toContain('did not change it');
  });
  it('staff may fill an empty number; the reply never shows a number that was already stored', async () => {
    seed(); await openTab(actor({ staff: true }), { ...OPEN, phone: '2348031234567' }); expect(customers()[0]!.phone_number).toBe('2348031234567');
    await cancelTab(actor(), 'Room 4');
    const r = await openTab(actor({ staff: true }), { ...OPEN, phone: '2348031234567' });
    expect(body(r)).not.toContain('2348099'); 
  });
  it('no guest name: the number cannot be attached, and the reply explains; the room still opens', async () => {
    const r = await openTab(actor(), { label: 'Room 8', phone: '2348031234567' });
    expect(body(r)).toContain('need the guest'); expect(tabs()).toHaveLength(1); expect(customers()).toHaveLength(0);
  });
  it('ROOM 4 PHONE adds it later; to a room with no open tab it does nothing', async () => {
    seed(); await openTab(actor(), OPEN);
    expect(body(await runTabCommand(actor(), parseTabCommand('room 4 phone 08031234567')!))).toContain('Number saved'); expect(customers()[0]!.phone_number).toBe('2348031234567');
    expect(body(await runTabCommand(actor(), parseTabCommand('room 9 phone 08031234567')!))).toContain('no open tab');
  });
  it('the number is only ever attached to THIS business\'s guest', async () => {
    mem.tables.customers = [{ id: 'c-other', business_id: 'b2', name: 'Mr Okon', name_key: 'mr okon', phone_number: null }];
    await openTab(actor(), { ...OPEN, phone: '2348031234567' });
    expect(customers().find((c) => c.id === 'c-other')!.phone_number).toBeNull();
  });
  it('spoken: the number the model heard is used; an unusable one is ignored', async () => {
    seed(); await tabFromBrain(actor(), { action: 'open', room: 'Room 2', guest_name: 'Mr Okon', guest_phone: '0803 123 4567', nights: 1, rate_ngn: 20000 });
    expect(customers()[0]!.phone_number).toBe('2348031234567');
    seed(); await tabFromBrain(actor(), { action: 'open', room: 'Room 3', guest_name: 'Mr Okon', guest_phone: '12345', nights: 1, rate_ngn: 20000 });
    expect(customers()[0]!.phone_number).toBeNull();
  });
});

describe('adding to the bill', () => {
  beforeEach(async () => { await openTab(actor(), OPEN); spy.notices.length = 0; });
  it('puts each charge in its section, and shows the running total', async () => {
    const r = await addCharges(actor(), 'Room 4', [{ item: 'jollof rice', qty: 2, amount: 6000 }, { item: 'star beer', qty: 3, amount: 4500 }]);
    expect(items().map((i) => [i.item, i.section, i.amount_ngn])).toEqual([['3 nights', 'Rooms', 90000], ['jollof rice', 'Food', 6000], ['star beer', 'Bar', 4500]]);
    expect(body(r)).toContain('Charged so far: *₦100,500*');
  });
  it('a room with no open tab is told so, and nothing is written', async () => { const r = await addCharges(actor(), 'Room 9', [{ item: 'jollof', qty: 1, amount: 3000 }]); expect(body(r)).toContain('no open tab for *Room 9*'); expect(items()).toHaveLength(1); });
  it('another business\'s room is never touched', async () => { const r = await addCharges(actor({ biz: 'b2' }), 'Room 4', [{ item: 'jollof', qty: 1, amount: 3000 }]); expect(body(r)).toContain('no open tab'); expect(items()).toHaveLength(1); });
  it('staff add charges and the owner is told what was added', async () => { await addCharges(actor({ staff: true }), 'Room 4', [{ item: 'suya', qty: 1, amount: 4000 }]); expect(spy.notices[0]).toMatchObject({ action: 'added to Room 4' }); });
  it('more deposit is held, and shown', async () => { const r = await addDeposit(actor(), 'Room 4', 20000, 'cash'); expect(mem.tables.tab_payments).toHaveLength(2); expect(body(r)).toContain('₦70,000'); });
  it('a zero or empty charge is refused', async () => { expect(body(await addCharges(actor(), 'Room 4', [{ item: '', qty: 1, amount: 100 }, { item: 'x', qty: 0, amount: 100 }]))).toContain('could not read'); expect(items()).toHaveLength(1); });
  it('the bill and the list of open rooms', async () => {
    await openTab(actor(), { label: 'Room 2', guest: 'Ada' });
    expect(body(await showTab(actor(), 'room 4'))).toContain('Still to pay: *₦40,000*');
    const l = body(await tabsList(actor())); expect(l).toContain('2 open tabs'); expect(l).toContain('*Room 4* Mr Okon: charged ₦90,000, deposit ₦50,000'); expect(l).toContain('None of this is in your sales until checkout');
    expect(body(await tabsList(actor({ staff: true })))).not.toContain('None of this is in your sales');   // staff see the open rooms, not the owner's totals line
  });
});

describe('checkout', () => {
  beforeEach(async () => { await openTab(actor(), OPEN); await addCharges(actor(), 'Room 4', [{ item: 'jollof rice', qty: 2, amount: 6000 }, { item: 'star beer', qty: 3, amount: 4500 }]); spy.notices.length = 0; });

  it('money still owed: the bill is shown and the payment asked; NOTHING is saved or closed yet', async () => {
    const r = await checkoutTab(actor(), 'Room 4', null);
    expect(body(r)).toContain('Still to pay: *₦50,500*'); expect(buttons(r)).toEqual([`TABPM:${tabs()[0]!.id}:transfer`, `TABPM:${tabs()[0]!.id}:cash`, `TABPM:${tabs()[0]!.id}:pos`]);
    expect(tabs()[0]!.status).toBe('open'); expect(txs()).toHaveLength(0);
  });
  it('paid by cash: the tab closes and ONE batch of sales is saved, each with its section, tab and room', async () => {
    const id = tabs()[0]!.id;
    const r = await checkoutById(actor(), id, 'cash');
    expect(tabs()[0]).toMatchObject({ status: 'closed', closed_by_user_id: 'u-owner' });
    expect(txs().map((t) => [t.section, t.total_amount_ngn, t.amount_paid_ngn, t.tab_label, t.tab_id, t.status])).toEqual([['Rooms', 90000, 90000, 'Room 4', id, 'pending_confirm'], ['Food', 6000, 6000, 'Room 4', id, 'pending_confirm'], ['Bar', 4500, 4500, 'Room 4', id, 'pending_confirm']]);
    expect(new Set(txs().map((t) => t.batch_id)).size).toBe(1); expect(spy.confirmed).toEqual([txs()[0]!.batch_id]);
    expect(body(r)).toContain('Room 4 checked out'); expect(body(r)).toContain('₦100,500 is now in your sales, by section');
    expect(tabs()[0]!.checkout_batch_id).toBe(txs()[0]!.batch_id);
  });
  it('a second tap, or a second phone, cannot close it or record it again', async () => {
    const id = tabs()[0]!.id;
    await checkoutById(actor(), id, 'cash');
    expect(body(await checkoutById(actor({ staff: true }), id, 'cash'))).toContain('already handled'); expect(txs()).toHaveLength(3); expect(spy.confirmed).toHaveLength(1);
    expect(body(await checkoutTab(actor(), 'Room 4', 'cash'))).toContain('no open tab');
  });
  it('two phones check out at the very same moment: the room is closed once and recorded once', async () => {
    const [a, b] = await Promise.all([checkoutTab(actor(), 'Room 4', 'cash'), checkoutTab(actor({ staff: true }), 'Room 4', 'cash')]);
    expect(txs()).toHaveLength(3); expect(spy.confirmed).toHaveLength(1);
    expect([body(a), body(b)].filter((t) => t.includes('already checked out') || t.includes('no open tab'))).toHaveLength(1);
  });
  it('the guest leaves owing: it needs a name; with a name the balance is the guest\'s debt and the reply says so', async () => {
    const noName = actor(); await openTab(noName, { label: 'Room 8' }); await addCharges(noName, 'Room 8', [{ item: 'night', qty: 1, amount: 20000 }]);
    expect(body(await checkoutTab(noName, 'Room 8', 'owes'))).toContain('need the guest\'s name'); expect(tabs().find((t) => t.label === 'Room 8')!.status).toBe('open');
    const r = await checkoutTab(actor(), 'Room 4', 'owes');
    expect(txs().reduce((a, t) => a + (t.total_amount_ngn - t.amount_paid_ngn), 0)).toBe(50500); expect(txs().every((t) => t.customer_id)).toBe(true);
    expect(body(r)).toContain('Mr Okon* still owes ₦50,500');
  });
  it('a deposit bigger than the bill: nothing negative is recorded and the reply says what to hand back', async () => {
    await openTab(actor(), { label: 'Room 6', guest: 'Ada', nights: 1, rate: 30000, deposit: 50000, method: 'cash' });
    const r = await checkoutTab(actor(), 'Room 6', null);
    const mine = txs().filter((t) => t.tab_label === 'Room 6'); expect(mine).toHaveLength(1); expect(mine[0]!.amount_paid_ngn).toBe(30000);
    expect(body(r)).toContain('Hand back *₦20,000*'); expect(body(r)).not.toContain('Still to pay');
  });
  it('nothing charged: nothing to check out', async () => { await openTab(actor(), { label: 'Room 3', guest: 'Ada' }); expect(body(await checkoutTab(actor(), 'Room 3', null))).toContain('nothing to check out'); });
  it('if saving fails, the room opens again so it can be retried (and nothing is lost)', async () => {
    spy.fail = true; const id = tabs()[0]!.id;
    await expect(checkoutById(actor(), id, 'cash')).rejects.toThrow('boom');
    expect(tabs()[0]!.status).toBe('open'); expect(tabs()[0]!.closed_at).toBeNull();
  });
  it('an unknown payment tap is refused; another business cannot check this room out', async () => {
    const id = tabs()[0]!.id;
    expect(body(await checkoutById(actor(), id, 'bitcoin'))).toContain('tap how the guest paid');
    expect(body(await checkoutById(actor({ biz: 'b2' }), id, 'cash'))).toContain('can not find'); expect(tabs()[0]!.status).toBe('open');
  });
});

describe('who may cancel, and what a cancel does', () => {
  beforeEach(async () => { await openTab(actor(), OPEN); });
  it('staff cannot cancel a tab', async () => { const r = await cancelTab(actor({ staff: true }), 'Room 4'); expect(body(r)).toMatch(/owner/i); expect(tabs()[0]!.status).toBe('open'); });
  it('the owner cancels: nothing is recorded, and the held deposit is named as the owner\'s decision', async () => {
    const r = await cancelTab(actor(), 'Room 4');
    expect(tabs()[0]!.status).toBe('cancelled'); expect(txs()).toHaveLength(0); expect(body(r)).toContain('deposit of ₦50,000 was held');
    expect(body(await openTab(actor(), { label: 'Room 4', guest: 'New guest' }))).toContain('is open');   // the room can be used again
  });
});

describe('typed and spoken commands reach the same actions', () => {
  it('a typed command and the same thing said in a voice note do the same work', async () => {
    await runTabCommand(actor(), parseTabCommand('open room 4 Mr Okon 3 nights 30k a night deposit 50k transfer')!);
    await runTabCommand(actor(), parseTabCommand('room 4 ordered 2 jollof 6k')!);
    await tabFromBrain(actor(), { action: 'charge', room: 'Room 4', items: [{ item_name: 'Star beer', quantity: 3, total_ngn: 4500 }, { item_name: 'Suya', quantity: 1, total_ngn: 3000, section: 'Food' }] });
    expect(items().map((i) => [i.item, i.section, i.amount_ngn])).toEqual([['3 nights', 'Rooms', 90000], ['jollof', 'Food', 6000], ['Star beer', 'Bar', 4500], ['Suya', 'Food', 3000]]);
  });
  it('spoken: open with a deposit "owes" is not a deposit method; missing room is asked', async () => {
    await tabFromBrain(actor(), { action: 'open', room: 'Room 2', guest_name: 'Ada', nights: 2, rate_ngn: 20000, amount_ngn: 10000, payment_method: 'owes' });
    expect(mem.tables.tab_payments).toMatchObject([{ method: 'cash' }]);
    expect(body(await tabFromBrain(actor(), { action: 'charge' }))).toContain('Which room');
    expect(body(await tabFromBrain(actor(), undefined, 'Which room, please?'))).toBe('Which room, please?');
  });
  it('spoken checkout with "owes" and spoken "show" without a room lists the open rooms', async () => {
    await tabFromBrain(actor(), { action: 'open', room: 'Room 2', guest_name: 'Ada', nights: 1, rate_ngn: 20000 });
    expect(body(await tabFromBrain(actor(), { action: 'show' }))).toContain('1 open tab');
    await tabFromBrain(actor(), { action: 'checkout', room: 'Room 2', payment_method: 'owes' });
    expect(txs()[0]).toMatchObject({ total_amount_ngn: 20000, amount_paid_ngn: 0, section: 'Rooms' });
  });
});

describe('what the AI answers is checked here, because the answer shape carries no limits', () => {
  it('nonsense numbers and over-long words are cut down or ignored, never trusted', async () => {
    await tabFromBrain(actor(), { action: 'open', room: 'Room 2', guest_name: 'A'.repeat(200), nights: 100, rate_ngn: -5, amount_ngn: 1.7e12 });
    expect(tabs()[0]!.guest_name!.length).toBe(60); expect(items()).toHaveLength(0); expect(mem.tables.tab_payments ?? []).toHaveLength(0); expect(tabs()[0]!.expected_end).toBeNull();
    await openTab(actor(), { label: 'Room 3', guest: 'Ada', nights: 1, rate: 10000 });
    const r = await tabFromBrain(actor(), { action: 'charge', room: 'Room 3', items: [{ item_name: 'x'.repeat(500), quantity: 2, total_ngn: 4000.4 }, { item_name: 'bad', quantity: -1, total_ngn: 100 }, { item_name: 'bad2', quantity: 1, total_ngn: -5 }, { item_name: 'NaN', quantity: 1, total_ngn: Number.NaN }] });
    const mine = items().filter((i) => i.item.startsWith('xxx')); expect(mine).toHaveLength(1); expect(mine[0]!.item.length).toBe(80); expect(mine[0]!.amount_ngn).toBe(4000);
    expect(items().some((i) => /bad|NaN/.test(i.item))).toBe(false); expect(body(r)).toContain('₦');
  });
  it('more than 20 charge lines in one answer: only the first 20 are used', async () => {
    await openTab(actor(), { label: 'Room 3', guest: 'Ada' });
    await tabFromBrain(actor(), { action: 'charge', room: 'Room 3', items: Array.from({ length: 30 }, (_, i) => ({ item_name: `item${i}`, quantity: 1, total_ngn: 100 })) });
    expect(items()).toHaveLength(20);
  });
  it('a room name that is too long, or an unknown action, does nothing harmful', async () => {
    expect(body(await tabFromBrain(actor(), { action: 'show', room: 'Room 4 '.repeat(20) }))).toContain('no open tab');
    expect(body(await tabFromBrain(actor(), { action: 'refund' as never, room: 'Room 4' }))).toContain('Tell me the room');
  });
});

describe('money by section (owner only)', () => {
  const sale = (section: string | null, total: number, paid: number, over: Record<string, unknown> = {}) => ({ business_id: 'b1', tx_type: 'sale', status: 'confirmed', section, total_amount_ngn: total, amount_paid_ngn: paid, transaction_date: new Date().toISOString(), ...over });
  it('adds up sold and received per section, only checked-out tab entries, only this business, only confirmed, only in the period', async () => {
    mem.tables.transactions = [sale('Rooms', 90000, 90000), sale('Rooms', 30000, 10000), sale('Food', 6000, 6000), sale('Bar', 4500, 4500), sale(null, 99999, 99999),
      sale('Food', 5000, 5000, { business_id: 'b2' }), sale('Food', 7000, 7000, { status: 'undone' }), sale('Food', 8000, 8000, { transaction_date: '2020-01-01T00:00:00Z' })];
    const t = body(await sectionsReply(actor(), 'today'));
    expect(t).toContain('Rooms: sold ₦120,000 · received ₦100,000'); expect(t).toContain('Food: sold ₦6,000 · received ₦6,000'); expect(t).toContain('Bar: sold ₦4,500 · received ₦4,500'); expect(t).toContain('Total: sold ₦130,500 · received ₦110,500');
    expect(t).not.toContain('99,999');
  });
  it('nothing yet: says so', async () => { expect(body(await sectionsReply(actor(), 'week'))).toContain('No checked-out tabs'); });
  it('staff are refused', async () => { expect(body(await sectionsReply(actor({ staff: true }), 'today'))).toMatch(/owner/i); });
});

describe('the morning note', () => {
  it('only for a shop that uses tabs, only when something is open', async () => {
    expect(await tabsMorningLines({ id: 'b1', tabs_enabled: false })).toEqual([]);
    expect(await tabsMorningLines({ id: 'b1', tabs_enabled: true })).toEqual([]);
    await openTab(actor(), OPEN);
    const l = (await tabsMorningLines({ id: 'b1', tabs_enabled: true })).join('\n');
    expect(l).toContain('1 open tab, ₦90,000 charged so far');
    expect(await tabsMorningLines({ id: 'b2', tabs_enabled: true })).toEqual([]);
  });
});
