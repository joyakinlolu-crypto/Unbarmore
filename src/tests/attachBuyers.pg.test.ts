/**
 * Migration 028 (attach_sale_buyers) on a REAL PostgreSQL with every migration applied. The sale is created and confirmed the way production does it
 * (a pending row, then the real confirm_batch), so the customer totals the function must keep in step are the real ones.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrationSql, pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const run = pgAvailable() ? describe : describe.skip;
let pg: ScratchPg;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const A = id(1), B = id(2), PROD = id(30);
const cust = (n: number) => id(100 + n);                       // customers of business A
const OTHER_CUST = id(200);                                    // a customer of business B
const q = (s: string) => pg.sql(s);
const att = async (biz: string, tx: string, parts: unknown): Promise<any> => JSON.parse(await q(`SELECT attach_sale_buyers('${biz}','${tx}','${JSON.stringify(parts)}'::jsonb)`));
const part = (c: number | string, quantity: number) => ({ customer_id: typeof c === 'number' ? cust(c) : c, quantity });
let seq = 1000;

/** a confirmed, unnamed sale, created the production way */
async function sale(opts: { qty?: number; unit?: number; total?: number; paid?: number; status?: 'confirmed' | 'pending_confirm'; type?: string; desc?: string; biz?: string } = {}): Promise<{ tx: string; batch: string }> {
  const qty = opts.qty ?? 5, unit = opts.unit ?? 7000, total = opts.total ?? qty * unit, paid = opts.paid ?? total;
  const tx = id(++seq), batch = id(++seq);
  await q(`INSERT INTO transactions (id, business_id, batch_id, product_id, tx_type, category, description, quantity, unit_price_ngn, total_amount_ngn, amount_paid_ngn, payment_method, status, source_channel)
    VALUES ('${tx}','${opts.biz ?? A}','${batch}','${PROD}','${opts.type ?? 'sale'}','Sales','${opts.desc ?? `${qty} × Honey (250ml bottle)`}',${qty},${unit},${total},${paid},'cash','pending_confirm','whatsapp_text')`);
  if ((opts.status ?? 'confirmed') === 'confirmed') await q(`SELECT confirm_batch('${batch}')`);
  return { tx, batch };
}
const row = async (tx: string) => JSON.parse(await q(`SELECT row_to_json(t) FROM (SELECT id, customer_id, quantity::float AS quantity, total_amount_ngn::float AS total, amount_paid_ngn::float AS paid, description, status, batch_id, unit_price_ngn::float AS unit_price, unit_cost_ngn::float AS unit_cost, balance_due_ngn::float AS balance FROM transactions WHERE id = '${tx}') t`));
const batchRows = async (batch: string) => JSON.parse(await q(`SELECT coalesce(json_agg(t ORDER BY t.total DESC), '[]') FROM (SELECT id, customer_id, quantity::float AS quantity, total_amount_ngn::float AS total, amount_paid_ngn::float AS paid, status FROM transactions WHERE batch_id = '${batch}') t`));
const customer = async (n: number) => JSON.parse(await q(`SELECT row_to_json(c) FROM (SELECT total_spent_ngn::float AS spent, outstanding_debt_ngn::float AS debt, debt_since IS NOT NULL AS has_debt_since FROM customers WHERE id = '${cust(n)}') c`));
const stock = async () => Number(await q(`SELECT stock_qty FROM products WHERE id = '${PROD}'`));
const resetBooks = async () => { await q(`UPDATE customers SET total_spent_ngn = 0, outstanding_debt_ngn = 0, debt_since = NULL; UPDATE products SET stock_qty = 100 WHERE id = '${PROD}'`); };

beforeAll(async () => {
  pg = await startScratchPg();
  await q(`INSERT INTO businesses (id, name, owner_phone) VALUES ('${A}','Bareeju Farms','2348000000001'), ('${B}','Other Shop','2348000000002');
    INSERT INTO products (id, business_id, sku_code, name, cost_price_ngn, selling_price_ngn, stock_qty) VALUES ('${PROD}','${A}','UNB-HNY','Honey (250ml bottle)', 3500, 7000, 100);
    INSERT INTO customers (id, business_id, name) SELECT ('00000000-0000-4000-8000-' || lpad((100 + n)::text, 12, '0'))::uuid, '${A}', 'Customer ' || n FROM generate_series(1, 12) n;
    INSERT INTO customers (id, business_id, name) VALUES ('${OTHER_CUST}', '${B}', 'Someone Else');`);
}, 120_000);
afterAll(async () => { await pg?.stop(); });

