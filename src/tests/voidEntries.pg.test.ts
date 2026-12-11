/** Migration 041 (remove an older entry) on a REAL PostgreSQL with every migration applied. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const run = pgAvailable() ? describe : describe.skip;
let pg: ScratchPg;
const A = '00000000-0000-4000-8000-0000000000e1', B = '00000000-0000-4000-8000-0000000000e2', PROD = '00000000-0000-4000-8000-0000000000e3', CUST = '00000000-0000-4000-8000-0000000000e4', USER = '00000000-0000-4000-8000-0000000000e5';
const q = (s: string) => pg.sql(s);
let seq = 700;
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const num = async (s: string) => Number((await q(s)).trim());
const summary = async () => JSON.parse(await q(`SELECT row_to_json(s) FROM ledger_summary('${A}', now() - interval '200 days', now() + interval '1 day') s`));
const stock = () => num(`SELECT stock_qty FROM products WHERE id = '${PROD}'`);
const cust = async () => JSON.parse(await q(`SELECT row_to_json(c) FROM (SELECT total_spent_ngn::float AS spent, outstanding_debt_ngn::float AS owes FROM customers WHERE id = '${CUST}') c`));
/** Create a pending entry the way the bot does, confirm it, optionally make it older. */
async function entry(type: 'sale' | 'restock' | 'expense' | 'debt_repayment', o: { qty?: number; total: number; paid?: number; customer?: boolean; product?: boolean; ageDays?: number; biz?: string } = { total: 0 }): Promise<string> {
  const tx = uid(++seq), batch = uid(++seq), biz = o.biz ?? A;
  await q(`INSERT INTO transactions (id, business_id, batch_id, customer_id, product_id, tx_type, category, description, quantity, unit_price_ngn, total_amount_ngn, amount_paid_ngn, payment_method, status, source_channel)
    VALUES ('${tx}','${biz}','${batch}',${o.customer ? `'${CUST}'` : 'NULL'},${o.product === false || type === 'expense' || type === 'debt_repayment' ? 'NULL' : `'${PROD}'`},'${type}','General','${type} test',${o.qty ?? 1},${o.total / (o.qty ?? 1)},${o.total},${o.paid ?? o.total},'transfer','pending_confirm','whatsapp_text')`);
  await q(`SELECT confirm_batch('${batch}')`);
  if (o.ageDays) await q(`UPDATE transactions SET confirmed_at = now() - interval '${o.ageDays} days', transaction_date = now() - interval '${o.ageDays} days' WHERE batch_id = '${batch}'`);
  return batch;
}
const voidIt = async (batch: string, biz = A, days = 90) => num(`SELECT void_batch('${biz}','${batch}','${USER}','duplicate',${days})`);

beforeAll(async () => {
  pg = await startScratchPg();
  await q(`INSERT INTO businesses (id, name, owner_phone) VALUES ('${A}','Bareeju Farms','2348000000031'), ('${B}','Other Shop','2348000000032');
    INSERT INTO products (id, business_id, sku_code, name, cost_price_ngn, selling_price_ngn, stock_qty) VALUES ('${PROD}','${A}','UNB-OIL','Palm oil', 2417, 4000, 100);
    INSERT INTO customers (id, business_id, name) VALUES ('${CUST}','${A}','Ada');`);
}, 120_000);
afterAll(async () => { await pg?.stop(); });

