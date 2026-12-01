/**
 * The two release files, on scratch PostgreSQL databases:
 *   60_release_readiness_readonly.sql  (one read-only result)    70_production_release_024_026.sql  (gate + migrations + completeness check)
 * 70 is run on the expected starting state with data in it, run twice, run on a CRLF-pasted copy, and run on tampered databases where it must REFUSE and change nothing.
 * Proves the files behave as designed. Whether production IS in the expected state is what the readiness check on production shows.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { migrationSql, pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const rd = (p: string) => readFileSync(path.resolve(p), 'utf8');
const readiness = rd('supabase/staging/60_release_readiness_readonly.sql');
const release = rd('supabase/staging/70_production_release_024_026.sql');
const parts = [1, 2, 3, 4].map((n) => rd(`supabase/staging/10_bootstrap_${n}_of_4.sql`));
const dbs: ScratchPg[] = [];
afterAll(async () => { for (const d of dbs) await d.stop(); });
const crlf = (s: string) => s.replace(/\n/g, '\r\n');
async function pre(transform: (s: string) => string = (s) => s): Promise<ScratchPg> {
  const pg = await startScratchPg({ migrations: [] }); dbs.push(pg);
  for (const p of parts) await pg.sql(transform(p));
  return pg;
}
const B = '00000000-0000-4000-8000-0000000000c1';
const applied = async (pg: ScratchPg) => (await pg.sql(`SELECT to_regclass('public.usage_ops') IS NOT NULL, EXISTS (SELECT 1 FROM information_schema.columns WHERE column_name = 'claimed_by'), EXISTS (SELECT 1 FROM information_schema.columns WHERE column_name = 'op_key')`)).trim();
const json = (out: string) => JSON.parse(out);
/** runs `sql`, expects the database to reject it, and returns ONLY what the database said (psql's echo of the command, which contains the file's own text, is excluded) */
async function dbError(pg: ScratchPg, sql: string): Promise<string> {
  try { await pg.sql(sql); } catch (e) { const err = (e as { stderr?: string }).stderr; if (!err) throw e; return err; }
  throw new Error('expected the database to reject this, but it succeeded');
}

