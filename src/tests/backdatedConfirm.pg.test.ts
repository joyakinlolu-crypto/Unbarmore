/**
 * Migration 029 (confirm_batch keeps the LATEST price and last-sold date when an older day is recorded later) on a REAL PostgreSQL with every migration applied.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const run = pgAvailable() ? describe : describe.skip;
let pg: ScratchPg;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const A = id(1), PROD = id(30), CUST = id(100);
const q = (s: string) => pg.sql(s);
let seq = 1000;

/** record one sale for a given day (days back from now), unit price, quantity, then confirm it the production way */
async function sell(daysBack: number, unit: number, qty = 1, opts: { customer?: boolean; paid?: number; product?: string } = {}): Promise<string> {
  const tx = id(++seq), batch = id(++seq), total = unit * qty;
  await q(`INSERT INTO transactions (id, business_id, batch_id, product_id, customer_id, tx_type, category, description, quantity, unit_price_ngn, total_amount_ngn, amount_paid_ngn, payment_method, status, source_channel, transaction_date)
    VALUES ('${tx}','${A}','${batch}','${opts.product ?? PROD}',${opts.customer ? `'${CUST}'` : 'NULL'},'sale','Sales','${qty} × Honey',${qty},${unit},${total},${opts.paid ?? total},'cash','pending_confirm','whatsapp_text', now() - interval '${daysBack} days')`);
  await q(`SELECT confirm_batch('${batch}')`);
  return tx;
}
const product = async () => JSON.parse(await q(`SELECT row_to_json(p) FROM (SELECT selling_price_ngn::float AS price, stock_qty::float AS stock, extract(epoch FROM (now() - last_sold_at)) / 86400 AS days_since FROM products WHERE id = '${PROD}') p`));
const reset = async (price = 7000, soldDaysAgo = 30) => { await q(`UPDATE products SET selling_price_ngn = ${price}, stock_qty = 100, last_sold_at = now() - interval '${soldDaysAgo} days' WHERE id = '${PROD}'; DELETE FROM transactions; UPDATE customers SET total_spent_ngn = 0, outstanding_debt_ngn = 0, debt_since = NULL`); };

beforeAll(async () => {
  pg = await startScratchPg();
  await q(`INSERT INTO businesses (id, name, owner_phone) VALUES ('${A}','Bareeju Farms','2348000000001');
    INSERT INTO products (id, business_id, sku_code, name, cost_price_ngn, selling_price_ngn, stock_qty) VALUES ('${PROD}','${A}','UNB-HNY','Honey', 3500, 7000, 100);
    INSERT INTO customers (id, business_id, name) VALUES ('${CUST}','${A}','Ada');`);
}, 120_000);
afterAll(async () => { await pg?.stop(); });

run('confirm_batch with older days (migration 029, real PostgreSQL)', () => {
  it('an ordinary sale of today still sets the price and the last-sold date, as before', async () => {
    await reset(7000, 30); await sell(0, 7500, 2);
    const p = await product();
    expect(p.price).toBe(7500); expect(p.days_since).toBeLessThan(0.01); expect(p.stock).toBe(98);
  });

  it('a sale from 5 days ago, recorded now, does NOT overwrite today\'s price or push "last sold" back', async () => {
    await reset(7000, 30); await sell(0, 8000);                 // today's sale at 8,000
    await sell(5, 6000);                                         // catch-up: an older sale at 6,000
    const p = await product();
    expect(p.price).toBe(8000); expect(p.days_since).toBeLessThan(0.01);
    expect(p.stock).toBe(98);                                    // stock still falls for both sales
  });

  it('with only older sales on file, the newest of them wins even when recorded out of order', async () => {
    await reset(7000, 30);
    await sell(2, 7200); await sell(6, 5000); await sell(4, 6500);
    expect((await product()).price).toBe(7200);                  // the sale dated 2 days ago is the latest, whatever order they were typed
  });

  it('a product that was only just created (last sold = creation time) still takes the price from its first back-dated sale', async () => {
    await reset(0, 0); await sell(3, 9000);
    expect((await product()).price).toBe(9000);
  });

  it('a sale with no unit price leaves the price alone', async () => {
    await reset(7000, 30);
    const tx = id(++seq), batch = id(++seq);
    await q(`INSERT INTO transactions (id, business_id, batch_id, product_id, tx_type, category, description, quantity, unit_price_ngn, total_amount_ngn, amount_paid_ngn, payment_method, status, source_channel)
      VALUES ('${tx}','${A}','${batch}','${PROD}','sale','Sales','1 × Honey',1,NULL,7000,7000,'cash','pending_confirm','whatsapp_text')`);
    await q(`SELECT confirm_batch('${batch}')`);
    expect((await product()).price).toBe(7000);
  });

  it('customer totals and debt are unaffected by the day (a back-dated credit sale still adds to what the customer owes, dated that day)', async () => {
    await reset(7000, 30); await sell(4, 7000, 3, { customer: true, paid: 10000 });
    const c = JSON.parse(await q(`SELECT row_to_json(c) FROM (SELECT total_spent_ngn::float AS spent, outstanding_debt_ngn::float AS debt, extract(epoch FROM (now() - debt_since)) / 86400 AS debt_days FROM customers WHERE id = '${CUST}') c`));
    expect(c.spent).toBe(21000); expect(c.debt).toBe(11000); expect(Math.round(c.debt_days)).toBe(4);
  });

  it('the day-by-day summary puts the sale on its own day', async () => {
    await reset(7000, 30); await sell(3, 7000, 2); await sell(0, 7000, 1);
    const day = async (back: number) => Number(await q(`SELECT revenue_ngn FROM ledger_summary('${A}', date_trunc('day', now() - interval '${back} days') - interval '1 hour', date_trunc('day', now() - interval '${back} days') + interval '25 hours')`));
    expect(await day(3)).toBeGreaterThanOrEqual(14000);
  });

  it('restocks, undo and the second confirm of the same batch behave as before', async () => {
    await reset(7000, 30);
    const tx = await sell(2, 7000, 2);
    const batch = await q(`SELECT batch_id FROM transactions WHERE id = '${tx}'`);
    expect(Number(await q(`SELECT confirm_batch('${batch}')`))).toBe(0);              // already confirmed: nothing to do
    expect(await q(`SELECT undo_batch('${batch}')`)).toBe('t');
    expect((await product()).stock).toBe(100);
  });
});
