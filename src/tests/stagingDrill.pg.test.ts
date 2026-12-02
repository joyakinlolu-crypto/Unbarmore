/** The one-paste undo-and-redo drill: runs on a staging-shaped database, refuses on one with data, and is all-or-nothing. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrationSql, pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const rd = (p: string) => readFileSync(path.resolve(p), 'utf8');
const drill = rd('supabase/staging/40_drill_all_in_one.sql');
const parts = [1, 2, 3, 4].map((n) => rd(`supabase/staging/10_bootstrap_${n}_of_4.sql`));
const objects = (pg: ScratchPg) => pg.sql(`SELECT (to_regclass('public.usage_ops') IS NOT NULL) || ',' || (SELECT count(*) FROM pg_proc WHERE proname IN ('consume_quota_op','settle_scope_keep','refund_scope','refund_op','usage_op_begin','settle_scope','consume_flyer_op','consume_video_credit_op')) || ',' || EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='processed_messages' AND column_name='claimed_by')`);

describe.skipIf(!pgAvailable())('one-paste staging drill', () => {
  let pg: ScratchPg;
  beforeAll(async () => {
    pg = await startScratchPg({ migrations: [] });
    for (const p of parts) await pg.sql(p);
    for (const f of ['024_processed_messages_claimed_by.sql', '025_usage_ledger.sql', '026_operation_keys.sql']) await pg.sql(migrationSql(f));
  }, 120_000);
  afterAll(async () => { await pg?.stop(); });

  it('is built from the real files (nothing retyped) and is small enough to paste', () => {
    for (const f of ['supabase/staging/30_rollback.sql', 'supabase/staging/20_post_migration_checks.sql', 'supabase/migrations/024_processed_messages_claimed_by.sql', 'supabase/migrations/025_usage_ledger.sql', 'supabase/migrations/026_operation_keys.sql']) expect(drill).toContain(rd(f).trim());
    expect(Buffer.byteLength(drill)).toBeLessThan(40_000);
  });
  it('REFUSES on a project that holds business data, and changes nothing', async () => {
    const before = await objects(pg);
    await pg.sql(`INSERT INTO businesses (name, owner_phone) VALUES ('real shop', '2348099999999')`);
    await expect(pg.sql(drill)).rejects.toThrow(/REFUSING TO RUN/);
    expect(await objects(pg)).toBe(before);
    await pg.sql(`DELETE FROM businesses WHERE owner_phone='2348099999999'`);
  });
  it('on the empty staging project: undo, prove it, redo, and EVERY check passes (run twice: repeatable)', async () => {
    for (let i = 0; i < 2; i++) {
      const out = await pg.sql(drill);
      const rows = out.split('\n').filter((l) => /^\d+\|/.test(l));
      expect(rows.length).toBeGreaterThanOrEqual(25);
      expect(rows.filter((l) => !l.split('|')[2]!.includes('PASS'))).toEqual([]);
      expect(await objects(pg)).toBe('true,8,true');
    }
  });
  it('is all-or-nothing: a failure part-way leaves the project exactly as it was', async () => {
    const broken = drill.replace('-- ----- 026 -----', '-- ----- 026 -----\nSELECT 1/0;');
    const before = await objects(pg);
    await expect(pg.sql(broken)).rejects.toThrow();
    expect(await objects(pg)).toBe(before);
  });
});