describe.skipIf(!pgAvailable())('release files', () => {
  it('60 (readiness) and 70 contain no change verbs where they must not: 60 is read-only to the letter', () => {
    const code = readiness.split('\n').filter((l) => !l.startsWith('--')).join('\n').replace(/\$j\$[\s\S]*?\$j\$/g, '').replace(/'(?:[^']|'')*'/g, "''");
    expect(code).not.toMatch(/\b(insert|update|delete|drop|create|alter|truncate|grant|revoke|vacuum|copy|call|execute|set|do)\b/i);
    expect((code.match(/;/g) ?? []).length).toBe(1);
    expect(Buffer.byteLength(readiness)).toBeLessThan(45_000);
  });

  it('60 on the expected pre-state: one result, can apply, nothing unexplained; on staging-like (applied) state: fully applied', async () => {
    const p = await pre();
    const r1 = json(await p.sql(`BEGIN READ ONLY; ${readiness} COMMIT;`));
    expect(r1.A_schema_audit.VERDICT).toMatchObject({ can_apply_024_026: true, blockers: [], already_applied_in_whole_or_part: false });
    expect(r1.B_functions_and_migrations.FUNCTIONS.DIFFERENT_CODE).toEqual([]);
    expect(r1.B_functions_and_migrations.FUNCTIONS.MISSING.map((f: string) => f.split('(')[0]).sort()).toEqual(['consume_flyer_op', 'consume_quota_op', 'consume_video_credit_op', 'refund_op', 'refund_scope', 'settle_scope', 'settle_scope_keep', 'usage_op_begin']);   // exactly the eight this release adds
    expect(r1.B_functions_and_migrations.MIGRATIONS_FULLY_APPLIED.all_three_fully_applied).toBe(false);   // not applied yet
    await p.sql(release);
    const r2 = json(await p.sql(`BEGIN READ ONLY; ${readiness} COMMIT;`));
    expect(r2.A_schema_audit.VERDICT.already_applied_in_whole_or_part).toBe(true);
    expect(r2.B_functions_and_migrations.MIGRATIONS_FULLY_APPLIED.all_three_fully_applied).toBe(true);
  });

  it('70 on the expected starting state WITH data: applies, existing rows untouched, everything fully applied, safe to run twice', async () => {
    const p = await pre();
    await p.sql(`INSERT INTO businesses (id, name, owner_phone) VALUES ('${B}', 'Real Shop', '2348011110000'); INSERT INTO processed_messages (wa_message_id) VALUES ('wamid.keep');
      INSERT INTO quotes (business_id, quote_no, lines, total_ngn) VALUES ('${B}', 1, '[]', 5000)`);
    expect(await applied(p)).toBe('f|f|f');
    for (let i = 0; i < 2; i++) {
      const r = json(await p.sql(release));
      expect(r.MIGRATIONS_FULLY_APPLIED.all_three_fully_applied).toBe(true);
      expect(r.FUNCTIONS).toMatchObject({ total_expected: 40, identical: 40, DIFFERENT_CODE: [], MISSING: [] });
    }
    expect(await applied(p)).toBe('t|t|t');
    expect(await p.sql(`SELECT (SELECT count(*) FROM businesses) || ',' || (SELECT count(*) FROM processed_messages) || ',' || (SELECT total_ngn FROM quotes)`)).toBe('1,1,5000.00');
    expect(await p.sql(`SELECT claimed_by IS NULL FROM processed_messages WHERE wa_message_id = 'wamid.keep'`)).toBe('t');
  });

  it('70 pasted with Windows line endings onto a database built the same way: the gate accepts it (same code), and it completes', async () => {
    const p = await pre(crlf);
    const r = json(await p.sql(crlf(release)));
    expect(r.MIGRATIONS_FULLY_APPLIED.all_three_fully_applied).toBe(true);
    expect(r.FUNCTIONS.DIFFERENT_CODE).toEqual([]); expect(r.FUNCTIONS.MISSING).toEqual([]);
  });

  it.each([
    ['one of the six dependency functions has different code', `CREATE OR REPLACE FUNCTION refund_flyer(p_business_id UUID, p_period TEXT) RETURNS VOID LANGUAGE sql AS $$ SELECT 1 $$`, /refund_flyer.*different code/s],
    ['a dependency function is missing', `DROP FUNCTION consume_flyer(UUID, INT, TEXT)`, /consume_flyer.*is missing/s],
    ['a table named usage_ops with other columns already exists', `CREATE TABLE usage_ops (id int)`, /usage_ops already exists with different columns/],
    ['claimed_by exists with another type', `ALTER TABLE processed_messages ADD COLUMN claimed_by integer`, /claimed_by exists with a different definition/],
    ['a ledger-named function with another signature exists', `CREATE FUNCTION refund_scope(a int, b int) RETURNS int LANGUAGE sql AS $$ SELECT 1 $$`, /different signature/],
    ['video_jobs.op_key exists with another type', `ALTER TABLE video_jobs ADD COLUMN op_key integer`, /video_jobs\.op_key exists with a different type/],
    ['the service_role role does not exist', `DROP OWNED BY service_role; DROP ROLE service_role`, /role service_role does not exist/],
    ['a required table is missing', `ALTER TABLE quotes RENAME TO quotes_x`, /table quotes is missing/],
  ])('REFUSES and changes nothing when %s', async (_n, tamper, message) => {
    const p = await pre(); await p.sql(tamper);
    const before = await applied(p);
    const said = await dbError(p, release);
    expect(said).toMatch(/^ERROR:\s+RELEASE NOT APPLIED \(nothing was changed\)/m);   // stopped by the gate itself, not by a later statement
    expect(said).toMatch(message);
    expect(await applied(p)).toBe(before);                                           // the refused run added nothing
    expect(await p.sql(`SELECT count(*) FROM pg_proc WHERE proname IN ('settle_scope_keep','usage_op_begin','consume_quota_op')`)).toBe('0');
  });

  it('a failure part-way through the migrations leaves the database exactly as it was (one request = one transaction)', async () => {
    const p = await pre();
    const broken = release.replace('-- ======================= 026_operation_keys.sql', 'SELECT 1/0;\n-- ======================= 026_operation_keys.sql');
    expect(broken).not.toBe(release);
    expect(await dbError(p, broken)).toMatch(/division by zero/);
    expect(await applied(p)).toBe('f|f|f');
    expect((json(await p.sql(release))).MIGRATIONS_FULLY_APPLIED.all_three_fully_applied).toBe(true);   // and the real file still completes afterwards
  });

  it('the migrations inside 70 are exactly the tested migration files', () => {
    for (const f of ['024_processed_messages_claimed_by.sql', '025_usage_ledger.sql', '026_operation_keys.sql']) expect(release).toContain(migrationSql(f).trim());
  });
});
