import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});

/* A tiny in-memory Supabase with ONE table. Touching any other table (the transactions ledger above all) throws, so the tests prove bills never go near it. */
const store = vi.hoisted(() => ({ bills: [] as Record<string, any>[], seq: 0, touched: [] as string[], failInsert: false }));
vi.mock('../db/supabase.js', () => {
  const chain = () => {
    const filters: ((r: any) => boolean)[] = []; let op: 'select' | 'insert' | 'update' = 'select'; let patch: any = null; let order = false; let lim = 1000;
    const run = () => {
      if (op === 'insert') {
        if (store.failInsert) return { data: null, error: { code: '500', message: 'down' } };
        const key = String(patch.name).trim().replace(/\s+/g, ' ').toLowerCase();
        if (store.bills.some((r) => r.business_id === patch.business_id && r.name_key === key && r.status !== 'cancelled')) return { data: null, error: { code: '23505', message: 'dup' } };
        const row = { id: `bill${++store.seq}`, name_key: key, status: 'active', amount_is_estimate: false, ends_on: null, ...patch }; store.bills.push(row); return { data: [{ id: row.id }], error: null };
      }
      const rows = store.bills.filter((r) => filters.every((f) => f(r)));
      if (op === 'update') { rows.forEach((r) => { Object.assign(r, patch); if (patch.name) r.name_key = String(patch.name).trim().replace(/\s+/g, ' ').toLowerCase(); }); return { data: rows, error: null }; }
      const out = order ? [...rows].sort((x, y) => String(x.next_due_date).localeCompare(String(y.next_due_date))) : rows;
      return { data: out.slice(0, lim).map((r) => ({ ...r })), error: null };
    };
    const q: any = {
      select: () => q, insert: (p: any) => { op = 'insert'; patch = p; return q; }, update: (p: any) => { op = 'update'; patch = p; return q; },
      eq: (c: string, v: any) => { filters.push((r) => r[c] === v); return q; }, neq: (c: string, v: any) => { filters.push((r) => r[c] !== v); return q; },
      order: () => { order = true; return q; }, limit: (n: number) => { lim = n; return q; },
      then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
    };
    return q;
  };
  const empty: any = new Proxy({}, { get: (_t, p) => (p === 'then' ? (res: any) => Promise.resolve({ data: [], error: null }).then(res) : () => empty) });   // the (still empty) payments tables: reading them is allowed
  return { db: { from: (t: string) => { store.touched.push(t); if (t === 'recurring_occurrences') return empty; if (t !== 'recurring_bills') throw new Error(`MY BILLS touched the ${t} table`); return chain(); } } };
});

import fs from 'node:fs';
import { buttonCapability } from '../lib/permissions.js';
import { cancelBill, confirmBill, editBill, myBillsReply, proposeBill, proposeStopBill, setBillPaused, MAX_BILLS } from '../flows/bills.js';
import type { KV } from '../flows/records.js';

const mk = () => { const m = new Map<string, string>(); const kv: KV = { set: async (k: string, v: string) => { m.set(k, v); }, getdel: async (k: string) => { const v = m.get(k) ?? null; m.delete(k); return v; } }; return { m, kv }; };
const owner = { phone: '2348000000001', isStaff: false, user: { id: 'u1' }, business: { id: 'b1', name: 'Ada Shop' } } as never;
const staff = { phone: '2348000000002', isStaff: true, user: { id: 'u2' }, business: { id: 'b1', name: 'Ada Shop', staff_can_record_expenses_and_restock: true } } as never;
const other = { phone: '2348000000003', isStaff: false, user: { id: 'u3' }, business: { id: 'b2', name: 'Other' } } as never;
const txt = (r: { toPayload(): any }) => { const p = r.toPayload(); return p.type === 'interactive' ? p.interactive.body.text : p.text.body; };
const tokenOf = (r: { toPayload(): any }) => /BILLOK:(\w+)/.exec(JSON.stringify(r.toPayload()))![1]!;
const RENT = 'Shop rent 600k yearly 1 March';
/** Add a bill all the way through Confirm. */
async function add(k: ReturnType<typeof mk>, text = RENT, a: never = owner) { const c = await proposeBill(a, k.kv, text); await confirmBill(a, k.kv, tokenOf(c)); }

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-09T09:00:00+01:00')); store.bills = []; store.seq = 0; store.touched = []; store.failInsert = false; });

