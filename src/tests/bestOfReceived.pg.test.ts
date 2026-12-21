/** Migration 049 on a REAL PostgreSQL with every migration applied: best sellers count money RECEIVED (never the money promised), and the migration can be run twice. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const q = (v: string) => `'${v.replace(/'/g, "''")}'`;
describe.skipIf(!pgAvailable())('top_products on money received (migration 049, real PostgreSQL)', () => {
  let pg: ScratchPg; let n = 0;
  beforeAll(async () => { pg = await startScratchPg(); }, 180_000);
  afterAll(async () => { await pg?.stop(); });
  const shop = async () => (await pg.sql(`INSERT INTO businesses (name, owner_phone) VALUES ('Shop ${++n}', '23480800000${String(n).padStart(2, '0')}') RETURNING id`)).split('\n')[0]!;
  const sale = (b: string, desc: string, qty: number, total: number, paid: number, status = 'confirmed') =>
    pg.sql(`INSERT INTO transactions (business_id, batch_id, tx_type, description, quantity, total_amount_ngn, amount_paid_ngn, payment_method, source_channel, status, transaction_date, confirmed_at) VALUES (${q(b)}, gen_random_uuid(), 'sale', ${q(desc)}, ${qty}, ${total}, ${paid}, ${paid > 0 ? "'cash'" : "'credit'"}, 'whatsapp_text', ${q(status)}, NOW(), NOW())`);
  const top = async (b: string) => (await pg.sql(`SELECT name || '|' || qty::int || '|' || revenue_ngn::int FROM top_products(${q(b)}, NOW() - INTERVAL '1 day', NOW() + INTERVAL '1 day', 10)`)).split('\n').filter(Boolean);

  it('a ₦6,000,000 sale with ₦500,000 paid counts ₦500,000; fully paid counts in full; a credit sale counts nothing; an over-payment never counts more than the sale', async () => {
    const b = await shop();
    await sale(b, 'Land', 1, 6_000_000, 500_000); await sale(b, 'Lace', 2, 100_000, 100_000); await sale(b, 'Gele', 1, 5_000, 0); await sale(b, 'Noni', 1, 50_000, 80_000);
    expect(await top(b)).toEqual(['Land|1|500000', 'Lace|2|100000', 'Noni|1|50000', 'Gele|1|0']);   // Land: only the ₦500,000 paid; Noni: ₦50,000 (the ₦30,000 over-payment is not a sale)
  });
  it('removed (undone) sales and other shops\' sales never count', async () => {
    const b = await shop(), other = await shop();
    await sale(b, 'Lace', 1, 10_000, 10_000); await sale(b, 'Lace', 1, 90_000, 90_000, 'undone'); await sale(other, 'Lace', 1, 70_000, 70_000);
    expect(await top(b)).toEqual(['Lace|1|10000']);
  });
  it('the migration can be run twice', async () => { const sql = fs.readFileSync(new URL('../../supabase/migrations/049_best_sellers_money_received.sql', import.meta.url), 'utf8'); await pg.sql(sql); await pg.sql(sql); });
});
