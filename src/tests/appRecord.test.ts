/** Recording from the web app: the same rules as WhatsApp (checks, allowance, repeat warning, one save per tap), against an in-memory database. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
vi.mock('@supabase/supabase-js', async () => { const { mem } = await import('./helpers/memDbSingleton.js'); return { createClient: () => mem }; });
vi.mock('ioredis', () => ({ Redis: class { on() { return this; } } }));
vi.mock('bullmq', () => ({ Queue: class { add = vi.fn(); upsertJobScheduler = vi.fn(); }, Worker: class { on() { return this; } }, DelayedError: class extends Error {} }));
const spy = vi.hoisted(() => ({ quotaOk: true, confirmFails: false, charges: 0, refunds: 0, sheet: 0 }));
vi.mock('../db/supabase.js', async (orig) => {
  const real = await orig<typeof import('../db/supabase.js')>();
  const { mem } = await import('./helpers/memDbSingleton.js');
  return {
    ...real,
    consumeQuota: vi.fn(async () => { if (spy.quotaOk) spy.charges++; return spy.quotaOk; }),
    refundQuota: vi.fn(async () => { spy.refunds++; }),
    confirmBatch: vi.fn(async (id: string) => { if (spy.confirmFails) throw new Error('boom'); let n = 0; for (const r of mem.tables.transactions ?? []) if (r.batch_id === id && r.status === 'pending_confirm') { r.status = 'confirmed'; n++; } return n; }),
    undoBatch: vi.fn(async (id: string) => { for (const r of mem.tables.transactions ?? []) if (r.batch_id === id) r.status = 'undone'; return true; }),
  };
});
vi.mock('../flows/ledger.js', () => ({ afterConfirm: vi.fn(async () => { spy.sheet++; }), countsTowardTxQuota: () => true }));

import { mem } from './helpers/memDbSingleton.js';
import { AppEntrySchema, AppRecordRequestSchema, draftsFor, entryMoment, internalRecord, recordFromApp, replaceFromApp, type AppEntry } from '../flows/appRecord.js';

const KEY = 'k'.repeat(24);
const actor = (o: { staff?: boolean; tier?: string; used?: number } = {}) => ({
  phone: '2348031234567', isStaff: !!o.staff, user: { id: 'u1', full_name: 'Joy', role: 'owner', phone_number: '2348031234567' },
  business: { id: 'b1', name: 'Mama Tunde Fabrics', owner_phone: '2348031234567', subscription_tier: o.tier ?? 'growth_15k', tx_logged_this_month: o.used ?? 0 },
}) as never;
const txs = () => mem.tables.transactions ?? [];
let n = 0; const rid = () => `req-${++n}-abcdef`;
const SALE: AppEntry = { kind: 'sale', item: 'Lace', quantity: 2, amount_ngn: 50_000, method: 'transfer' };

beforeEach(() => { mem.reset(); Object.assign(spy, { quotaOk: true, confirmFails: false, charges: 0, refunds: 0, sheet: 0 }); });

describe('a sale', () => {
  it('paid in full: saved and confirmed, marked as made in the app, counted once, sent to the accountant\'s Sheet', async () => {
    const r = await recordFromApp(actor(), rid(), SALE);
    expect(r).toMatchObject({ ok: true, message: 'Saved ✅', saved: [{ description: '2 × Lace', total_ngn: 50_000, paid_ngn: 50_000, owed_ngn: 0 }] });
    expect(txs()).toHaveLength(1); expect(txs()[0]).toMatchObject({ tx_type: 'sale', status: 'confirmed', source_channel: 'web_form', total_amount_ngn: 50_000, amount_paid_ngn: 50_000, payment_method: 'transfer', category: 'Sales', quantity: 2, unit_price_ngn: 25_000 });
    expect(spy.charges).toBe(1); expect(spy.sheet).toBe(1);
  });
  it('part-paid: needs the customer\'s name (the balance is theirs), and then the balance is owed', async () => {
    const r1 = await recordFromApp(actor(), rid(), { ...SALE, paid_ngn: 30_000 });
    expect(r1).toMatchObject({ ok: false, code: 'need_name' }); expect(txs()).toHaveLength(0);
    const r2 = await recordFromApp(actor(), rid(), { ...SALE, paid_ngn: 30_000, customer_name: 'Mama Tunde' });
    expect(r2).toMatchObject({ ok: true, saved: [{ total_ngn: 50_000, paid_ngn: 30_000, owed_ngn: 20_000 }] });
    expect(txs()[0]).toMatchObject({ amount_paid_ngn: 30_000 }); expect((mem.tables.customers ?? []).some((c) => c.name === 'Mama Tunde')).toBe(true);
  });
  it('nothing paid is a credit sale (method "credit"); paid more than the price is refused; paid money needs a method', async () => {
    expect(await recordFromApp(actor(), rid(), { ...SALE, paid_ngn: 0, customer_name: 'Femi Ade' })).toMatchObject({ ok: true });
    expect(txs()[0]).toMatchObject({ amount_paid_ngn: 0, payment_method: 'credit' });
    expect(await recordFromApp(actor(), rid(), { ...SALE, paid_ngn: 60_000 })).toMatchObject({ ok: false, code: 'invalid' });
    expect(await recordFromApp(actor(), rid(), { kind: 'sale', item: 'Gele', quantity: 1, amount_ngn: 5000 })).toMatchObject({ ok: false, code: 'invalid' });
    expect(txs()).toHaveLength(1);
  });
  it('a placeholder like "customer" or "someone" is not a name', async () => { expect(await recordFromApp(actor(), rid(), { ...SALE, paid_ngn: 1000, customer_name: 'Customer' })).toMatchObject({ ok: false, code: 'need_name' }); });
});

describe('an expense and a customer who paid back', () => {
  it('an expense is money out, in its category, with the note as the description', async () => {
    expect(await recordFromApp(actor(), rid(), { kind: 'expense', category: 'Fuel/Diesel', note: 'Generator for the week', amount_ngn: 12_000, method: 'cash' })).toMatchObject({ ok: true });
    expect(txs()[0]).toMatchObject({ tx_type: 'expense', category: 'Fuel/Diesel', description: 'Generator for the week', total_amount_ngn: 12_000, amount_paid_ngn: 12_000, payment_method: 'cash', source_channel: 'web_form' });
    expect(await recordFromApp(actor(), rid(), { kind: 'expense', category: 'Rent/Utilities', amount_ngn: 5000, method: 'transfer' })).toMatchObject({ ok: true });
    expect(txs()[1]).toMatchObject({ description: 'Rent/Utilities' });
  });
  const owes = (amount: number) => { mem.tables.customers = [{ id: 'c1', business_id: 'b1', name: 'Femi Ade', name_key: 'femi ade', outstanding_debt_ngn: amount }]; };
  it('records a debt payment for someone who owes', async () => {
    owes(30_000);
    expect(await recordFromApp(actor(), rid(), { kind: 'customer_paid', customer_name: 'femi  ade', amount_ngn: 10_000, method: 'cash' })).toMatchObject({ ok: true, saved: [{ description: 'Debt repayment — Femi Ade', total_ngn: 10_000 }] });
    expect(txs()[0]).toMatchObject({ tx_type: 'debt_repayment', category: 'Debt Repayment', amount_paid_ngn: 10_000, customer_id: 'c1' });
  });
  it('refuses a stranger, someone who owes nothing, and more than is owed (nothing is written)', async () => {
    owes(30_000);
    expect(await recordFromApp(actor(), rid(), { kind: 'customer_paid', customer_name: 'Unknown Person', amount_ngn: 1000, method: 'cash' })).toMatchObject({ ok: false, code: 'no_customer' });
    expect(await recordFromApp(actor(), rid(), { kind: 'customer_paid', customer_name: 'Femi Ade', amount_ngn: 30_001, method: 'cash' })).toMatchObject({ ok: false, code: 'owes_less', message: expect.stringContaining('₦30,000') });
    owes(0); expect(await recordFromApp(actor(), rid(), { kind: 'customer_paid', customer_name: 'Femi Ade', amount_ngn: 1000, method: 'cash' })).toMatchObject({ ok: false, code: 'owes_less' });
    expect(txs()).toHaveLength(0);
  });
  it('another business\'s customer is never found', async () => {
    mem.tables.customers = [{ id: 'c9', business_id: 'OTHER', name: 'Femi Ade', name_key: 'femi ade', outstanding_debt_ngn: 9000 }];
    expect(await recordFromApp(actor(), rid(), { kind: 'customer_paid', customer_name: 'Femi Ade', amount_ngn: 1000, method: 'cash' })).toMatchObject({ ok: false, code: 'no_customer' });
  });
});

describe('the date', () => {
  it('today by default; a past day is allowed up to 90 days; the future and older are refused', () => {
    expect(entryMoment(undefined, '2026-12-20')).toEqual({}); expect(entryMoment('2026-12-20', '2026-12-20')).toEqual({});
    expect(entryMoment('2026-12-18', '2026-12-20')).toEqual({ iso: '2026-12-18T12:00:00+01:00' });
    expect(entryMoment('2026-12-21', '2026-12-20').error).toMatch(/future/); expect(entryMoment('2026-09-20', '2026-12-20').error).toMatch(/90 days/); expect(entryMoment('2026-09-21', '2026-12-20').error).toBeUndefined();
    expect(entryMoment('2026-02-30', '2026-12-20').error).toMatch(/does not exist/);
  });
  it('a backdated entry is dated that day', async () => {
    const day = new Date(Date.now() - 3 * 86_400_000 + 3_600_000).toISOString().slice(0, 10);
    expect(await recordFromApp(actor(), rid(), { ...SALE, date: day })).toMatchObject({ ok: true }); expect(String(txs()[0]!.transaction_date)).toContain(day);
    expect(await recordFromApp(actor(), rid(), { ...SALE, date: '2999-01-01' })).toMatchObject({ ok: false, code: 'invalid' }); expect(txs()).toHaveLength(1);
  });
});

describe('the allowance, repeats, double taps and failures', () => {
  it('the free plan\'s monthly allowance applies to the app too: at the cap nothing is written; a lost race on the last one writes nothing either', async () => {
    expect(await recordFromApp(actor({ tier: 'free_limited', used: 60 }), rid(), SALE)).toMatchObject({ ok: false, code: 'quota' }); expect(txs()).toHaveLength(0);
    spy.quotaOk = false; const r = await recordFromApp(actor({ tier: 'free_limited', used: 59 }), 'race-request-1', SALE);
    expect(r).toMatchObject({ ok: false, code: 'quota' }); expect(txs().every((t) => t.status === 'undone')).toBe(true);
    spy.quotaOk = true; expect(await recordFromApp(actor({ tier: 'free_limited', used: 59 }), 'race-request-1', SALE)).toMatchObject({ ok: true });   // the same tap can be retried
  });
  it('the same entry again within a day is flagged; saving it anyway is the owner\'s call', async () => {
    expect(await recordFromApp(actor(), rid(), SALE)).toMatchObject({ ok: true });
    const again = await recordFromApp(actor(), rid(), SALE);
    expect(again).toMatchObject({ ok: false, code: 'repeat', repeat: expect.stringContaining('repeat') }); expect(txs().filter((t) => t.status === 'confirmed')).toHaveLength(1);
    expect(await recordFromApp(actor(), rid(), SALE, { allowRepeat: true })).toMatchObject({ ok: true }); expect(txs().filter((t) => t.status === 'confirmed')).toHaveLength(2);
  });
  it('one tap sent twice (or a retry on a bad connection) saves ONCE and charges the allowance ONCE', async () => {
    const id = 'double-tap-1234';
    expect(await recordFromApp(actor(), id, SALE)).toMatchObject({ ok: true });
    expect(await recordFromApp(actor(), id, SALE, { allowRepeat: true })).toMatchObject({ ok: true, already: true, message: 'Already saved ✅' });
    expect(txs().filter((t) => t.status === 'confirmed')).toHaveLength(1); expect(spy.charges).toBe(1);
  });
  it('if saving fails half-way: nothing stays recorded, the allowance is given back, and the same request can be tried again', async () => {
    spy.confirmFails = true; const id = 'retry-after-fail1';
    expect(await recordFromApp(actor(), id, SALE)).toMatchObject({ ok: false, code: 'failed' });
    expect(txs().every((t) => t.status === 'undone')).toBe(true); expect(spy.refunds).toBe(1);
    spy.confirmFails = false; expect(await recordFromApp(actor(), id, SALE, { allowRepeat: true })).toMatchObject({ ok: true });
  });
});

describe('a staff member in the app: the same permissions as on WhatsApp', () => {
  const staff = (flag = false) => ({ ...(actor({ staff: true }) as object), user: { id: 'u-staff', role: 'staff', full_name: 'Ngozi', phone_number: '2348099999999' }, business: { ...((actor() as { business: object }).business), staff_can_record_expenses_and_restock: flag } }) as never;
  it('may record a sale: saved under THEIR name, counted once, and the owner is told (the same afterConfirm as WhatsApp)', async () => {
    expect(await recordFromApp(staff(), rid(), SALE)).toMatchObject({ ok: true });
    expect(txs()).toHaveLength(1); expect(txs()[0]).toMatchObject({ logged_by_user_id: 'u-staff', source_channel: 'web_form', status: 'confirmed' }); expect(spy.sheet).toBe(1);
  });
  it('may not record an expense unless the owner switched it on', async () => {
    const e: AppEntry = { kind: 'expense', category: 'Food', amount_ngn: 1500, method: 'cash' };
    expect(await recordFromApp(staff(), rid(), e)).toMatchObject({ ok: false, code: 'not_allowed' }); expect(txs()).toHaveLength(0);
    expect(await recordFromApp(staff(true), rid(), e)).toMatchObject({ ok: true }); expect(txs()).toHaveLength(1);
  });
  it('may not date an entry on another day (only the owner catches up)', async () => {
    expect(await recordFromApp(staff(), rid(), { ...SALE, date: '2020-01-01' })).toMatchObject({ ok: false, code: 'not_allowed' }); expect(txs()).toHaveLength(0);
  });
  it('a customer payment: recorded, but they are never told how much the customer owes', async () => {
    mem.tables.customers = [{ id: 'c1', business_id: 'b1', name: 'Femi Ade', name_key: 'femi ade', outstanding_debt_ngn: 20_000 }];
    const r = await recordFromApp(staff(), rid(), { kind: 'customer_paid', customer_name: 'Femi Ade', amount_ngn: 90_000, method: 'cash' });
    expect(r).toMatchObject({ ok: false, code: 'owes_less' }); expect(JSON.stringify(r)).not.toMatch(/20,000|20000/);
    expect(await recordFromApp(actor(), rid(), { kind: 'customer_paid', customer_name: 'Femi Ade', amount_ngn: 90_000, method: 'cash' })).toMatchObject({ message: expect.stringContaining('₦20,000') });   // the owner still hears the amount
  });
});

describe('correcting one line of a message saved with others', () => {
  const voidCalls2: string[] = [];
  beforeEach(() => {
    voidCalls2.length = 0;
    (mem as any).rpc = vi.fn(async (name: string, args: Record<string, any>) => {
      if (name !== 'void_batch') return { data: null, error: { message: 'no' } };
      voidCalls2.push(args.p_batch_id); let n = 0; for (const r of mem.tables.transactions ?? []) if (r.batch_id === args.p_batch_id && r.status === 'confirmed') { r.status = 'undone'; n++; }
      return { data: n, error: null };
    });
  });
  /** "sold 2 lace 50k to Mama Tunde, paid 30k, and bought fuel 5k": one batch, two lines, a customer, a product, an earlier day, saved by a staff member */
  const seedTogether = () => {
    const day = '2026-12-10T11:00:00.000Z';
    mem.tables.transactions = [
      { id: '11111111-1111-4111-8111-111111111111', business_id: 'b1', batch_id: 'batch-1', status: 'confirmed', tx_type: 'sale', description: '2 × Lace', category: 'Sales', quantity: 2, unit_price_ngn: 25000, total_amount_ngn: 50000, amount_paid_ngn: 30000, payment_method: 'transfer', customer_id: 'c1', product_id: 'p1', transaction_date: day, logged_by_user_id: 'u-staff', confirmed_at: new Date().toISOString(), created_at: '2026-12-10T11:00:00.001Z', tab_id: null },
      { id: '22222222-2222-4222-8222-222222222222', business_id: 'b1', batch_id: 'batch-1', status: 'confirmed', tx_type: 'expense', description: 'Fuel/Diesel', category: 'Fuel/Diesel', quantity: 1, unit_price_ngn: 5000, total_amount_ngn: 5000, amount_paid_ngn: 5000, payment_method: 'cash', customer_id: null, product_id: null, transaction_date: day, logged_by_user_id: 'u-staff', confirmed_at: new Date().toISOString(), created_at: '2026-12-10T11:00:00.002Z', tab_id: null },
    ];
    mem.tables.customers = [{ id: 'c1', business_id: 'b1', name: 'Mama Tunde', name_key: 'mama tunde', outstanding_debt_ngn: 20000 }];
  };
  const live = () => txs().filter((t) => t.status === 'confirmed');
  it('the sale is corrected and the fuel expense comes along exactly as it was: same amount, same day, same person; the old message is taken out whole', async () => {
    seedTogether();
    const r = await replaceFromApp(actor(), rid(), '11111111-1111-4111-8111-111111111111', { kind: 'sale', item: 'Lace', quantity: 2, amount_ngn: 45_000, paid_ngn: 30_000, method: 'transfer', customer_name: 'Mama Tunde' });
    expect(r).toMatchObject({ ok: true, message: 'Corrected ✅', notes: expect.arrayContaining([expect.stringContaining('1 other entry saved with it is unchanged')]) });
    expect(live().map((t) => [t.tx_type, Number(t.total_amount_ngn)]).sort()).toEqual([['expense', 5000], ['sale', 45000]]);
    const fuel = live().find((t) => t.tx_type === 'expense')!; expect(fuel).toMatchObject({ amount_paid_ngn: 5000, payment_method: 'cash', category: 'Fuel/Diesel', logged_by_user_id: 'u-staff' }); expect(String(fuel.transaction_date)).toContain('2026-12-10');
    expect(txs().filter((t) => t.batch_id === 'batch-1').every((t) => t.status === 'undone')).toBe(true); expect(voidCalls2).toEqual(['batch-1']);
    expect(new Set(live().map((t) => t.batch_id)).size).toBe(1);                                    // the two live lines are in ONE new message
  });
  it('correcting the expense instead leaves the sale alone, with its customer and product still attached', async () => {
    seedTogether();
    await replaceFromApp(actor(), rid(), '22222222-2222-4222-8222-222222222222', { kind: 'expense', category: 'Fuel/Diesel', amount_ngn: 15_000, method: 'cash', date: '2026-12-10' });
    const sale = live().find((t) => t.tx_type === 'sale')!; expect(sale).toMatchObject({ total_amount_ngn: 50000, amount_paid_ngn: 30000, customer_id: 'c1', product_id: 'p1', quantity: 2 });
    expect(Number(live().find((t) => t.tx_type === 'expense')!.total_amount_ngn)).toBe(15000);
  });
  it('the corrected line can be put on another day while the others keep theirs', async () => {
    seedTogether();
    await replaceFromApp(actor(), rid(), '22222222-2222-4222-8222-222222222222', { kind: 'expense', category: 'Fuel/Diesel', amount_ngn: 5000, method: 'cash', date: '2026-12-12' });
    expect(String(live().find((t) => t.tx_type === 'sale')!.transaction_date)).toContain('2026-12-10'); expect(String(live().find((t) => t.tx_type === 'expense')!.transaction_date)).toContain('2026-12-12');
  });
  it('if taking the old message out fails, the whole new one is taken back: never both, never neither', async () => {
    seedTogether(); (mem as any).rpc = vi.fn(async () => ({ data: 0, error: null }));
    const r = await replaceFromApp(actor(), rid(), '11111111-1111-4111-8111-111111111111', { kind: 'sale', item: 'Lace', quantity: 2, amount_ngn: 45_000, paid_ngn: 30_000, method: 'transfer', customer_name: 'Mama Tunde' });
    expect(r).toMatchObject({ ok: false, code: 'not_editable' }); expect(live().map((t) => Number(t.total_amount_ngn)).sort()).toEqual([5000, 50000]);
  });
  it('a message with three lines keeps their order and carries both others over', async () => {
    seedTogether(); txs().push({ ...txs()[1]!, id: '33333333-3333-4333-8333-333333333333', description: 'Packaging', category: 'Packaging', total_amount_ngn: 1200, amount_paid_ngn: 1200, created_at: '2026-12-10T11:00:00.003Z' });
    await replaceFromApp(actor(), rid(), '22222222-2222-4222-8222-222222222222', { kind: 'expense', category: 'Fuel/Diesel', amount_ngn: 6000, method: 'cash', date: '2026-12-10' });
    expect(live().map((t) => Number(t.total_amount_ngn))).toEqual([50000, 6000, 1200]);
  });
});