describe('adding a bill', () => {
  it('shows a card first: name, amount, how often, next due date. Nothing is saved before Confirm, and it says it is not an expense', async () => {
    const k = mk();
    const r = await proposeBill(owner, k.kv, RENT);
    expect(txt(r)).toMatch(/Save this bill\?/); expect(txt(r)).toMatch(/Shop rent.*₦600,000.*every year/); expect(txt(r)).toMatch(/Next due: Mon, 1 Mar 2027/);
    expect(txt(r)).toMatch(/does not record any payment or expense/);
    expect(JSON.stringify(r.toPayload())).toMatch(/BILLOK:/); expect(JSON.stringify(r.toPayload())).toMatch(/BILLNO:/);
    expect(store.bills).toHaveLength(0);
  });
  it('tells the owner when the reminders will come, by the bill\'s own frequency', async () => {
    expect(txt(await proposeBill(owner, mk().kv, RENT))).toMatch(/I will remind you 60, 30, 7 days before, and on the day/);
    expect(txt(await proposeBill(owner, mk().kv, 'Ngozi salary 80k monthly 28th'))).toMatch(/remind you 3 days before/);
  });
  it('Confirm saves it once: right fields, owner recorded, anchor day kept', async () => {
    const k = mk();
    const c = await proposeBill(owner, k.kv, 'Shop rent 600k yearly 1 March until 28 Feb 2028');
    const done = await confirmBill(owner, k.kv, tokenOf(c));
    expect(txt(done)).toMatch(/Shop rent.*saved.*₦600,000 every year, next due Mon, 1 Mar 2027/);
    expect(store.bills).toHaveLength(1);
    expect(store.bills[0]).toMatchObject({ business_id: 'b1', name: 'Shop rent', category: 'Rent/Utilities', expected_amount_ngn: 600000, frequency: 'yearly', next_due_date: '2027-03-01', anchor_day: 1, ends_on: '2028-02-28', created_by_user_id: 'u1' });
    expect(txt(await confirmBill(owner, k.kv, tokenOf(c)))).toMatch(/expired or was already handled/);        // a double tap saves once
    expect(store.bills).toHaveLength(1);
  });
  it('half-yearly is a real option', async () => {
    const k = mk(); await add(k, 'Shop rent 300k half-yearly 1 June');
    expect(store.bills[0]).toMatchObject({ frequency: 'half_yearly', expected_amount_ngn: 300000, next_due_date: '2027-06-01' });
  });
  it('an "about" amount is saved as an estimate', async () => { const k = mk(); await add(k, 'Electricity about 20k monthly 5th'); expect(store.bills[0]).toMatchObject({ amount_is_estimate: true, expected_amount_ngn: 20000 }); });
  it('Cancel saves nothing', async () => {
    const k = mk(); const c = await proposeBill(owner, k.kv, RENT);
    expect(txt(await cancelBill(owner, k.kv, tokenOf(c)))).toMatch(/Nothing was saved/); expect(store.bills).toHaveLength(0);
    expect(txt(await confirmBill(owner, k.kv, tokenOf(c)))).toMatch(/expired/);
  });
  it('asks for what is missing and saves nothing', async () => {
    const k = mk();
    expect(txt(await proposeBill(owner, k.kv, 'Shop rent 600k 1 March'))).toMatch(/How often is \*Shop rent\* paid/);
    expect(txt(await proposeBill(owner, k.kv, 'Shop rent 600k yearly'))).toMatch(/When is \*Shop rent\* due next/);
    expect(txt(await proposeBill(owner, k.kv, 'Shop rent yearly 1 March'))).toMatch(/could not see the amount/);
    expect(txt(await proposeBill(owner, k.kv, ''))).toMatch(/My bills/);
    expect(k.m.size).toBe(0); expect(store.bills).toHaveLength(0);
  });
  it('refuses the same name twice (at the card, and if two cards race to Confirm)', async () => {
    const k = mk(); await add(k);
    expect(txt(await proposeBill(owner, k.kv, 'shop RENT 700k yearly 1 april'))).toMatch(/already have a bill called \*Shop rent\*/);
    const k2 = mk(); const a = await proposeBill(other, k2.kv, RENT); store.bills = [];                     // both cards made before either saved
    const first = await proposeBill(owner, k2.kv, RENT), second = await proposeBill(owner, k2.kv, RENT);
    await confirmBill(owner, k2.kv, tokenOf(first));
    expect(txt(await confirmBill(owner, k2.kv, tokenOf(second)))).toMatch(/already have a bill called/);
    expect(store.bills.filter((b) => b.business_id === 'b1')).toHaveLength(1); void a;
  });
  it('keeps at most 30 bills', async () => {
    const k = mk();
    for (let i = 0; i < MAX_BILLS; i++) store.bills.push({ id: `x${i}`, business_id: 'b1', name: `Bill ${i}x`, name_key: `bill ${i}x`, status: 'active', expected_amount_ngn: 1000, frequency: 'monthly', next_due_date: '2026-12-20', amount_is_estimate: false });
    expect(txt(await proposeBill(owner, k.kv, RENT))).toMatch(/most I keep/);
  });
  it('another shop cannot confirm this shop\'s card', async () => {
    const k = mk(); const c = await proposeBill(owner, k.kv, RENT);
    expect(txt(await confirmBill(other, k.kv, tokenOf(c)))).toMatch(/expired/); expect(store.bills).toHaveLength(0);
  });
  it('a database failure is reported kindly and nothing half-saved', async () => {
    const k = mk(); const c = await proposeBill(owner, k.kv, RENT); store.failInsert = true;
    expect(txt(await confirmBill(owner, k.kv, tokenOf(c)))).toMatch(/could not save that just now/); expect(store.bills).toHaveLength(0);
  });
});

