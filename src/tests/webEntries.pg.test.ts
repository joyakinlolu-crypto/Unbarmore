/** Migration 047 and an entry made in the app, on a REAL PostgreSQL with every migration applied: the new source is accepted, confirming it updates the customer and the books like any entry, and the old sources still work. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const q = (v: string) => `'${v.replace(/'/g, "''")}'`;

describe.skipIf(!pgAvailable())('entries made in the web app (migration 047, real PostgreSQL)', () => {
  let pg: ScratchPg; let n = 0;
  beforeAll(async () => { pg = await startScratchPg(); }, 180_000);
  afterAll(async () => { await pg?.stop(); });
  const shop = async () => { n++; return pg.sql(`INSERT INTO businesses (name, owner_phone) VALUES ('App shop ${n}', '23480800000${String(n).padStart(2, '0')}') RETURNING id`).then((s) => s.split('\n')[0]!); };
  const customer = (b: string, name: string) => pg.sql(`INSERT INTO customers (business_id, name) VALUES (${q(b)}, ${q(name)}) RETURNING id`).then((s) => s.split('\n')[0]!);
  const pending = (b: string, batch: string, source: string, total: number, paid: number, cust: string | null = null, type = 'sale') =>
    pg.sql(`INSERT INTO transactions (business_id, batch_id, tx_type, description, total_amount_ngn, amount_paid_ngn, payment_method, source_channel, status${cust ? ', customer_id' : ''}) VALUES (${q(b)}, ${q(batch)}, ${q(type)}, 'x', ${total}, ${paid}, ${paid > 0 ? "'cash'" : "'credit'"}, ${q(source)}, 'pending_confirm'${cust ? `, ${q(cust)}` : ''}) RETURNING id`);

  it('accepts "web_form", still accepts the four older sources, and refuses anything else', async () => {
    const b = await shop(); let i = 0;
    for (const s of ['web_form', 'whatsapp_text', 'whatsapp_voice', 'whatsapp_image', 'sms_forward']) await pending(b, `00000000-0000-0000-0000-00000000000${++i}`, s, 100, 100);
    await expect(pending(b, '00000000-0000-0000-0000-000000000009', 'carrier_pigeon', 100, 100)).rejects.toThrow(/check/i);
  });
  it('confirming an entry made in the app moves the books exactly like a WhatsApp one: the customer owes the balance, then a payment brings it down', async () => {
    const b = await shop(), c = await customer(b, 'Femi Ade');
    const sale = '10000000-0000-0000-0000-000000000001', pay = '10000000-0000-0000-0000-000000000002';
    await pending(b, sale, 'web_form', 50000, 30000, c);
    expect(await pg.sql(`SELECT confirm_batch(${q(sale)})`)).toBe('1');
    expect(await pg.sql(`SELECT outstanding_debt_ngn::int, total_spent_ngn::int FROM customers WHERE id = ${q(c)}`)).toBe('20000|50000');
    await pending(b, pay, 'web_form', 15000, 15000, c, 'debt_repayment');
    expect(await pg.sql(`SELECT confirm_batch(${q(pay)})`)).toBe('1');
    expect(await pg.sql(`SELECT outstanding_debt_ngn::int FROM customers WHERE id = ${q(c)}`)).toBe('5000');
    expect(await pg.sql(`SELECT count(*) FROM transactions WHERE business_id = ${q(b)} AND status = 'confirmed' AND source_channel = 'web_form'`)).toBe('2');
    expect(await pg.sql(`SELECT confirm_batch(${q(sale)})`)).toBe('0');                 // a second confirm of the same entry does nothing
  });
  it('the migration can be run twice', async () => { const sql = fs.readFileSync(new URL('../../supabase/migrations/047_web_entries.sql', import.meta.url), 'utf8'); await pg.sql(sql); await pg.sql(sql); });
});