describe('what the website may send', () => {
  const ok = (e: unknown) => AppEntrySchema.safeParse(e).success;
  it('good shapes pass; bad amounts, unknown kinds and categories, bad dates and long text do not', () => {
    expect(ok(SALE)).toBe(true); expect(ok({ kind: 'expense', category: 'Food', amount_ngn: 1500, method: 'pos' })).toBe(true); expect(ok({ kind: 'customer_paid', customer_name: 'Ada', amount_ngn: 100, method: 'cash' })).toBe(true);
    for (const bad of [{ ...SALE, amount_ngn: 0 }, { ...SALE, amount_ngn: -5 }, { ...SALE, amount_ngn: 10.5 }, { ...SALE, amount_ngn: 600_000_000 }, { ...SALE, quantity: 0 }, { ...SALE, item: '' }, { ...SALE, item: 'x'.repeat(81) }, { ...SALE, method: 'bitcoin' }, { ...SALE, date: '20-12-2026' },
      { kind: 'expense', category: 'Gambling', amount_ngn: 100, method: 'cash' }, { kind: 'refund', amount_ngn: 100 }, { kind: 'customer_paid', customer_name: 'A', amount_ngn: 100, method: 'cash' }, 'sale', null])
      expect(ok(bad), JSON.stringify(bad)).toBe(false);
  });
  it('extra fields are dropped, so a browser cannot set the source, the status or the business', () => {
    const p = AppEntrySchema.parse({ ...SALE, source_channel: 'whatsapp_text', status: 'confirmed', business_id: 'other' }) as Record<string, unknown>;
    expect(p.source_channel).toBeUndefined(); expect(p.status).toBeUndefined(); expect(p.business_id).toBeUndefined();
  });
  it('the drafts for each kind match what WhatsApp saves for the same words', () => {
    const d = (draftsFor(SALE, null) as { drafts: { tx_type: string; description: string; category: string; quantity: number }[] }).drafts[0]!;
    expect(d).toMatchObject({ tx_type: 'sale', description: '2 × Lace', category: 'Sales', quantity: 2 });
  });
});

