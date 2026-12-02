/** The production release file for migration 029 (72_production_release_029.sql): gate, migration, check; refuses and changes nothing on an unexpected database. */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { migrationSql, pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const release = readFileSync(path.resolve('supabase/staging/72_production_release_029.sql'), 'utf8');
const dbs: ScratchPg[] = [];
afterAll(async () => { for (const d of dbs) await d.stop(); });
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** the database as production is before 029: everything up to 028 */
async function before(): Promise<ScratchPg> {
  const files = readdirSync(path.resolve('supabase/migrations')).filter((f) => /^\d{3}_.*\.sql$/.test(f) && !f.startsWith('029')).sort();
  const pg = await startScratchPg({ migrations: files }); dbs.push(pg); return pg;
}
const dbError = async (pg: ScratchPg, sql: string): Promise<string> => { try { await pg.sql(sql); } catch (e) { const err = (e as { stderr?: string }).stderr; if (!err) throw e; return err; } throw new Error('expected the database to refuse'); };
const OK = { migration: '029 backdated sales keep latest', function_present: true, new_rule_installed: true, same_permissions_as_before: true, no_data_changed: true };

describe.skipIf(!pgAvailable())('release file for migration 029', () => {
  it('contains the migration file exactly', () => {
    expect(release).toContain(migrationSql('029_backdated_sales_keep_latest.sql').trim());
    expect(release).toMatch(/RELEASE NOT APPLIED \(nothing was changed\)/);
  });

  it('on the expected database: applies, every check is true, data is untouched, and it is safe to run twice', async () => {
    const pg = await before();
    await pg.sql(`INSERT INTO businesses (id, name, owner_phone) VALUES ('${id(1)}','Shop','2348000000001');
      INSERT INTO products (id, business_id, sku_code, name, cost_price_ngn, selling_price_ngn, stock_qty) VALUES ('${id(30)}','${id(1)}','UNB-HNY','Honey', 3500, 7000, 100)`);
    const state = () => pg.sql(`SELECT (SELECT count(*) FROM transactions) || ',' || (SELECT count(*) FROM products) || ',' || (SELECT selling_price_ngn FROM products)`);
    const was = await state();
    for (let i = 0; i < 2; i++) expect(JSON.parse(await pg.sql(release))).toEqual(OK);
    expect(await state()).toBe(was);
  });

  it('after it, a back-dated sale no longer drags the price back (and before it, it did)', async () => {
    const pg = await before();
    await pg.sql(`INSERT INTO businesses (id, name, owner_phone) VALUES ('${id(1)}','Shop','2348000000001');
      INSERT INTO products (id, business_id, sku_code, name, cost_price_ngn, selling_price_ngn, stock_qty, last_sold_at) VALUES ('${id(30)}','${id(1)}','UNB-HNY','Honey', 3500, 7000, 100, now() - interval '30 days')`);
    const sell = async (n: number, back: number, unit: number) => {
      await pg.sql(`INSERT INTO transactions (id, business_id, batch_id, product_id, tx_type, category, description, quantity, unit_price_ngn, total_amount_ngn, amount_paid_ngn, payment_method, status, source_channel, transaction_date)
        VALUES ('${id(100 + n)}','${id(1)}','${id(200 + n)}','${id(30)}','sale','Sales','1 × Honey',1,${unit},${unit},${unit},'cash','pending_confirm','whatsapp_text', now() - interval '${back} days'); SELECT confirm_batch('${id(200 + n)}')`);
    };
    const price = () => pg.sql(`SELECT selling_price_ngn::int FROM products WHERE id = '${id(30)}'`);
    await sell(1, 0, 8000); await sell(2, 5, 6000);
    expect(await price()).toBe('6000');                                         // the old behaviour: the older sale overwrote today's price
    await pg.sql(release);
    await sell(3, 0, 9000); await sell(4, 5, 5000);
    expect(await price()).toBe('9000');                                         // the new rule
  });

  it('pasted with Windows line endings it still applies', async () => {
    const pg = await before();
    expect(JSON.parse(await pg.sql(release.replace(/\n/g, '\r\n'))).new_rule_installed).toBe(true);
  });

  it.each([
    ['a column the function needs is missing', `ALTER TABLE products RENAME COLUMN last_sold_at TO sold_at`, /products\.last_sold_at is missing/],
    ['confirm_batch was changed by somebody else', `CREATE OR REPLACE FUNCTION confirm_batch(p_batch_id UUID) RETURNS INT LANGUAGE sql AS $$ SELECT 0 $$`, /not the version this release was written for/],
    ['confirm_batch has another signature', `DROP FUNCTION confirm_batch(UUID); CREATE FUNCTION confirm_batch(p_batch_id UUID, extra int) RETURNS INT LANGUAGE sql AS $$ SELECT 0 $$`, /unexpected signature/],
    ['confirm_batch is missing', `DROP FUNCTION confirm_batch(UUID)`, /found 0/],
  ])('REFUSES and changes nothing when %s', async (_n, tamper, message) => {
    const pg = await before(); await pg.sql(tamper);
    const bodyBefore = await pg.sql(`SELECT md5(string_agg(prosrc, '|' ORDER BY oid)) FROM pg_proc WHERE proname = 'confirm_batch'`);
    const said = await dbError(pg, release);
    expect(said).toMatch(/^ERROR:\s+RELEASE NOT APPLIED \(nothing was changed\)/m); expect(said).toMatch(message);
    expect(await pg.sql(`SELECT md5(string_agg(prosrc, '|' ORDER BY oid)) FROM pg_proc WHERE proname = 'confirm_batch'`)).toBe(bodyBefore);
  });
});
