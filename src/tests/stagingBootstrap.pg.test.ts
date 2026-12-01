/**
 * The brand-new-project path: an EMPTY database is built with the four bootstrap pastes, then migrations 024-026 and the staging checks run on top.
 * Proves the bootstrap pastes rebuild the same tables and functions as migrations 001-022 (+027) and that the whole staging path works from empty.
 * Does not prove Supabase's own hosted differences (role defaults, extensions): that is what the real staging run is for.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrationSql, pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const pack = (f: string) => readFileSync(path.resolve('supabase/staging', f), 'utf8');
const priv = readFileSync(path.resolve('supabase/tests/021_privileges_test.sql'), 'utf8').split('\n').filter((l) => !l.startsWith('\\echo')).join('\n');
const parts = [1, 2, 3, 4].map((n) => pack(`10_bootstrap_${n}_of_4.sql`));
const fingerprint = (pg: ScratchPg) => pg.sql(`SELECT string_agg(x, E'\\n' ORDER BY x) FROM (
  SELECT 't:' || c.relname || ':' || c.relrowsecurity AS x FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r'
  UNION ALL SELECT 'f:' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
  UNION ALL SELECT 'c:' || table_name || '.' || column_name || ':' || data_type FROM information_schema.columns WHERE table_schema='public') q`);

describe.skipIf(!pgAvailable())('staging bootstrap for a brand-new project', () => {
  let fresh: ScratchPg, ref: ScratchPg;
  const runChecks = async () => {
    const out = await fresh.sql(pack('20_post_migration_checks.sql').replace(/SELECT n, area, CASE[\s\S]*$/, `SELECT COALESCE(json_agg(json_build_object('result', CASE WHEN pass THEN 'PASS' ELSE 'FAIL' END, 'name', name)), '[]') FROM results;`));
    return (JSON.parse(out.split('\n').pop()!) as { result: string; name: string }[]);
  };

  beforeAll(async () => {
    const mig = readdirSync(path.resolve('supabase/migrations')).filter((f) => /^\d{3}_.*\.sql$/.test(f) && f < '024' && !/DRAFT/i.test(f)).sort();
    ref = await startScratchPg({ migrations: mig });                                  // what migrations 001-022 build
    fresh = await startScratchPg({ migrations: [] });                                 // an empty project
  }, 180_000);
  afterAll(async () => { await fresh?.stop(); await ref?.stop(); });

  it('each bootstrap paste is small enough for a phone and says it is staging-only', () => {
    for (const p of parts) { expect(Buffer.byteLength(p)).toBeLessThan(30_000); expect(p).toMatch(/STAGING ONLY/); }
  });
  it('contains every migration 001-022 verbatim and in order', () => {
    const all = parts.join('\n');
    let at = 0;
    for (const f of readdirSync(path.resolve('supabase/migrations')).filter((f) => /^\d{3}_.*\.sql$/.test(f) && f < '023').sort()) {
      const i = all.indexOf(migrationSql(f).trim(), at);
      expect(i, `${f} missing or out of order`).toBeGreaterThanOrEqual(0); at = i;
    }
  });
  it('the four pastes, run in order on an EMPTY database, build exactly the migrations\' schema plus the web-sessions objects', async () => {
    for (const p of parts) await fresh.sql(p);
    const a = (await fingerprint(fresh)).split('\n'), b = (await fingerprint(ref)).split('\n');
    const extra = a.filter((x) => !b.includes(x)), missing = b.filter((x) => !a.includes(x));
    expect(missing).toEqual([]);
    expect(extra.filter((x) => !/web_sessions|_web_session|sessions_valid_after/.test(x))).toEqual([]);
    expect(extra.some((x) => x.startsWith('t:web_sessions:true'))).toBe(true);
    expect(extra.filter((x) => x.startsWith('f:')).length).toBe(4);
  });
  it('the 021 privileges test passes on the bootstrapped database', async () => { await fresh.sql(priv); });
  it('then 024-026 and the staging checks: every check PASSES', async () => {
    for (const f of ['024_processed_messages_claimed_by.sql', '025_usage_ledger.sql', '026_operation_keys.sql']) await fresh.sql(migrationSql(f));
    const r = await runChecks();
    expect(r.filter((x) => x.result === 'FAIL').map((x) => x.name)).toEqual([]); expect(r.length).toBeGreaterThanOrEqual(25);
    await fresh.sql(priv);
  });
  it('running part 1 a second time fails loudly (it must not half-apply silently)', async () => {
    await expect(fresh.sql(parts[0]!)).rejects.toThrow();
  });
});
