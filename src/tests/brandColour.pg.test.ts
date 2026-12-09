/** Migration 038 (brand_color) on a REAL PostgreSQL with every migration applied. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const run = pgAvailable() ? describe : describe.skip;
let pg: ScratchPg;
const A = '00000000-0000-4000-8000-000000000001';
const q = (s: string) => pg.sql(s);
beforeAll(async () => { pg = await startScratchPg(); await q(`INSERT INTO businesses (id, name, owner_phone) VALUES ('${A}','Bareeju Farms','2348000000004')`); }, 120_000);
afterAll(async () => { await pg?.stop(); });

run('brand_color (migration 038)', () => {
  it('a shop starts with no colour (the default green)', async () => { expect(await q(`SELECT brand_color IS NULL FROM businesses WHERE id = '${A}'`)).toMatch(/t/); });
  it('accepts each of the nine colours, and null again', async () => {
    for (const k of ['royal_blue', 'navy', 'gold', 'red', 'green', 'wine', 'orange', 'purple', 'black']) {
      await q(`UPDATE businesses SET brand_color = '${k}' WHERE id = '${A}'`);
      expect(await q(`SELECT brand_color FROM businesses WHERE id = '${A}'`)).toContain(k);
    }
    await q(`UPDATE businesses SET brand_color = NULL WHERE id = '${A}'`);
    expect(await q(`SELECT brand_color IS NULL FROM businesses WHERE id = '${A}'`)).toMatch(/t/);
  });
  it('refuses anything else, so a bad value can never reach a document', async () => {
    await expect(q(`UPDATE businesses SET brand_color = 'hotpink' WHERE id = '${A}'`)).rejects.toThrow(/brand_color_check|violates check/i);
    await expect(q(`UPDATE businesses SET brand_color = '#ff0000' WHERE id = '${A}'`)).rejects.toThrow(/brand_color_check|violates check/i);
  });
  it('can be run twice (the migration drops and re-adds its own constraint)', async () => {
    await q(`ALTER TABLE businesses ADD COLUMN IF NOT EXISTS brand_color TEXT`);
    await q(`ALTER TABLE businesses DROP CONSTRAINT IF EXISTS businesses_brand_color_check`);
    await q(`ALTER TABLE businesses ADD CONSTRAINT businesses_brand_color_check CHECK (brand_color IS NULL OR brand_color IN ('royal_blue', 'navy', 'gold', 'red', 'green', 'wine', 'orange', 'purple', 'black'))`);
    await expect(q(`UPDATE businesses SET brand_color = 'pink' WHERE id = '${A}'`)).rejects.toThrow();
  });
});
