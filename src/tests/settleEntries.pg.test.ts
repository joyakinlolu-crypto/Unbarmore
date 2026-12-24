/**
 * Migration 054 (settle_entries) on a REAL PostgreSQL with every migration applied. The unpaid sales are created and confirmed the way production does it
 * (a pending row, then the real confirm_batch), so the customer totals the repair must reverse are the real ones.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const run = pgAvailable() ? describe : describe.skip;
let pg: ScratchPg;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const A = id(1), B = id(2), GHOST = id(10), REAL = id(11), OTHER_GHOST = id(12), PROD = id(30);
const q = (s: string) => pg.sql(s);
let seq = 1000;
const settle = async (biz: string, txs: string[], method = 'cash', note = 'owner said these were paid', apply = false): Promise<any> =>
  JSON.parse(await q(`SELECT settle_entries('${biz}', ARRAY[${txs.map((t) => `'${t}'`).join(',')}]::uuid[], '${method}', '${note}', ${apply})`));
async function sale(total: number, paid: number, customer: string | null, biz = A): Promise<string> {
  const tx = id(++seq), batch = id(++seq);
  await q(`INSERT INTO transactions (id, business_id, batch_id, product_id, customer_id, tx_type, category, description, quantity, unit_price_ngn, total_amount_ngn, amount_paid_ngn, payment_method, status, source_channel, transaction_date)
    VALUES ('${tx}','${biz}','${batch}','${PROD}',${customer ? `'${customer}'` : 'NULL'},'sale','Sales','4 × Cord Lace',4,${total / 4},${total},${paid},'credit','pending_confirm','whatsapp_text', now())`);
  await q(`SELECT confirm_batch('${batch}')`);
  return tx;
}
const tx = async (t: string) => JSON.parse(await q(`SELECT row_to_json(x) FROM (SELECT status, amount_paid_ngn::float AS paid, total_amount_ngn::float AS total, balance_due_ngn::float AS balance, payment_method FROM transactions WHERE id = '${t}') x`));
const cust = async (c: string) => JSON.parse(await q(`SELECT row_to_json(x) FROM (SELECT outstanding_debt_ngn::float AS debt, total_spent_ngn::float AS spent, debt_since IS NULL AS no_since FROM customers WHERE id = '${c}') x`));
const audit = async () => Number(await q(`SELECT count(*) FROM admin_audit WHERE action = 'settle_entries'`));

beforeAll(async () => {
  pg = await startScratchPg();
  await q(`INSERT INTO businesses (id, name, owner_phone) VALUES ('${A}','AsoEwa Fabrics','2348000000001'), ('${B}','Other Shop','2348000000002');
    INSERT INTO products (id, business_id, sku_code, name, cost_price_ngn, selling_price_ngn, stock_qty) VALUES ('${PROD}','${A}','UNB-LCE','Cord Lace', 2000, 3500, 500);
    INSERT INTO customers (id, business_id, name) VALUES ('${GHOST}','${A}','clarification_needed'), ('${REAL}','${A}','Mama Tunde'), ('${OTHER_GHOST}','${B}','Unknown');`);
}, 120_000);
afterAll(async () => { await pg?.stop(); });

run('settle_entries (migration 054, real PostgreSQL)', () => {
  it('a preview changes nothing and says exactly what would happen', async () => {
    const t1 = await sale(14400, 0, GHOST), t2 = await sale(16000, 0, GHOST);
    const before = await cust(GHOST); expect(before.debt).toBe(30400);
    const r = await settle(A, [t1, t2]); expect(r).toMatchObject({ ok: true, applied: false, count: 2, total_settled: 30400, business: 'AsoEwa Fabrics' }); expect(r.entries).toHaveLength(2);
    expect(await cust(GHOST)).toEqual(before); expect(await tx(t1)).toMatchObject({ paid: 0, balance: 14400, payment_method: 'credit' }); expect(await audit()).toBe(0);
  });
  it('applying marks the entries paid in full and takes the same amount off the customer, which ends at zero with no debt date; the audit line is written', async () => {
    const r = await q(`SELECT id FROM transactions WHERE customer_id = '${GHOST}' ORDER BY transaction_date, id`).then((s) => s.split('\n').filter(Boolean));
    const out = await settle(A, r, 'cash', 'AsoEwa said these were paid in cash, 24 Dec', true);
    expect(out).toMatchObject({ ok: true, applied: true, count: 2, total_settled: 30400 });
    for (const t of r) expect(await tx(t)).toMatchObject({ status: 'confirmed', balance: 0, payment_method: 'cash' });
    expect(await tx(r[0]!)).toMatchObject({ paid: 14400, total: 14400 });
    expect(await cust(GHOST)).toMatchObject({ debt: 0, spent: 30400, no_since: true });          // what they bought stays; only what they "owe" goes
    expect(await audit()).toBe(1); expect(await q(`SELECT detail->>'note' FROM admin_audit WHERE action = 'settle_entries'`)).toContain('AsoEwa said');
  });
  it('settling only some entries leaves the rest owed, and the customer keeps the correct remaining debt', async () => {
    const a = await sale(10000, 0, REAL), b = await sale(5000, 0, REAL), c = await sale(8000, 3000, REAL);   // c: 5,000 still owing
    expect((await cust(REAL)).debt).toBe(20000);
    const r = await settle(A, [a, c], 'transfer', 'owner confirmed a and c paid', true); expect(r).toMatchObject({ ok: true, total_settled: 15000 });
    expect(await cust(REAL)).toMatchObject({ debt: 5000, no_since: false }); expect(await tx(b)).toMatchObject({ balance: 5000 }); expect(await tx(c)).toMatchObject({ paid: 8000, payment_method: 'transfer' });
  });
  it('all or nothing: one bad entry (already paid, another shop\'s, undone, not a sale, or unknown) stops everything and names it', async () => {
    const good = await sale(6000, 0, REAL), paidFull = await sale(2000, 2000, REAL), theirs = await sale(4000, 0, OTHER_GHOST, B);
    const debtBefore = (await cust(REAL)).debt;
    for (const bad of [paidFull, theirs, id(999999)]) {
      const r = await settle(A, [good, bad], 'cash', 'a valid note here', true);
      expect(r.ok, bad).toBe(false); expect(r.entries).toEqual([bad]); expect(await tx(good)).toMatchObject({ paid: 0, balance: 6000 }); expect((await cust(REAL)).debt).toBe(debtBefore);
    }
    await q(`UPDATE transactions SET status = 'undone' WHERE id = '${good}'`); expect((await settle(A, [good], 'cash', 'a valid note here', true)).ok).toBe(false);
  });
  it('refuses a missing note, a wrong method, an empty list or an unknown shop, without touching anything', async () => {
    const t = await sale(3000, 0, REAL); const debt = (await cust(REAL)).debt;
    expect((await settle(A, [t], 'cash', '', true)).ok).toBe(false); expect((await settle(A, [t], 'cash', 'ok', true)).ok).toBe(false);
    expect((await settle(A, [t], 'credit', 'a valid note here', true)).ok).toBe(false); expect((await settle(A, [t], 'bitcoin', 'a valid note here', true)).ok).toBe(false);
    expect(JSON.parse(await q(`SELECT settle_entries('${A}', ARRAY[]::uuid[], 'cash', 'a valid note here', true)`)).ok).toBe(false);
    expect((await settle(id(777), [t], 'cash', 'a valid note here', true)).ok).toBe(false);
    expect(await tx(t)).toMatchObject({ paid: 0 }); expect((await cust(REAL)).debt).toBe(debt);
  });
  it('running it twice on the same entries does nothing the second time (they are no longer owing)', async () => {
    const t = await sale(7000, 0, REAL); expect((await settle(A, [t], 'cash', 'a valid note here', true)).ok).toBe(true);
    const debt = (await cust(REAL)).debt; expect((await settle(A, [t], 'cash', 'a valid note here', true)).ok).toBe(false); expect((await cust(REAL)).debt).toBe(debt);
  });
  it('an entry with no customer at all is settled too (nothing to reduce), and the function can not be called by the app or the public', async () => {
    const t = await sale(9000, 0, null); const r = await settle(A, [t], 'pos', 'a valid note here', true); expect(r.ok).toBe(true); expect(await tx(t)).toMatchObject({ balance: 0, payment_method: 'pos' });
    const grants = await q(`SELECT string_agg(grantee, ',') FROM information_schema.routine_privileges WHERE routine_name = 'settle_entries' AND grantee IN ('PUBLIC','anon','authenticated')`);
    expect(grants.trim()).toBe('');
  });
});