run('attach_sale_buyers (migration 028, real PostgreSQL)', () => {
  it('one buyer: the sale gets the customer, and their total and debt follow exactly as confirm_batch would have done', async () => {
    await resetBooks(); const { tx } = await sale();
    const stockBefore = await stock();
    const r = await att(A, tx, [part(1, 5)]);
    expect(r.ok).toBe(true); expect(r.rows).toHaveLength(1);
    expect(await row(tx)).toMatchObject({ customer_id: cust(1), quantity: 5, total: 35000, paid: 35000, description: '5 × Honey (250ml bottle)', status: 'confirmed' });
    expect(await customer(1)).toEqual({ spent: 35000, debt: 0, has_debt_since: false });
    expect(await stock()).toBe(stockBefore);                                   // naming a buyer never moves stock again
  });

  it('the owner\'s case: 5 bottles at ₦7,000 split 3 / 2 between two buyers', async () => {
    await resetBooks(); const { tx, batch } = await sale();
    const revenue = async () => Number(await q(`SELECT revenue_ngn FROM ledger_summary('${A}', now() - interval '1 day', now() + interval '1 day')`));
    const revenueBefore = await revenue();
    const r = await att(A, tx, [part(1, 3), part(2, 2)]);
    expect(r.ok).toBe(true);
    const rows = await batchRows(batch);
    expect(rows).toHaveLength(2);
    expect(rows.map((x: any) => [x.customer_id, x.quantity, x.total, x.paid])).toEqual([[cust(1), 3, 21000, 21000], [cust(2), 2, 14000, 14000]]);
    expect(rows.every((x: any) => x.status === 'confirmed')).toBe(true);
    expect((await row(tx)).description).toBe('3 × Honey (250ml bottle)');
    const copy = rows.find((x: any) => x.id !== tx); expect((await row(copy.id)).description).toBe('2 × Honey (250ml bottle)');
    expect((await row(copy.id))).toMatchObject({ batch_id: batch, unit_price: 7000, unit_cost: 3500 });   // copied from the original, incl. the cost used for profit
    expect(await customer(1)).toMatchObject({ spent: 21000, debt: 0 }); expect(await customer(2)).toMatchObject({ spent: 14000, debt: 0 });
    // the books as a whole are unchanged: same revenue, same stock
    expect(await revenue()).toBe(revenueBefore);                                // same revenue as before the names were added
    expect(await stock()).toBe(95);
  });

  it('the parts always add up to EXACTLY the original (cents included, last part takes the remainder)', async () => {
    await resetBooks();
    const a = await sale({ qty: 5, total: 35001, paid: 35001 }); await att(A, a.tx, [part(1, 3), part(2, 2)]);
    expect((await batchRows(a.batch)).map((x: any) => x.total)).toEqual([21000.6, 14000.4]);
    const b = await sale({ qty: 3, total: 10000, paid: 10000 }); await att(A, b.tx, [part(3, 1), part(4, 1), part(5, 1)]);
    const sums = JSON.parse(await q(`SELECT row_to_json(s) FROM (SELECT sum(total_amount_ngn) AS t, sum(amount_paid_ngn) AS p FROM transactions WHERE batch_id = '${b.batch}') s`));
    expect([Number(sums.t), Number(sums.p)]).toEqual([10000, 10000]);
    expect((await batchRows(b.batch)).map((x: any) => x.total).sort()).toEqual([3333.33, 3333.33, 3333.34]);
  });

  it('a part-paid sale: each buyer\'s debt is their share of the balance (what confirm_batch would have added), and debt_since is set', async () => {
    await resetBooks(); const { tx, batch } = await sale({ qty: 5, total: 35000, paid: 20000 });
    await att(A, tx, [part(1, 3), part(2, 2)]);
    expect((await batchRows(batch)).map((x: any) => [x.total, x.paid])).toEqual([[21000, 12000], [14000, 8000]]);
    expect(await customer(1)).toEqual({ spent: 21000, debt: 9000, has_debt_since: true });
    expect(await customer(2)).toEqual({ spent: 14000, debt: 6000, has_debt_since: true });
  });

  it('property: for 60 random splits the parts add up exactly to the original and each customer\'s total equals their parts', async () => {
    await resetBooks(); const batches: string[] = [];
    for (let i = 0; i < 60; i++) {
      const qty = 2 + Math.floor(Math.random() * 12), total = Math.round((100 + Math.random() * 90000) * 100) / 100, paid = Math.round(total * Math.random() * 100) / 100;
      const { tx, batch } = await sale({ qty, total, paid, unit: Math.round(total / qty) }); batches.push(batch);
      const k = 2 + Math.floor(Math.random() * Math.min(4, qty - 1)); const cuts = [...new Set(Array.from({ length: k - 1 }, () => 1 + Math.floor(Math.random() * (qty - 1))))].sort((a, b) => a - b);
      const sizes = [...cuts, qty].map((c, j) => c - (cuts[j - 1] ?? 0)); const parts = sizes.map((s, j) => part(((i + j) % 12) + 1, s));
      const r = await att(A, tx, parts); expect(r.ok, JSON.stringify(parts)).toBe(true);
      const s = JSON.parse(await q(`SELECT row_to_json(s) FROM (SELECT sum(total_amount_ngn)::float AS t, sum(amount_paid_ngn)::float AS p, sum(quantity)::float AS q FROM transactions WHERE batch_id = '${batch}') s`));
      expect([s.t, s.p, s.q]).toEqual([total, paid, qty]);
    }
    const spent = Number(await q(`SELECT sum(total_spent_ngn) FROM customers WHERE business_id = '${A}'`));
    const allTotals = Number(await q(`SELECT sum(total_amount_ngn) FROM transactions WHERE batch_id IN (${batches.map((b) => `'${b}'`).join(',')})`));
    expect(spent).toBeCloseTo(allTotals, 2);
  }, 120_000);

  it('Undo (within 5 minutes) still works on a split sale and puts every customer total and the stock back', async () => {
    await resetBooks(); const { tx, batch } = await sale(); await att(A, tx, [part(1, 3), part(2, 2)]);
    expect(await q(`SELECT undo_batch('${batch}')`)).toBe('t');
    expect((await batchRows(batch)).every((x: any) => x.status === 'undone')).toBe(true);
    expect(await customer(1)).toMatchObject({ spent: 0, debt: 0 }); expect(await customer(2)).toMatchObject({ spent: 0, debt: 0 });
    expect(await stock()).toBe(100);
  });

  it.each([
    ['an unknown sale', async () => ({ biz: A, tx: id(9999), parts: [part(1, 5)] }), 'not_found'],
    ['another business\'s sale', async () => { const s = await sale(); return { biz: B, tx: s.tx, parts: [part(OTHER_CUST, 5)] }; }, 'not_found'],
    ['a sale that is still pending', async () => { const s = await sale({ status: 'pending_confirm' }); return { biz: A, tx: s.tx, parts: [part(1, 5)] }; }, 'not_confirmed'],
    ['an expense', async () => { const s = await sale({ type: 'expense' }); return { biz: A, tx: s.tx, parts: [part(1, 5)] }; }, 'not_a_sale'],
    ['quantities that do not add up', async () => { const s = await sale(); return { biz: A, tx: s.tx, parts: [part(1, 3), part(2, 3)] }; }, 'quantity_mismatch'],
    ['quantities that fall short', async () => { const s = await sale(); return { biz: A, tx: s.tx, parts: [part(1, 2), part(2, 2)] }; }, 'quantity_mismatch'],
    ['a customer of another business', async () => { const s = await sale(); return { biz: A, tx: s.tx, parts: [part(1, 3), part(OTHER_CUST, 2)] }; }, 'customer_not_found'],
    ['a customer that does not exist', async () => { const s = await sale(); return { biz: A, tx: s.tx, parts: [part(id(777), 5)] }; }, 'customer_not_found'],
    ['no parts', async () => { const s = await sale(); return { biz: A, tx: s.tx, parts: [] }; }, 'bad_parts'],
    ['11 parts', async () => { const s = await sale({ qty: 11 }); return { biz: A, tx: s.tx, parts: Array.from({ length: 11 }, (_, i) => part((i % 12) + 1, 1)) }; }, 'bad_parts'],
    ['a zero or negative quantity', async () => { const s = await sale(); return { biz: A, tx: s.tx, parts: [part(1, 6), part(2, -1)] }; }, 'bad_parts'],
    ['parts that are not a list', async () => { const s = await sale(); return { biz: A, tx: s.tx, parts: { customer_id: cust(1), quantity: 5 } }; }, 'bad_parts'],
  ])('refuses %s and changes nothing', async (_n, setup, reason) => {
    await resetBooks(); const { biz, tx, parts } = await setup();
    const snap = () => q(`SELECT (SELECT count(*) FROM transactions)::text || '|' || (SELECT coalesce(sum(total_spent_ngn), 0) FROM customers)::text || '|' || (SELECT coalesce(sum(outstanding_debt_ngn), 0) FROM customers)::text`);
    const before = await snap(); const r = await att(biz, tx, parts);
    expect(r).toEqual({ ok: false, reason }); expect(await snap()).toBe(before);
  });

  it('refuses a sale that already has a buyer (no silent overwrite), even when asked twice', async () => {
    await resetBooks(); const { tx } = await sale();
    expect((await att(A, tx, [part(1, 5)])).ok).toBe(true);
    expect(await att(A, tx, [part(2, 5)])).toEqual({ ok: false, reason: 'already_named' });
    expect(await att(A, tx, [part(1, 5)])).toEqual({ ok: false, reason: 'already_named' });
    expect(await customer(1)).toMatchObject({ spent: 35000 }); expect(await customer(2)).toMatchObject({ spent: 0 });
  });

  it('the same customer named twice is added up (3 + 2 = one buyer for 5)', async () => {
    await resetBooks(); const { tx, batch } = await sale();
    expect((await att(A, tx, [part(1, 3), part(1, 2)])).ok).toBe(true);
    expect(await batchRows(batch)).toHaveLength(1); expect(await customer(1)).toMatchObject({ spent: 35000 });
  });

  it('8 simultaneous attempts on the same sale: exactly one wins and nobody is counted twice', async () => {
    await resetBooks(); const { tx } = await sale();
    const out = await pg.parallel(Array.from({ length: 8 }, (_, i) => `SELECT attach_sale_buyers('${A}','${tx}','${JSON.stringify([part(i + 1, 5)])}'::jsonb)`));
    expect(out.every((o) => o.ok)).toBe(true);
    const results = out.map((o) => JSON.parse(o.out)); expect(results.filter((r) => r.ok)).toHaveLength(1); expect(results.filter((r) => r.reason === 'already_named')).toHaveLength(7);
    expect(Number(await q(`SELECT sum(total_spent_ngn) FROM customers WHERE business_id = '${A}'`))).toBe(35000);
  });

  it('a column added to transactions later is copied to the split parts too (no hard-coded column list to forget)', async () => {
    await resetBooks(); await q(`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS zz_note TEXT`);
    const { tx, batch } = await sale(); await q(`UPDATE transactions SET zz_note = 'keep me' WHERE id = '${tx}'`);
    await att(A, tx, [part(1, 3), part(2, 2)]);
    expect(await q(`SELECT string_agg(zz_note, ',') FROM transactions WHERE batch_id = '${batch}'`)).toBe('keep me,keep me');
    await q(`ALTER TABLE transactions DROP COLUMN zz_note`);
  });

  it('bank-alert details stay with the original row only (a copy must not claim the same transfer twice)', async () => {
    await resetBooks(); const { tx, batch } = await sale(); await q(`UPDATE transactions SET bank_session_id = 'SESSION-1', receipt_pdf_url = 'r.pdf' WHERE id = '${tx}'`);
    await att(A, tx, [part(1, 3), part(2, 2)]);
    expect(await q(`SELECT count(*) FROM transactions WHERE batch_id = '${batch}' AND bank_session_id IS NOT NULL`)).toBe('1');
    expect(await q(`SELECT count(*) FROM transactions WHERE batch_id = '${batch}' AND receipt_pdf_url IS NOT NULL`)).toBe('1');
  });

  it('is closed to the public API roles, runs twice without harm, and can be rolled back and re-applied', async () => {
    expect(await q(`SELECT count(*) FROM pg_proc p WHERE proname = 'attach_sale_buyers' AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('public', p.oid, 'EXECUTE'))`)).toBe('0');
    expect(await q(`SELECT has_function_privilege('service_role', 'attach_sale_buyers(uuid,uuid,jsonb)', 'EXECUTE')`)).toBe('t');
    const priv = readFileSync(path.resolve('supabase/tests/021_privileges_test.sql'), 'utf8').split('\n').filter((l) => !l.startsWith('\\echo')).join('\n');
    await q(priv);
    await q(migrationSql('028_attach_sale_buyers.sql'));                                     // again
    await q(`DROP FUNCTION attach_sale_buyers(UUID, UUID, JSONB)`);                            // the documented rollback
    expect(await q(`SELECT count(*) FROM pg_proc WHERE proname = 'attach_sale_buyers'`)).toBe('0');
    await q(migrationSql('028_attach_sale_buyers.sql'));                                     // and back
    await resetBooks(); const { tx } = await sale(); expect((await att(A, tx, [part(1, 5)])).ok).toBe(true);
  });
});