describe('the server\'s door', () => {
  const body = { business_id: 'business-one', user_id: 'u1-abcdefgh', request_id: 'door-request-01', entry: SALE };
  const seedOwner = () => { mem.tables.business_users = [{ id: 'u1-abcdefgh', business_id: 'business-one', phone_number: '2348031234567', full_name: 'Joy', role: 'owner', is_active: true, businesses: { id: 'business-one', name: 'Mama Tunde Fabrics', owner_phone: '2348031234567', subscription_tier: 'growth_15k', tx_logged_this_month: 0 } }]; };
  it('no key, a wrong key, or the server has no key set: 401 and nothing happens', async () => {
    seedOwner();
    for (const [k, want] of [[undefined, KEY], ['wrong'.padEnd(24, 'x'), KEY], ['short', KEY], [KEY, undefined], ['', '']] as const) expect((await internalRecord(k, want, body)).status).toBe(401);
    expect(txs()).toHaveLength(0);
  });
  it('a malformed body: 400', async () => { seedOwner(); for (const b of [null, {}, { ...body, entry: { kind: 'sale' } }, { ...body, request_id: 'bad id!' }, { ...body, user_id: '' }]) expect((await internalRecord(KEY, KEY, b)).status).toBe(400); });
  it('a user of another business, an inactive user, or staff on a plan without staff: 403', async () => {
    seedOwner();
    expect((await internalRecord(KEY, KEY, { ...body, business_id: 'business-two' })).status).toBe(403);
    mem.tables.business_users![0]!.role = 'staff'; (mem.tables.business_users![0]!.businesses as { subscription_tier: string }).subscription_tier = 'starter_5k'; expect((await internalRecord(KEY, KEY, body)).status).toBe(403);
    (mem.tables.business_users![0]!.businesses as { subscription_tier: string }).subscription_tier = 'growth_15k'; mem.tables.business_users![0]!.role = 'owner'; mem.tables.business_users![0]!.is_active = false; expect((await internalRecord(KEY, KEY, body)).status).toBe(403);
    expect(txs()).toHaveLength(0);
  });
  it('the owner with the right key: 200 and saved; a refusal is 409 with a message', async () => {
    seedOwner(); const a = await internalRecord(KEY, KEY, body); expect(a.status).toBe(200); expect(a.body).toMatchObject({ ok: true });
    const b = await internalRecord(KEY, KEY, { ...body, request_id: 'door-request-02' }); expect(b.status).toBe(409); expect(b.body).toMatchObject({ ok: false, code: 'repeat' });
  });
  it('the request schema keeps the entry strict', () => { expect(AppRecordRequestSchema.safeParse({ ...body, entry: { ...SALE, amount_ngn: -1 } }).success).toBe(false); });
});


