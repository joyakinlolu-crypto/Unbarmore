/** Migration 053 on a REAL PostgreSQL with every migration applied: the table takes what the bot and the website write, refuses nonsense, and goes with its shop. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const q = (v: string) => `'${v.replace(/'/g, "''")}'`;

describe.skipIf(!pgAvailable())('checkout_attempts (migration 053, real PostgreSQL)', () => {
  let pg: ScratchPg; let shop: string;
  beforeAll(async () => {
    pg = await startScratchPg();
    shop = await pg.sql(`INSERT INTO businesses (name, owner_phone) VALUES ('Link shop', '2348055500001') RETURNING id`).then((s) => s.split('\n')[0]!);
  }, 180_000);
  afterAll(async () => { await pg?.stop(); });
  const row = (cycle: string, method: string, source: string, ref = 'ref_1') => `INSERT INTO checkout_attempts (business_id, tier, cycle, method, source, amount_ngn, paystack_reference) VALUES (${q(shop)}, 'starter_5k', ${q(cycle)}, ${q(method)}, ${q(source)}, 10000, ${q(ref)})`;

  it('takes a card link and a transfer link, from WhatsApp and from the website, with the time filled in', async () => {
    await pg.sql(row('monthly', 'card', 'whatsapp')); await pg.sql(row('annual', 'transfer', 'web', 'ref_2'));
    const n = await pg.sql(`SELECT count(*) FROM checkout_attempts WHERE business_id = ${q(shop)} AND created_at > NOW() - INTERVAL '1 minute'`);
    expect(n.trim()).toBe('2');
  });
  it('refuses a made-up period, way of paying or source', async () => {
    for (const bad of [row('weekly', 'card', 'web'), row('monthly', 'crypto', 'web'), row('monthly', 'card', 'sms')]) await expect(pg.sql(bad)).rejects.toThrow();
  });
  it('is locked to the service role (row-level security on, no policies) and is removed with its shop', async () => {
    expect((await pg.sql(`SELECT relrowsecurity FROM pg_class WHERE relname = 'checkout_attempts'`)).trim()).toBe('t');
    expect((await pg.sql(`SELECT count(*) FROM pg_policies WHERE tablename = 'checkout_attempts'`)).trim()).toBe('0');
    await pg.sql(`DELETE FROM businesses WHERE id = ${q(shop)}`);
    expect((await pg.sql(`SELECT count(*) FROM checkout_attempts WHERE business_id = ${q(shop)}`)).trim()).toBe('0');
  });
});
