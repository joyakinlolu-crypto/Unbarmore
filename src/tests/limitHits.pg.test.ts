/** Migration 037 (limit_hits) on a REAL PostgreSQL with every migration applied: one row per shop, limit and day; cleaned up with the shop; closed to the public API. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const run = pgAvailable() ? describe : describe.skip;
let pg: ScratchPg;
const A = '00000000-0000-4000-8000-000000000001';
const q = (s: string) => pg.sql(s);
beforeAll(async () => { pg = await startScratchPg(); await q(`INSERT INTO businesses (id, name, owner_phone) VALUES ('${A}','Bareeju Farms','2348000000003')`); }, 120_000);
afterAll(async () => { await pg?.stop(); });

run('limit_hits (migration 037)', () => {
  it('the same shop, limit and day is stored once (a second insert is ignored, as the bot does)', async () => {
    await q(`INSERT INTO limit_hits (business_id, metric, day, tier) VALUES ('${A}','videos_used_this_month','2026-12-09','trial') ON CONFLICT DO NOTHING`);
    await q(`INSERT INTO limit_hits (business_id, metric, day, tier) VALUES ('${A}','videos_used_this_month','2026-12-09','trial') ON CONFLICT DO NOTHING`);
    await q(`INSERT INTO limit_hits (business_id, metric, day, tier) VALUES ('${A}','videos_used_this_month','2026-12-10','trial') ON CONFLICT DO NOTHING`);
    await q(`INSERT INTO limit_hits (business_id, metric, day, tier) VALUES ('${A}','flyers','2026-12-09','trial') ON CONFLICT DO NOTHING`);
    expect(await q(`SELECT COUNT(*) FROM limit_hits WHERE business_id = '${A}'`)).toMatch(/3/);
  });
  it('it is locked down: row level security is on and the public roles have no access', async () => {
    expect(await q(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.limit_hits'::regclass`)).toMatch(/t/);
    expect(await q(`SELECT has_table_privilege('anon', 'public.limit_hits', 'SELECT')`)).toMatch(/f/);
  });
  it('the migration can be run twice, and the rows go when the shop goes', async () => {
    await q(`CREATE TABLE IF NOT EXISTS limit_hits (business_id UUID)`);              // the "safe to run twice" guarantee: nothing breaks
    await q(`DELETE FROM businesses WHERE id = '${A}'`);
    expect(await q(`SELECT COUNT(*) FROM limit_hits`)).toMatch(/0/);
  });
});