describe('correcting a saved entry', () => {
  const voidCalls: { id: string; reason: string }[] = [];
  let voidResult = 1;
  beforeEach(() => {
    voidCalls.length = 0; voidResult = 1;
    (mem as any).rpc = vi.fn(async (name: string, args: Record<string, any>) => {
      if (name !== 'void_batch') return { data: null, error: { message: 'no' } };
      voidCalls.push({ id: args.p_batch_id, reason: args.p_reason });
      if (voidResult) for (const r of mem.tables.transactions ?? []) if (r.batch_id === args.p_batch_id) r.status = 'undone';
      return { data: voidResult, error: null };
    });
  });
  const saveOld = async (e: AppEntry = SALE, a = actor()) => { await recordFromApp(a, rid(), e); return txs().find((t) => t.status === 'confirmed')!; };

  it('saves the right version, takes the old one out, and does not use up another of the month\'s entries', async () => {
    const old = await saveOld(); const used = spy.charges;
    const r = await replaceFromApp(actor(), rid(), String(old.id), { ...SALE, amount_ngn: 45_000 });
    expect(r).toMatchObject({ ok: true, message: 'Corrected ✅' });
    expect(txs().filter((t) => t.status === 'confirmed')).toHaveLength(1);
    expect(txs().find((t) => t.status === 'confirmed')).toMatchObject({ total_amount_ngn: 45_000, source_channel: 'web_form' });
    expect(txs().find((t) => t.id === old.id)!.status).toBe('undone');
    expect(voidCalls).toHaveLength(1); expect(voidCalls[0]!.id).toBe(old.batch_id);
    expect(spy.charges).toBe(used);                      // a correction is not a new entry
  });
  it('works on a shop that has used all its free entries (a wrong amount can still be fixed)', async () => {
    const old = await saveOld(SALE, actor({ tier: 'free_limited', used: 0 }));
    const full = actor({ tier: 'free_limited', used: 60 });
    expect(await recordFromApp(full, rid(), SALE)).toMatchObject({ ok: false, code: 'quota' });
    expect(await replaceFromApp(full, rid(), String(old.id), { ...SALE, amount_ngn: 40_000 })).toMatchObject({ ok: true });
  });
  it('if the old entry can not be taken out, the new one is taken back: never both, never neither', async () => {
    const old = await saveOld(); voidResult = 0;
    const r = await replaceFromApp(actor(), rid(), String(old.id), { ...SALE, amount_ngn: 45_000 });
    expect(r).toMatchObject({ ok: false, code: 'not_editable' });
    expect(txs().filter((t) => t.status === 'confirmed').map((t) => t.total_amount_ngn)).toEqual([50_000]);
  });
  it('a sale stays a sale: an expense can not replace it', async () => {
    const old = await saveOld();
    expect(await replaceFromApp(actor(), rid(), String(old.id), { kind: 'expense', category: 'Food', amount_ngn: 1000, method: 'cash' })).toMatchObject({ ok: false, code: 'invalid' });
    expect(txs()).toHaveLength(1);
  });
  it('an expense can be corrected too', async () => {
    const old = await saveOld({ kind: 'expense', category: 'Food', amount_ngn: 1500, method: 'cash' });
    expect(await replaceFromApp(actor(), rid(), String(old.id), { kind: 'expense', category: 'Fuel/Diesel', amount_ngn: 15_000, method: 'cash' })).toMatchObject({ ok: true });
    expect(txs().find((t) => t.status === 'confirmed')).toMatchObject({ tx_type: 'expense', total_amount_ngn: 15_000 });
  });
  it('refuses: a staff member, a room-bill entry, a customer payment, an entry saved with others, an old entry, another shop\'s entry, one already replaced', async () => {
    const old = await saveOld(); const id = String(old.id);
    expect(await replaceFromApp(actor({ staff: true }), rid(), id, SALE)).toMatchObject({ ok: false, code: 'not_allowed' });
    old.tab_id = 't1'; expect(await replaceFromApp(actor(), rid(), id, SALE)).toMatchObject({ ok: false, code: 'not_editable' }); old.tab_id = null;
    old.tx_type = 'debt_repayment'; expect(await replaceFromApp(actor(), rid(), id, SALE)).toMatchObject({ ok: false, code: 'not_editable' }); old.tx_type = 'sale';
    txs().push({ ...old, id: 'other-line', tx_type: 'restock' }); expect(await replaceFromApp(actor(), rid(), id, SALE)).toMatchObject({ ok: false, code: 'not_editable', message: expect.stringContaining('stock you bought') }); txs().pop();
    txs().push({ ...old, id: 'other-line', tx_type: 'debt_repayment' }); expect(await replaceFromApp(actor(), rid(), id, SALE)).toMatchObject({ ok: false, code: 'not_editable', message: expect.stringContaining('customer payment') }); txs().pop();
    txs().push({ ...old, id: 'other-line', tab_id: 't9' }); expect(await replaceFromApp(actor(), rid(), id, SALE)).toMatchObject({ ok: false, code: 'not_editable' }); txs().pop();
    old.confirmed_at = new Date(Date.now() - 91 * 86_400_000).toISOString(); expect(await replaceFromApp(actor(), rid(), id, SALE)).toMatchObject({ ok: false, code: 'not_editable' }); old.confirmed_at = new Date().toISOString();
    old.business_id = 'other'; expect(await replaceFromApp(actor(), rid(), id, SALE)).toMatchObject({ ok: false, code: 'not_editable' }); old.business_id = 'b1';
    old.status = 'undone'; expect(await replaceFromApp(actor(), rid(), id, SALE)).toMatchObject({ ok: false, code: 'not_editable' });
    expect(voidCalls).toHaveLength(0);
  });
  it('the same tap twice (same request) corrects once', async () => {
    const old = await saveOld(); const id = rid(); const e = { ...SALE, amount_ngn: 45_000 };
    await replaceFromApp(actor(), id, String(old.id), e);
    expect(await replaceFromApp(actor(), id, String(old.id), e)).toMatchObject({ ok: false });   // the old entry is already gone: nothing more is saved
    expect(txs().filter((t) => t.status === 'confirmed')).toHaveLength(1);
  });
  it('through the server\'s door: the request names the entry to replace', async () => {
    mem.tables.business_users = [{ id: 'u1-abcdefgh', business_id: 'business-one', phone_number: '2348031234567', full_name: 'Joy', role: 'owner', is_active: true, businesses: { id: 'business-one', name: 'Mama Tunde', owner_phone: '2348031234567', subscription_tier: 'growth_15k', tx_logged_this_month: 0 } }];
    const first = await internalRecord(KEY, KEY, { business_id: 'business-one', user_id: 'u1-abcdefgh', request_id: 'door-edit-aaaa1', entry: SALE });
    expect(first.status).toBe(200);
    const oldId = '12345678-1234-4234-8234-123456789abc'; txs()[0]!.id = oldId;
    const r = await internalRecord(KEY, KEY, { business_id: 'business-one', user_id: 'u1-abcdefgh', request_id: 'door-edit-aaaa2', replace_transaction_id: oldId, entry: { ...SALE, amount_ngn: 45_000 } });
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ ok: true, message: 'Corrected ✅' });
    expect((await internalRecord(KEY, KEY, { business_id: 'business-one', user_id: 'u1-abcdefgh', request_id: 'door-edit-aaaa3', replace_transaction_id: 'not-a-uuid', entry: SALE })).status).toBe(400);
  });
});
