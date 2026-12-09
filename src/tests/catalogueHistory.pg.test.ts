/** Catalogue import and past sales, on a REAL PostgreSQL with every migration applied: changing a product's cost or price must not rewrite what earlier sales were costed at. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const run = pgAvailable() ? describe : describe.skip;
let pg: ScratchPg;
const A = '00000000-0000-4000-8000-0000000000a1', PROD = '00000000-0000-4000-8000-0000000000b1';
const q = (s: string) => pg.sql(s);
let seq = 100;
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
async function sell(unitCost: string): Promise<string> {
  const tx = uid(++seq), batch = uid(++seq);
  await q(`INSERT INTO transactions (id, business_id, batch_id, product_id, tx_type, category, description, quantity, unit_price_ngn, total_amount_ngn, amount_paid_ngn, payment_method, status, source_channel)
    VALUES ('${tx}','${A}','${batch}','${PROD}','sale','Sales','1 × Lace',1,20000,20000,20000,'cash','pending_confirm','whatsapp_text')`);
  await q(`SELECT confirm_batch('${batch}')`);
  if (unitCost === 'NULL') await q(`UPDATE transactions SET unit_cost_ngn = NULL WHERE id = '${tx}'`);
  return tx;
}
const cost = async (tx: string) => (await q(`SELECT COALESCE(unit_cost_ngn::text, 'none') FROM transactions WHERE id = '${tx}'`)).trim();

beforeAll(async () => {
  pg = await startScratchPg();
  await q(`INSERT INTO businesses (id, name, owner_phone) VALUES ('${A}','Bareeju Farms','2348000000005');
    INSERT INTO products (id, business_id, sku_code, name, cost_price_ngn, selling_price_ngn, stock_qty) VALUES ('${PROD}','${A}','UNB-LCE','Lace', 9000, 20000, 10);`);
}, 120_000);
afterAll(async () => { await pg?.stop(); });

run('changing a product from the catalogue import', () => {
  it('a sale that already has its cost keeps it when the cost and price are later changed (the exact update the import makes)', async () => {
    const tx = await sell('keep');
    expect(await cost(tx)).toMatch(/^9000/);
    await q(`UPDATE products SET cost_price_ngn = 12000, previous_cost_price_ngn = 9000, selling_price_ngn = 28000, updated_at = now() WHERE id = '${PROD}'`);
    expect(await cost(tx)).toMatch(/^9000/);                     // history is not rewritten
  });
  it('changing only the selling price never touches any sale cost', async () => {
    const tx = await sell('keep');
    const before = await cost(tx);
    await q(`UPDATE products SET selling_price_ngn = 31000 WHERE id = '${PROD}'`);
    expect(await cost(tx)).toBe(before);
  });
  it('the import never writes stock, so stock after the update is what the sales left (10 - 2 = 8)', async () => {
    expect(Number(await q(`SELECT stock_qty FROM products WHERE id = '${PROD}'`))).toBe(8);
  });
  it('a sale that had NO cost on file is filled with the new cost: the same long-standing rule that completes profit when a cost is added (stated in the review as "past sales with no cost will use this")', async () => {
    await q(`UPDATE products SET cost_price_ngn = 0 WHERE id = '${PROD}'`);
    const tx = await sell('NULL');
    expect(await cost(tx)).toBe('none');
    await q(`UPDATE products SET cost_price_ngn = 12500, previous_cost_price_ngn = NULL WHERE id = '${PROD}'`);
    expect(await cost(tx)).toMatch(/^12500/);
  });
});