run('void_batch: taking an older entry out of the books (migration 041)', () => {
  it('a sale from days ago: stock comes back, the customer\'s totals and debt go down, reports stop counting it, and the row stays as a record', async () => {
    const batch = await entry('sale', { qty: 5, total: 20000, paid: 12000, customer: true, ageDays: 3 });
    expect(await stock()).toBe(95); expect(await cust()).toEqual({ spent: 20000, owes: 8000 });
    const before = await summary();
    expect(await voidIt(batch)).toBe(1);
    expect(await stock()).toBe(100); expect(await cust()).toEqual({ spent: 0, owes: 0 });
    const after = await summary();
    expect(Number(before.revenue_ngn) - Number(after.revenue_ngn)).toBe(20000);
    const row = JSON.parse(await q(`SELECT row_to_json(r) FROM (SELECT status, voided_at IS NOT NULL AS has_time, voided_by_user_id, void_reason FROM transactions WHERE batch_id = '${batch}') r`));
    expect(row).toEqual({ status: 'undone', has_time: true, voided_by_user_id: USER, void_reason: 'duplicate' });
  });
  it('it works on the case from the phone: a sale with no customer and no product ("item") and money still owed', async () => {
    const batch = await entry('sale', { total: 6000000, paid: 500000, product: false, ageDays: 4 });
    const before = await summary();
    expect(await voidIt(batch)).toBe(1);
    expect(Number(before.revenue_ngn) - Number((await summary()).revenue_ngn)).toBe(6000000);
  });
  it('a restock: stock goes back down (never below zero) and the cost price is left alone', async () => {
    await q(`UPDATE products SET stock_qty = 10, cost_price_ngn = 3000 WHERE id = '${PROD}'`);
    const batch = await entry('restock', { qty: 4, total: 12000, ageDays: 5 });
    await q(`UPDATE products SET cost_price_ngn = 3300 WHERE id = '${PROD}'`);          // the owner changed the cost afterwards
    expect(await voidIt(batch)).toBe(1);
    expect(await stock()).toBe(10); expect(await num(`SELECT cost_price_ngn FROM products WHERE id = '${PROD}'`)).toBe(3300);
    const big = await entry('restock', { qty: 50, total: 100000, ageDays: 6 });
    await q(`UPDATE products SET stock_qty = 20 WHERE id = '${PROD}'`);                  // most of it already sold
    await voidIt(big); expect(await stock()).toBe(0);
    await q(`UPDATE products SET stock_qty = 100, cost_price_ngn = 2417 WHERE id = '${PROD}'`);
  });
  it('a customer payment: what the customer owes goes back up', async () => {
    await q(`UPDATE customers SET outstanding_debt_ngn = 10000, total_spent_ngn = 10000 WHERE id = '${CUST}'`);
    const batch = await entry('debt_repayment', { total: 4000, customer: true, ageDays: 2 });
    expect((await cust()).owes).toBe(6000);
    await voidIt(batch); expect((await cust()).owes).toBe(10000);
    await q(`UPDATE customers SET outstanding_debt_ngn = 0, total_spent_ngn = 0 WHERE id = '${CUST}'`);
  });
  it('an expense: just removed from the reports', async () => {
    const batch = await entry('expense', { total: 7500, ageDays: 10 });
    const before = await summary(); await voidIt(batch);
    expect(Number(before.expenses_ngn) - Number((await summary()).expenses_ngn)).toBe(7500);
  });
  it('one saved message with several lines is removed together', async () => {
    const batch = uid(++seq);
    for (const [t, amt] of [['sale', 3000], ['expense', 500]] as const) {
      const tx = uid(++seq);
      await q(`INSERT INTO transactions (id, business_id, batch_id, tx_type, category, description, quantity, unit_price_ngn, total_amount_ngn, amount_paid_ngn, payment_method, status, source_channel) VALUES ('${tx}','${A}','${batch}','${t}','General','line',1,${amt},${amt},${amt},'cash','pending_confirm','whatsapp_text')`);
    }
    await q(`SELECT confirm_batch('${batch}')`);
    expect(await voidIt(batch)).toBe(2);
  });
  it('an entry removed twice is removed once (the second call finds nothing)', async () => {
    const batch = await entry('sale', { qty: 2, total: 8000, ageDays: 1 });
    expect(await voidIt(batch)).toBe(1); expect(await stock()).toBe(100); expect(await voidIt(batch)).toBe(0); expect(await stock()).toBe(100);
  });
  it('older than 90 days is refused (and a shorter limit can be given)', async () => {
    const old = await entry('sale', { qty: 1, total: 4000, ageDays: 120 });
    expect(await voidIt(old)).toBe(0); expect(await stock()).toBe(99);
    const mid = await entry('sale', { qty: 1, total: 4000, ageDays: 40 });
    expect(await voidIt(mid, A, 30)).toBe(0); expect(await voidIt(mid, A, 60)).toBe(1);
    await q(`UPDATE products SET stock_qty = 100 WHERE id = '${PROD}'`);
  });
  it('another shop cannot remove this shop\'s entry, even knowing the batch id', async () => {
    const batch = await entry('sale', { qty: 3, total: 12000, ageDays: 1 });
    expect(await voidIt(batch, B)).toBe(0); expect(await stock()).toBe(97);
    expect(await num(`SELECT count(*) FROM transactions WHERE batch_id = '${batch}' AND status = 'confirmed'`)).toBe(1);
    await voidIt(batch);
  });
  it('a pending (not yet confirmed) entry is not touched', async () => {
    const tx = uid(++seq), batch = uid(++seq);
    await q(`INSERT INTO transactions (id, business_id, batch_id, tx_type, category, description, quantity, unit_price_ngn, total_amount_ngn, amount_paid_ngn, payment_method, status, source_channel) VALUES ('${tx}','${A}','${batch}','expense','General','x',1,1,1,1,'cash','pending_confirm','whatsapp_text')`);
    expect(await voidIt(batch)).toBe(0);
  });
  it('the shop\'s profit after removing a mistake is exactly as if it had never been entered', async () => {
    const base = JSON.stringify(await summary());
    const dup = await entry('sale', { qty: 2, total: 8000, ageDays: 2 });
    expect(JSON.stringify(await summary())).not.toBe(base);
    await voidIt(dup);
    expect(JSON.stringify(await summary())).toBe(base);
  });
  it('removing a bill payment reopens the bill (the link stays, the payment no longer counts)', async () => {
    await q(`INSERT INTO recurring_bills (id, business_id, name, expected_amount_ngn, frequency, next_due_date, anchor_day) VALUES ('${uid(900)}','${A}','Shop rent',600000,'yearly','2027-03-01',1)`);
    await q(`INSERT INTO recurring_occurrences (id, bill_id, business_id, due_date, expected_amount_ngn) VALUES ('${uid(901)}','${uid(900)}','${A}','2027-03-01',600000)`);
    const batch = await entry('expense', { total: 600000, ageDays: 3 });
    await q(`UPDATE transactions SET recurring_occurrence_id = '${uid(901)}' WHERE batch_id = '${batch}'`);
    expect(await num(`SELECT COALESCE(SUM(total_amount_ngn),0) FROM transactions WHERE recurring_occurrence_id = '${uid(901)}' AND status = 'confirmed'`)).toBe(600000);
    await voidIt(batch);
    expect(await num(`SELECT COALESCE(SUM(total_amount_ngn),0) FROM transactions WHERE recurring_occurrence_id = '${uid(901)}' AND status = 'confirmed'`)).toBe(0);
  });
  it('the public database roles cannot call it, and the migration can be run twice', async () => {
    expect((await q(`SELECT has_function_privilege('anon', 'void_batch(uuid, uuid, uuid, text, integer)', 'EXECUTE')`)).trim()).toBe('f');
    await q(fs.readFileSync(new URL('../../supabase/migrations/041_void_entries.sql', import.meta.url), 'utf8'));
  });
});
