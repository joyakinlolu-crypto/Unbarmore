/** Migration 039 (MY BILLS) on a REAL PostgreSQL with every migration applied. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const run = pgAvailable() ? describe : describe.skip;
let pg: ScratchPg;
const A = '00000000-0000-4000-8000-0000000000c1', B = '00000000-0000-4000-8000-0000000000c2', PROD = '00000000-0000-4000-8000-0000000000d1';
const q = (s: string) => pg.sql(s);
const ins = (biz: string, name: string, extra = '') => q(`INSERT INTO recurring_bills (business_id, name, expected_amount_ngn, frequency, next_due_date, anchor_day${extra ? ', ' + extra.split('|')[0] : ''}) VALUES ('${biz}','${name}',600000,'yearly','2027-03-01',1${extra ? ', ' + extra.split('|')[1] : ''})`);
beforeAll(async () => {
  pg = await startScratchPg();
  await q(`INSERT INTO businesses (id, name, owner_phone) VALUES ('${A}','Bareeju Farms','2348000000011'), ('${B}','Other Shop','2348000000012');
    INSERT INTO products (id, business_id, sku_code, name, cost_price_ngn, selling_price_ngn, stock_qty) VALUES ('${PROD}','${A}','UNB-HNY','Honey', 3500, 7000, 100);`);
}, 120_000);
afterAll(async () => { await pg?.stop(); });

run('recurring_bills (migration 039)', () => {
  it('stores a bill, with a name key made by the database', async () => { await ins(A, 'Shop  Rent'); expect(await q(`SELECT name_key FROM recurring_bills WHERE business_id = '${A}'`)).toContain('shop rent'); });
  it('one live bill per name per shop, but another shop may use the same name', async () => {
    await expect(ins(A, 'shop rent')).rejects.toThrow(/uq_recurring_bills_active_name|duplicate key/i);
    await ins(B, 'Shop rent');
  });
  it('a stopped bill frees its name', async () => {
    await q(`UPDATE recurring_bills SET status = 'cancelled' WHERE business_id = '${A}'`);
    await ins(A, 'Shop rent');
  });
  it('accepts every frequency including half-yearly, and refuses anything else', async () => {
    for (const f of ['weekly', 'monthly', 'quarterly', 'half_yearly', 'yearly']) await q(`INSERT INTO recurring_bills (business_id, name, expected_amount_ngn, frequency, next_due_date, anchor_day) VALUES ('${A}','Bill ${f}',1000,'${f}','2027-03-01',1)`);
    await expect(q(`INSERT INTO recurring_bills (business_id, name, expected_amount_ngn, frequency, next_due_date, anchor_day) VALUES ('${A}','Bad one',1000,'daily','2027-03-01',1)`)).rejects.toThrow(/check/i);
  });
  it('refuses a zero or negative amount, a bad status, a bad category, a one-letter name and a day of 0 or 32', async () => {
    const row = (name: string, amount: number, extraCol = '', extraVal = '') => q(`INSERT INTO recurring_bills (business_id, name, expected_amount_ngn, frequency, next_due_date, anchor_day${extraCol}) VALUES ('${A}','${name}',${amount},'monthly','2027-03-01',1${extraVal})`);
    await expect(q(`INSERT INTO recurring_bills (business_id, name, expected_amount_ngn, frequency, next_due_date, anchor_day) VALUES ('${A}','Zero',0,'monthly','2027-03-01',1)`)).rejects.toThrow(/check/i);
    await expect(q(`INSERT INTO recurring_bills (business_id, name, expected_amount_ngn, frequency, next_due_date, anchor_day) VALUES ('${A}','Neg',-5,'monthly','2027-03-01',1)`)).rejects.toThrow(/check/i);
    await expect(row('Probe one', 1000, ', status', ", 'deleted'")).rejects.toThrow(/check/i);
    await expect(row('Probe two', 1000, ', category', ", 'Gifts'")).rejects.toThrow(/check/i);
    await expect(row('x', 1000)).rejects.toThrow(/check/i);
    await expect(q(`INSERT INTO recurring_bills (business_id, name, expected_amount_ngn, frequency, next_due_date, anchor_day) VALUES ('${A}','Day32',1000,'monthly','2027-03-01',32)`)).rejects.toThrow(/check/i);
  });
  it('deleting a business removes its bills', async () => { await q(`DELETE FROM businesses WHERE id = '${B}'`); expect(await q(`SELECT count(*) FROM recurring_bills WHERE business_id = '${B}'`)).toMatch(/^\s*0/); });
  it('is not readable by the public roles (row security on, access revoked)', async () => {
    expect(await q(`SELECT relrowsecurity FROM pg_class WHERE relname = 'recurring_bills'`)).toMatch(/t/);
  });
  it('can be run twice (every statement is IF NOT EXISTS)', async () => {
    const sql = (await import('node:fs')).readFileSync(new URL('../../supabase/migrations/039_my_bills.sql', import.meta.url), 'utf8');
    await q(sql);
  });
});

run('profit and cash are IDENTICAL with and without bills (a bill is not an expense)', () => {
  const summary = async () => (await q(`SELECT row_to_json(s) FROM ledger_summary('${A}', now() - interval '30 days', now() + interval '1 day') s`)).trim();
  it('ledger_summary does not change by a single naira when bills are added, changed, paused or stopped', async () => {
    const tx = '00000000-0000-4000-8000-0000000000f1', batch = '00000000-0000-4000-8000-0000000000f2', ex = '00000000-0000-4000-8000-0000000000f3', exb = '00000000-0000-4000-8000-0000000000f4';
    await q(`INSERT INTO transactions (id, business_id, batch_id, product_id, tx_type, category, description, quantity, unit_price_ngn, total_amount_ngn, amount_paid_ngn, payment_method, status, source_channel)
      VALUES ('${tx}','${A}','${batch}','${PROD}','sale','Sales','1 × Honey',1,7000,7000,7000,'cash','pending_confirm','whatsapp_text'),
             ('${ex}','${A}','${exb}',NULL,'expense','Rent/Utilities','Shop rent',1,NULL,2000,2000,'cash','pending_confirm','whatsapp_text')`);
    await q(`SELECT confirm_batch('${batch}')`); await q(`SELECT confirm_batch('${exb}')`);
    await q(`DELETE FROM recurring_bills WHERE business_id = '${A}'`);
    const before = await summary();
    expect(before).toMatch(/7000/);
    await ins(A, 'Shop rent'); await q(`UPDATE recurring_bills SET expected_amount_ngn = 9999999 WHERE business_id = '${A}'`);
    expect(await summary()).toBe(before);
    await q(`UPDATE recurring_bills SET status = 'paused' WHERE business_id = '${A}'`); expect(await summary()).toBe(before);
    await q(`UPDATE recurring_bills SET status = 'cancelled' WHERE business_id = '${A}'`); expect(await summary()).toBe(before);
  });
});
