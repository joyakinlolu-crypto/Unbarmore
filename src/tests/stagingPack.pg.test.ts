/**
 * The staging validation pack itself, run against a scratch PostgreSQL: the inspection script runs and reports, the post-migration checks FAIL before the
 * migrations and PASS after them, a deliberately opened function is caught, the rollback script removes exactly what it should, and re-applying works.
 * (It proves the PACK works. The real staging run is done by a person in the Supabase SQL editor: docs/STAGING_VALIDATION.md.)
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrationSql, pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const pack = (f: string) => readFileSync(path.resolve('supabase/staging', f), 'utf8');
const priv = readFileSync(path.resolve('supabase/tests/021_privileges_test.sql'), 'utf8').split('\n').filter((l) => !l.startsWith('\\echo')).join('\n');

describe.skipIf(!pgAvailable())('staging validation pack (on a scratch PostgreSQL)', () => {
  let pg: ScratchPg;
  const rows = async () => (await pg.sql(`SELECT json_agg(r) FROM (${pack('20_post_migration_checks.sql').split('\n').slice(0, -1).join('\n').replace(/^[\s\S]*?SELECT pg_temp.chk\(/, 'SELECT 1 FROM (SELECT 1) x WHERE false UNION ALL SELECT 1 WHERE false) r --')}`).catch(() => null));
  /** runs the whole checks script and returns [{result, name}] */
  const runChecks = async () => {
    const out = await pg.sql(pack('20_post_migration_checks.sql').replace(/SELECT n, area, CASE[\s\S]*$/, `SELECT COALESCE(json_agg(json_build_object('result', CASE WHEN pass THEN 'PASS' ELSE 'FAIL' END, 'name', name)), '[]') FROM results;`));
    return (JSON.parse(out.split('\n').pop()!) as { result: string; name: string }[]);
  };
  beforeAll(async () => { pg = await startScratchPg({ migrations: readdirMigrations().filter((f) => f < '024') }); }, 120_000);
  afterAll(async () => { await pg?.stop(); });
  function readdirMigrations(): string[] { return require('node:fs').readdirSync(path.resolve('supabase/migrations')).filter((f: string) => /^\d{3}_.*\.sql$/.test(f) && !/DRAFT/i.test(f)).sort(); }
  void rows;

  it('the read-only inspection runs on the PRE-migration schema and reports that none of the new objects exist yet', async () => {
    const j = JSON.parse(await pg.sql(pack('00_inspect_readonly.sql').replace(/\) AS staging_inspection;/, ')) ;').replace(/SELECT jsonb_pretty\(/, 'SELECT (').replace(/\)\) ;$/m, ')::text ;')));
    expect(j.migration_objects_already_present).toMatchObject({ 'processed_messages.claimed_by': false, usage_ops_table: false, 'video_jobs.op_key': false, 'quotes.op_key': false });
    expect(j.roles.map((r: { role: string }) => r.role)).toEqual(expect.arrayContaining(['anon', 'authenticated', 'service_role']));
  });
  it('the checks FAIL before the migrations (so a PASS later means something)', async () => {
    // before the migrations the behaviour section cannot even run (the functions do not exist): the script stops with an error, which is a failure too
    await expect(runChecks()).rejects.toThrow();
  });
  it('after 024, 025, 026 every check PASSES, and the 021 privileges test passes', async () => {
    for (const f of ['024_processed_messages_claimed_by.sql', '025_usage_ledger.sql', '026_operation_keys.sql']) await pg.sql(migrationSql(f));
    const r = await runChecks();
    expect(r.filter((x) => x.result === 'FAIL').map((x) => x.name)).toEqual([]); expect(r.length).toBeGreaterThanOrEqual(25);
    await pg.sql(priv);
  });
  it('the checks leave nothing behind and can be run again', async () => {
    await runChecks();
    expect(await pg.sql(`SELECT count(*) FROM businesses WHERE name = 'ZZ staging check'`)).toBe('0');
    expect(await pg.sql(`SELECT count(*) FROM usage_ops`)).toBe('0');
    expect(await pg.sql(`SELECT count(*) FROM processed_messages WHERE wa_message_id LIKE 'zz-%'`)).toBe('0');
  });
  it('a ledger function left callable by anon is CAUGHT by both the pack and the 021 test', async () => {
    await pg.sql(`GRANT EXECUTE ON FUNCTION settle_scope(TEXT) TO anon`);
    expect((await runChecks()).filter((x) => x.result === 'FAIL').map((x) => x.name)).toContain('anon cannot run ANY ledger function');
    await expect(pg.sql(priv)).rejects.toThrow();
    await pg.sql(`REVOKE EXECUTE ON FUNCTION settle_scope(TEXT) FROM anon`);
    expect((await runChecks()).filter((x) => x.result === 'FAIL')).toEqual([]);
  });
  it('the rollback script removes exactly the new objects (and old-style inserts still work), the checks then FAIL, and re-applying makes them all PASS again', async () => {
    await pg.sql(pack('30_rollback.sql'));
    expect(await pg.sql(`SELECT count(*) FROM pg_proc WHERE proname IN ('consume_quota_op', 'settle_scope_keep', 'refund_scope')`)).toBe('0');
    expect(await pg.sql(`SELECT to_regclass('public.usage_ops') IS NULL`)).toBe('t');
    await pg.sql(`INSERT INTO processed_messages (wa_message_id) VALUES ('after-rollback')`);
    await expect(runChecks()).rejects.toThrow();                                          // the checks cannot pass without the objects
    for (const f of ['024_processed_messages_claimed_by.sql', '025_usage_ledger.sql', '026_operation_keys.sql']) await pg.sql(migrationSql(f));
    expect((await runChecks()).filter((x) => x.result === 'FAIL')).toEqual([]);
    expect(await pg.sql(`SELECT count(*) FROM processed_messages WHERE wa_message_id = 'after-rollback'`)).toBe('1');
  });
});
