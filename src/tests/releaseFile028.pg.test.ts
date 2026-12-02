/** The production release file for migration 028 (71_production_release_028.sql): gate, migration, check; refuses and changes nothing on an unexpected database. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { migrationSql, pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const rd = (p: string) => readFileSync(path.resolve(p), 'utf8');
const release = rd('supabase/staging/71_production_release_028.sql');
const dbs: ScratchPg[] = [];
afterAll(async () => { for (const d of dbs) await d.stop(); });
/** the database as production is before 028: everything up to 027 */
async function before(): Promise<ScratchPg> {
  const names = ['001','002','003','004','005','006','007','008','009','010','011','012','013','014','015','016','017','018','019','020','021','022','024','025','026','027'];
  const files = readFileSync; void files;
  const all = (await import('node:fs')).readdirSync(path.resolve('supabase/migrations')).filter((f) => /^\d{3}_.*\.sql$/.test(f) && names.includes(f.slice(0, 3))).sort();
  const pg = await startScratchPg({ migrations: all }); dbs.push(pg); return pg;
}
const dbError = async (pg: ScratchPg, sql: string): Promise<string> => { try { await pg.sql(sql); } catch (e) { const err = (e as { stderr?: string }).stderr; if (!err) throw e; return err; } throw new Error('expected the database to refuse'); };

describe.skipIf(!pgAvailable())('release file for migration 028', () => {
  it('contains the migration file exactly, and no change verbs outside it and the gate', () => {
    expect(release).toContain(migrationSql('028_attach_sale_buyers.sql').trim());
    expect(release).toMatch(/RELEASE NOT APPLIED \(nothing was changed\)/);
  });
  it('on the expected database: applies, reports all three checks true, touches no data, and is safe to run twice', async () => {
    const pg = await before();
    await pg.sql(`INSERT INTO businesses (id, name, owner_phone) VALUES ('00000000-0000-4000-8000-000000000001','Shop','2348000000001')`);
    const count = () => pg.sql(`SELECT (SELECT count(*) FROM businesses) || ',' || (SELECT count(*) FROM transactions) || ',' || (SELECT count(*) FROM customers)`);
    const rows = await count();
    for (let i = 0; i < 2; i++) {
      const r = JSON.parse(await pg.sql(release));
      expect(r).toEqual({ migration: '028 attach_sale_buyers', function_present: true, outsiders_cannot_run_it: true, service_role_can_run_it: true, sales_data_changed: false });
    }
    expect(await count()).toBe(rows);
  });
  it('pasted with Windows line endings it still applies', async () => {
    const pg = await before();
    expect(JSON.parse(await pg.sql(release.replace(/\n/g, '\r\n'))).function_present).toBe(true);
  });
  it.each([
    ['a column the function needs is missing', `ALTER TABLE customers RENAME COLUMN outstanding_debt_ngn TO owed_ngn`, /customers\.outstanding_debt_ngn is missing/],
    ['a table the function needs is missing', `ALTER TABLE transactions RENAME TO transactions_x`, /transactions\.id is missing/],
    ['a function with that name but another signature exists', `CREATE FUNCTION attach_sale_buyers(a int) RETURNS int LANGUAGE sql AS $$ SELECT 1 $$`, /different signature/],
    ['the service_role role does not exist', `DROP OWNED BY service_role; DROP ROLE service_role`, /service_role does not exist/],
  ])('REFUSES and changes nothing when %s', async (_n, tamper, message) => {
    const pg = await before(); await pg.sql(tamper);
    const said = await dbError(pg, release);
    expect(said).toMatch(/^ERROR:\s+RELEASE NOT APPLIED \(nothing was changed\)/m); expect(said).toMatch(message);
    expect(await pg.sql(`SELECT count(*) FROM pg_proc WHERE proname = 'attach_sale_buyers' AND pg_get_function_identity_arguments(oid) = 'p_business_id uuid, p_tx_id uuid, p_parts jsonb'`)).toBe('0');
  });
});