describe('MY BILLS list: each bill is judged by its own date and frequency', () => {
  it('is the help text when there are none', async () => { expect(txt(await myBillsReply(owner))).toMatch(/the money you pay again and again/); });
  it('a yearly rent due in March shows as simply "next due" in December: no warning, no overdue', async () => {
    const k = mk(); await add(k);
    const t = txt(await myBillsReply(owner));
    expect(t).toMatch(/1\. \*Shop rent\* · ₦600,000 · every year/); expect(t).toMatch(/next due 1 Mar \(in about 3 months\)/); expect(t).not.toMatch(/⚠️/);
  });
  it('a date that has passed with no payment recorded is flagged overdue, with how to pay it', async () => {
    const k = mk(); await add(k, 'Ngozi salary 80k monthly 28th'); store.bills[0].next_due_date = '2026-12-01';
    expect(txt(await myBillsReply(owner))).toMatch(/⚠️ overdue: was due 1 Dec \(8 days ago\).*BILL PAID ngozi salary/);
  });
  it('soonest first, paused ones last and marked', async () => {
    const k = mk(); await add(k); await add(k, 'Ngozi salary 80k monthly 28th'); await add(k, 'Generator fuel 20k weekly tomorrow');
    await setBillPaused(owner, 'generator', true);
    const t = txt(await myBillsReply(owner));
    expect(t.indexOf('Ngozi salary')).toBeLessThan(t.indexOf('Shop rent')); expect(t.indexOf('Shop rent')).toBeLessThan(t.indexOf('Generator fuel')); expect(t).toMatch(/paused \(no reminders\)/);
  });
  it('shows only this shop\'s bills, and not stopped ones', async () => {
    const k = mk(); await add(k); await add(k, 'Shop rent 100k monthly 20th', other);
    await setBillPaused(owner, 'rent', true); const stop = await proposeStopBill(owner, k.kv, 'rent'); await confirmBill(owner, k.kv, tokenOf(stop));
    expect(txt(await myBillsReply(owner))).toMatch(/the money you pay again and again/);          // nothing left: the help text, not a list
    expect(txt(await myBillsReply(other))).toMatch(/Shop rent.*₦100,000/s);
  });
});

