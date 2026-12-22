/** Taking a mistyped charge off a room bill: the owner any charge; staff only their own, recent ones; the owner is told; a double tap removes it once. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
vi.mock('@supabase/supabase-js', async () => { const { mem } = await import('./helpers/memDbSingleton.js'); return { createClient: () => mem }; });
vi.mock('ioredis', () => ({ Redis: class { on() { return this; } } }));
vi.mock('bullmq', () => ({ Queue: class { add = vi.fn(); upsertJobScheduler = vi.fn(); }, Worker: class { on() { return this; } }, DelayedError: class extends Error {} }));
const spy = vi.hoisted(() => ({ confirmed: [] as string[], notices: [] as { action: string; rows: any[] }[] }));
vi.mock('../flows/ledger.js', () => ({
  confirmAndRespond: vi.fn(async (_a: unknown, id: string) => { spy.confirmed.push(id); return (await import('../services/whatsapp.js')).reply('2348000000001').text('✅ Saved'); }),
  quotaReply: vi.fn(() => (globalThis as any).__reply('2348000000001').text('QUOTA')),
}));
vi.mock('../flows/staffNotices.js', () => ({ notifyOwner: vi.fn(async (_a: unknown, action: string, rows: any[]) => { spy.notices.push({ action, rows }); return 'sent'; }) }));

import { mem } from './helpers/memDbSingleton.js';
import { reply } from '../services/whatsapp.js';
import { addCharges, canRemoveCharge, checkoutTab, openTab, removeCharge, removeDeposit, runTabCommand, showTab, STAFF_REMOVE_MINUTES } from '../flows/tabs.js';
import { parseTabCommand } from '../lib/tabs.js';
(globalThis as any).__reply = reply;

const body = (r: { toPayload(): Record<string, any> }) => { const p = r.toPayload() as any; return String(p.text?.body ?? p.interactive?.body?.text ?? ''); };
const actor = (o: { staff?: boolean; tabs?: boolean } = {}) => ({
  phone: o.staff ? '2348000000002' : '2348000000001', isStaff: !!o.staff, user: { id: o.staff ? 'u-staff' : 'u-owner', full_name: o.staff ? 'Ngozi' : 'Bareeju' },
  business: { id: 'b1', name: 'Sunrise', owner_phone: '2348000000001', subscription_tier: 'growth_15k', tx_logged_this_month: 0, tabs_enabled: o.tabs ?? true },
}) as never;
const items = () => mem.tables.tab_items ?? [];
const live = () => items().filter((i) => !i.voided_at);
beforeEach(() => { mem.reset(); spy.confirmed.length = 0; spy.notices.length = 0; });
const setup = async () => {
  await openTab(actor(), { label: 'room 4', guest: 'Mr Okon', nights: 2, rate: 30000, deposit: 20000, method: 'cash' });
  await addCharges(actor(), 'room 4', [{ item: 'Jollof rice', qty: 2, amount: 6000 }]);
  await addCharges(actor({ staff: true }), 'room 4', [{ item: 'Beer', qty: 1, amount: 15000 }]);       // the staff member's own, mistyped (₦1,500 meant)
};

describe('the command', () => {
  it.each(['ROOM 4 REMOVE LAST', 'room 4 remove', 'Room 4 undo', 'room 4 delete that', 'ROOM 4 REMOVE THE LAST CHARGE'])('%s', (t) => { expect(parseTabCommand(t)).toEqual({ kind: 'remove', label: 'Room 4', what: 'charge' }); });
  it('is not mistaken for a charge, and "remove" with something else is not a command', () => {
    expect(parseTabCommand('room 4 remove 5k')).not.toMatchObject({ kind: 'remove' });
    expect(parseTabCommand('room 4 ordered 2 jollof 6k')).toMatchObject({ kind: 'charge' });
  });
});

describe('the owner', () => {
  it('REMOVE LAST takes off the newest charge only, says what was removed, and the bill is right', async () => {
    await setup(); const r = await runTabCommand(actor(), { kind: 'remove', label: 'Room 4', what: 'charge' });
    expect(body(r)).toContain('removed Beer'); expect(body(r)).toContain('₦15,000'); expect(live().map((i) => i.item)).toEqual(['2 nights', 'Jollof rice']);
    expect(body(r)).toContain('₦66,000');     // 60,000 + 6,000
    expect(items().find((i) => i.item === 'Beer')!.voided_at).toBeTruthy();       // marked removed, never deleted
  });
  it('can remove any charge by naming it, including one a staff member added long ago', async () => {
    await setup(); const old = items().find((i) => i.item === 'Beer')!; old.created_at = new Date(Date.now() - 5 * 3_600_000).toISOString();
    const r = await removeCharge(actor(), 'room 4', String(old.id)); expect(body(r)).toContain('removed Beer');
  });
  it('a double tap removes it once; a charge that is not on that room is not found', async () => {
    await setup(); const beer = String(items().find((i) => i.item === 'Beer')!.id);
    await removeCharge(actor(), 'room 4', beer); expect(body(await removeCharge(actor(), 'room 4', beer))).toContain('not on'); expect(live()).toHaveLength(2);
    expect(body(await removeCharge(actor(), 'room 4', '99999999-9999-4999-8999-999999999999'))).toContain('not on');
  });
  it('removed charges are not on the bill any more and not in the sales made at checkout', async () => {
    await setup(); await removeCharge(actor(), 'room 4');
    expect(body(await showTab(actor(), 'room 4'))).not.toContain('Beer');
    await checkoutTab(actor(), 'room 4', 'cash');
    const sales = (mem.tables.transactions ?? []).map((t) => t.description); expect(sales.some((d) => String(d).includes('Beer'))).toBe(false); expect(sales.length).toBe(2);
  });
  it('a room with no charges, or one that is not open, says so and changes nothing', async () => {
    await openTab(actor(), { label: 'room 5', guest: 'Ada' }); expect(body(await removeCharge(actor(), 'room 5'))).toContain('no charges to remove');
    expect(body(await removeCharge(actor(), 'room 9'))).toContain('no open tab');
  });
});

describe('staff', () => {
  it('may take off their OWN recent charge, and the owner is told what was removed', async () => {
    await setup(); const r = await removeCharge(actor({ staff: true }), 'room 4');
    expect(body(r)).toContain('removed Beer'); expect(live().map((i) => i.item)).not.toContain('Beer');
    expect(spy.notices.some((n) => n.action.includes('removed a charge from Room 4') && n.rows[0].total_amount_ngn === 15000)).toBe(true);
  });
  it('can not remove a charge the owner or someone else added, and nothing is changed or reported', async () => {
    await setup(); await addCharges(actor(), 'room 4', [{ item: 'Wine', qty: 1, amount: 9000 }]);      // the newest is the owner's
    const r = await removeCharge(actor({ staff: true }), 'room 4'); expect(body(r)).toContain('Only the owner'); expect(live().map((i) => i.item)).toContain('Wine');
    const jollof = String(items().find((i) => i.item === 'Jollof rice')!.id); expect(body(await removeCharge(actor({ staff: true }), 'room 4', jollof))).toContain('Only the owner');
    expect(spy.notices.filter((n) => n.action.includes('removed')).length).toBe(0);
  });
  it('can not remove their own charge after 30 minutes (so a sale cannot be quietly taken off a bill later)', async () => {
    await setup(); const beer = items().find((i) => i.item === 'Beer')!; beer.created_at = new Date(Date.now() - (STAFF_REMOVE_MINUTES + 1) * 60_000).toISOString();
    expect(body(await removeCharge(actor({ staff: true }), 'room 4', String(beer.id)))).toContain('Only the owner'); expect(live().map((i) => i.item)).toContain('Beer');
  });
  it('the rule itself', () => {
    const staff = { isStaff: true, user: { id: 'u1' } } as never, owner = { isStaff: false, user: { id: 'o' } } as never, now = Date.now();
    const c = (by: string | null, min: number) => ({ addedBy: by, at: new Date(now - min * 60_000).toISOString() });
    expect(canRemoveCharge(staff, c('u1', 5), now)).toBe(true); expect(canRemoveCharge(staff, c('u1', 31), now)).toBe(false); expect(canRemoveCharge(staff, c('u2', 5), now)).toBe(false); expect(canRemoveCharge(staff, c(null, 5), now)).toBe(false);
    expect(canRemoveCharge(owner, c('u2', 9999), now)).toBe(true);
  });
});

describe('switched off', () => { it('says room bills are not on and changes nothing', async () => { await setup(); expect(body(await removeCharge(actor({ tabs: false }), 'room 4'))).toContain('not switched on'); expect(live()).toHaveLength(3); }); });

// ───────────── deposits ─────────────
const pays = () => mem.tables.tab_payments ?? [];
const liveP = () => pays().filter((p) => !p.voided_at);
const setupD = async () => {
  await openTab(actor(), { label: 'room 4', guest: 'Mr Okon', nights: 2, rate: 30000 });
  await runTabCommand(actor(), { kind: 'deposit', label: 'Room 4', amount: 20000, method: 'cash' });
  await runTabCommand(actor({ staff: true }), { kind: 'deposit', label: 'Room 4', amount: 500000, method: 'transfer' });   // mistyped (₦50,000 meant)
};
describe('removing a mistyped deposit', () => {
  it.each(['ROOM 4 REMOVE DEPOSIT', 'room 4 delete deposit', 'Room 4 undo the last deposit'])('%s', (t) => { expect(parseTabCommand(t)).toEqual({ kind: 'remove', label: 'Room 4', what: 'deposit' }); });
  it('REMOVE LAST still means the newest CHARGE, not a deposit', () => { expect(parseTabCommand('room 4 remove last')).toEqual({ kind: 'remove', label: 'Room 4', what: 'charge' }); });
  it('the owner removes the newest deposit: it stops counting toward the bill, and is marked removed, not deleted', async () => {
    await setupD(); const r = await runTabCommand(actor(), { kind: 'remove', label: 'Room 4', what: 'deposit' });
    expect(body(r)).toContain('deposit of ₦500,000'); expect(body(r)).toContain('Deposit held now: ₦20,000'); expect(liveP()).toHaveLength(1); expect(pays()).toHaveLength(2);
    expect(body(await showTab(actor(), 'room 4'))).not.toContain('₦500,000');
  });
  it('a staff member may take off their OWN recent deposit (the owner is told); not the owner\'s, and not after 30 minutes', async () => {
    await setupD(); const mine = pays().find((p) => p.amount_ngn === 500000)!;
    const r = await removeDeposit(actor({ staff: true }), 'room 4'); expect(body(r)).toContain('removed'); expect(spy.notices.some((n) => n.action.includes('removed a deposit from Room 4') && n.rows[0].total_amount_ngn === 500000)).toBe(true);
    const owners = String(pays().find((p) => p.amount_ngn === 20000)!.id); expect(body(await removeDeposit(actor({ staff: true }), 'room 4', owners))).toContain('Only the owner'); expect(liveP()).toHaveLength(1);
    mine.voided_at = null; mine.created_at = new Date(Date.now() - 31 * 60_000).toISOString();
    expect(body(await removeDeposit(actor({ staff: true }), 'room 4', String(mine.id)))).toContain('Only the owner'); expect(liveP()).toHaveLength(2);
  });
  it('a double tap removes it once; a room with no deposit says so', async () => {
    await setupD(); const id = String(pays()[1]!.id);
    await removeDeposit(actor(), 'room 4', id); expect(body(await removeDeposit(actor(), 'room 4', id))).toContain('not on'); expect(liveP()).toHaveLength(1);
    await openTab(actor(), { label: 'room 6', guest: 'Ada' }); expect(body(await removeDeposit(actor(), 'room 6'))).toContain('no deposit to remove');
  });
  it('checkout counts only the deposits that are still on the bill', async () => {
    await setupD(); await removeDeposit(actor(), 'room 4');
    await addCharges(actor(), 'room 4', [{ item: 'Jollof', qty: 1, amount: 6000 }]);       // bill: 60,000 + 6,000; deposit 20,000
    const r = await checkoutTab(actor(), 'room 4', null); expect(body(r)).toContain('₦46,000');     // asks how the ₦46,000 left is paid
  });
  it('migration 052 not run yet: nothing breaks (every deposit counts, as before) and removing says it needs a quick update', async () => {
    await setupD(); (mem as any).missingColumns.tab_payments = ['voided_at'];
    try {
      expect(body(await showTab(actor(), 'room 4'))).toContain('₦520,000');                      // both deposits still counted
      expect(body(await removeDeposit(actor(), 'room 4'))).toContain('quick update'); expect(liveP()).toHaveLength(2);
    } finally { (mem as any).missingColumns.tab_payments = []; }
  });
});
