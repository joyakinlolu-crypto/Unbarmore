/** Migration 046 (room tabs) on a REAL PostgreSQL with every migration applied: one open tab per room, the allowed sections, the new columns, and a second run. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const q = (v: string) => `'${v.replace(/'/g, "''")}'`;

describe.skipIf(!pgAvailable())('room tabs in the database (migration 046, real PostgreSQL)', () => {
  let pg: ScratchPg; let n = 0;
  beforeAll(async () => { pg = await startScratchPg(); }, 180_000);
  afterAll(async () => { await pg?.stop(); });
  const shop = async () => { n++; return pg.sql(`INSERT INTO businesses (name, owner_phone) VALUES ('Guest house ${n}', '23480700000${String(n).padStart(2, '0')}') RETURNING id`).then((s) => s.split('\n')[0]!); };
  const tab = (b: string, label: string, key: string, status = 'open') => pg.sql(`INSERT INTO tabs (business_id, label, label_key, status) VALUES (${q(b)}, ${q(label)}, ${q(key)}, ${q(status)}) RETURNING id`).then((s) => s.split('\n')[0]!);

  it('tabs are off for every shop by default', async () => { const b = await shop(); expect(await pg.sql(`SELECT tabs_enabled FROM businesses WHERE id = ${q(b)}`)).toBe('f'); });

  it('one OPEN tab per room per business, even typed differently; a closed or cancelled room can be opened again; another business can use the same room', async () => {
    const a = await shop(), b = await shop();
    const first = await tab(a, 'Room 4', 'room4');
    await expect(tab(a, 'Room 4', 'room4')).rejects.toThrow(/tabs_one_open_per_room|unique/i);
    await tab(b, 'Room 4', 'room4');
    await pg.sql(`UPDATE tabs SET status = 'closed' WHERE id = ${q(first)}`);
    await tab(a, 'Room 4', 'room4');                                          // the room is free again
    await tab(a, 'Room 4', 'room4', 'cancelled');                             // any number of finished tabs
  });

  it('charges and deposits: positive money, a real section, and they go with the tab', async () => {
    const a = await shop(), t = await tab(a, 'Room 5', 'room5');
    await pg.sql(`INSERT INTO tab_items (tab_id, business_id, item, qty, unit_ngn, amount_ngn, section) VALUES (${q(t)}, ${q(a)}, 'jollof', 2, 3000, 6000, 'Food')`);
    await expect(pg.sql(`INSERT INTO tab_items (tab_id, business_id, item, qty, unit_ngn, amount_ngn, section) VALUES (${q(t)}, ${q(a)}, 'x', 1, 1, 1, 'Casino')`)).rejects.toThrow(/check/i);
    await expect(pg.sql(`INSERT INTO tab_items (tab_id, business_id, item, qty, unit_ngn, amount_ngn, section) VALUES (${q(t)}, ${q(a)}, 'x', 0, 1, 1, 'Food')`)).rejects.toThrow(/check/i);
    await expect(pg.sql(`INSERT INTO tab_items (tab_id, business_id, item, qty, unit_ngn, amount_ngn, section) VALUES (${q(t)}, ${q(a)}, 'x', 1, 1, -5, 'Bar')`)).rejects.toThrow(/check/i);
    await pg.sql(`INSERT INTO tab_payments (tab_id, business_id, amount_ngn, method) VALUES (${q(t)}, ${q(a)}, 50000, 'transfer')`);
    await expect(pg.sql(`INSERT INTO tab_payments (tab_id, business_id, amount_ngn, method) VALUES (${q(t)}, ${q(a)}, 0, 'cash')`)).rejects.toThrow(/check/i);
    await expect(pg.sql(`INSERT INTO tab_payments (tab_id, business_id, amount_ngn, method) VALUES (${q(t)}, ${q(a)}, 100, 'credit')`)).rejects.toThrow(/check/i);
    await pg.sql(`DELETE FROM tabs WHERE id = ${q(t)}`);
    expect(await pg.sql(`SELECT count(*) FROM tab_items WHERE tab_id = ${q(t)}`)).toBe('0');
  });

  it('ledger entries carry their tab, section and room; an ordinary entry carries none; a wrong section is refused', async () => {
    const a = await shop(), t = await tab(a, 'Room 6', 'room6');
    const ins = (extra: string, vals: string) => pg.sql(`INSERT INTO transactions (business_id, tx_type, description, total_amount_ngn, amount_paid_ngn${extra}) VALUES (${q(a)}, 'sale', 'x', 100, 100${vals}) RETURNING id`);
    await ins(', tab_id, section, tab_label', `, ${q(t)}, 'Rooms', 'Room 6'`);
    await ins('', '');
    expect(await pg.sql(`SELECT count(*) FROM transactions WHERE business_id = ${q(a)} AND section IS NOT NULL`)).toBe('1');
    await expect(ins(', section', `, 'Spa'`)).rejects.toThrow(/check/i);
  });

  it('the tab tables cannot be read or written by anyone but the bot (no policies, no grants)', async () => {
    for (const t of ['tabs', 'tab_items', 'tab_payments']) {
      expect(await pg.sql(`SELECT relrowsecurity FROM pg_class WHERE relname = ${q(t)}`), t).toBe('t');
      expect(await pg.sql(`SELECT count(*) FROM information_schema.role_table_grants WHERE table_name = ${q(t)} AND grantee IN ('anon', 'authenticated', 'PUBLIC')`), t).toBe('0');
    }
  });

  it('the migration can be run twice without harm', async () => {
    const sql = fs.readFileSync(new URL('../../supabase/migrations/046_room_tabs.sql', import.meta.url), 'utf8');
    await pg.sql(sql); await pg.sql(sql);
  });
});