describe('changing, pausing and stopping', () => {
  it('EDIT BILL rent 700k changes the amount from the next payment on, and says past payments are untouched', async () => {
    const k = mk(); await add(k);
    expect(txt(await editBill(owner, 'rent 700k'))).toMatch(/now ₦700,000 every year.*Payments you already recorded are not changed/s);
    expect(store.bills[0].expected_amount_ngn).toBe(700000);
  });
  it('EDIT BILL rent DUE 1 April moves the date; far-away or past-style dates are refused', async () => {
    const k = mk(); await add(k);
    expect(txt(await editBill(owner, 'rent due 1 april'))).toMatch(/due Thu, 1 Apr 2027/); expect(store.bills[0]).toMatchObject({ next_due_date: '2027-04-01', anchor_day: 1 });
    expect(txt(await editBill(owner, 'rent due 1 april 2031'))).toMatch(/further away/); expect(txt(await editBill(owner, 'rent due someday'))).toMatch(/could not read that date/);
  });
  it('ENDS sets and clears the end of a lease, and refuses an end before the next payment', async () => {
    const k = mk(); await add(k);
    expect(txt(await editBill(owner, 'rent ends 28 feb 2028'))).toMatch(/ends Mon, 28 Feb 2028/); expect(store.bills[0].ends_on).toBe('2028-02-28');
    expect(txt(await editBill(owner, 'rent ends none'))).toMatch(/no end date/); expect(store.bills[0].ends_on).toBeNull();
    expect(txt(await editBill(owner, 'rent ends 1 jan 2027'))).toMatch(/end date is before/);
  });
  it('rename keeps the amount and refuses a name already in use', async () => {
    const k = mk(); await add(k); await add(k, 'Ngozi salary 80k monthly 28th');
    expect(txt(await editBill(owner, 'rent name Shop 12 rent'))).toMatch(/now called \*Shop 12 rent\*/);
    expect(txt(await editBill(owner, 'salary name Shop 12 rent'))).toMatch(/already have a bill called/);
  });
  it('finds a bill by part of its name, asks when two match, and says when none does', async () => {
    const k = mk(); await add(k, 'Shop rent 600k yearly 1 March'); await add(k, 'Shop light 20k monthly 5th');
    expect(txt(await editBill(owner, 'shop 5k'))).toMatch(/Which one do you mean\?(?=.*Shop rent)(?=.*Shop light)/s);
    expect(txt(await editBill(owner, 'pizza 5k'))).toMatch(/could not find a bill called "pizza"/);
    expect(txt(await editBill(owner, 'light 25k'))).toMatch(/Shop light.*₦25,000/);
  });
  it('PAUSE and RESUME', async () => {
    const k = mk(); await add(k);
    expect(txt(await setBillPaused(owner, 'rent', true))).toMatch(/paused/); expect(store.bills[0].status).toBe('paused');
    expect(txt(await setBillPaused(owner, 'rent', true))).toMatch(/already paused/);
    expect(txt(await setBillPaused(owner, 'rent', false))).toMatch(/back on/); expect(store.bills[0].status).toBe('active');
    expect(txt(await setBillPaused(owner, 'rent', false))).toMatch(/not paused/);
  });
  it('STOP asks first; Keep leaves it; Yes stops it, and the name can be used again', async () => {
    const k = mk(); await add(k);
    const c = await proposeStopBill(owner, k.kv, 'rent');
    expect(txt(c)).toMatch(/Stop Shop rent\?.*not changed/s); expect(store.bills[0].status).toBe('active');
    await cancelBill(owner, k.kv, tokenOf(c)); expect(store.bills[0].status).toBe('active');
    const c2 = await proposeStopBill(owner, k.kv, 'rent'); expect(txt(await confirmBill(owner, k.kv, tokenOf(c2)))).toMatch(/is stopped/); expect(store.bills[0].status).toBe('cancelled');
    await add(k); expect(store.bills.filter((b) => b.status === 'active')).toHaveLength(1);
  });
});

describe('owner only, and no second ledger', () => {
  it('staff can do none of it, even with the staff-expenses switch on, and nothing is read or written', async () => {
    const k = mk();
    for (const r of [await proposeBill(staff, k.kv, RENT), await myBillsReply(staff), await editBill(staff, 'rent 700k'), await setBillPaused(staff, 'rent', true), await proposeStopBill(staff, k.kv, 'rent'), await confirmBill(staff, k.kv, 'abc'), await cancelBill(staff, k.kv, 'abc')]) expect(txt(r)).toMatch(/for the business owner/);
    expect(store.touched).toEqual([]); expect(k.m.size).toBe(0);
  });
  it('a staff member cannot confirm a card the owner made', async () => {
    const k = mk(); const c = await proposeBill(owner, k.kv, RENT);
    expect(txt(await confirmBill(staff, k.kv, tokenOf(c)))).toMatch(/for the business owner/); expect(store.bills).toHaveLength(0);
  });
  it('the buttons are classified owner-only', () => { expect(buttonCapability('BILLOK:abc')).toBe('manage_bills'); expect(buttonCapability('BILLNO:abc')).toBe('manage_bills'); });
  it('across every setup action here only the bills tables were touched (payments are only read): never transactions, never a profit view', async () => {
    const k = mk(); await add(k); await myBillsReply(owner); await editBill(owner, 'rent 700k'); await setBillPaused(owner, 'rent', true);
    expect(new Set(store.touched)).toEqual(new Set(['recurring_bills', 'recurring_occurrences']));
  });
  it('the source never mentions the ledger: no transactions, no expense creation, no profit', () => {
    const src = fs.readFileSync(new URL('../flows/bills.ts', import.meta.url), 'utf8') + fs.readFileSync(new URL('../lib/billSchedule.ts', import.meta.url), 'utf8') + fs.readFileSync(new URL('../lib/billParse.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/from\('transactions'\)|createPendingBatch|confirm_batch|ledger_summary|profitView|tx_type/);
  });
});
