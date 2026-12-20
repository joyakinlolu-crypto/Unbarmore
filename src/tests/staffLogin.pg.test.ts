/** Migration 048 on a REAL PostgreSQL with every migration applied: the one-time login link works for an owner and for an active staff member, once, and for nobody else. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const q = (v: string) => `'${v.replace(/'/g, "''")}'`;

describe.skipIf(!pgAvailable())('staff login links (migration 048, real PostgreSQL)', () => {
  let pg: ScratchPg; let n = 0;
  beforeAll(async () => { pg = await startScratchPg(); }, 180_000);
  afterAll(async () => { await pg?.stop(); });
  const shop = async () => (await pg.sql(`INSERT INTO businesses (name, owner_phone) VALUES ('Shop ${++n}', '23480800000${String(n).padStart(2, '0')}') RETURNING id`)).split('\n')[0]!;
  const user = async (b: string, role: string, active = true) => (await pg.sql(`INSERT INTO business_users (business_id, phone_number, full_name, role, is_active) VALUES (${q(b)}, '2348${String(Math.random()).slice(2, 11)}', 'P', ${q(role)}, ${active}) RETURNING id`)).split('\n')[0]!;
  const token = (h: string, b: string, u: string, expires = "NOW() + INTERVAL '15 minutes'") => pg.sql(`INSERT INTO web_magic_tokens (token_hash, business_id, user_id, expires_at) VALUES (${q(h)}, ${q(b)}, ${q(u)}, ${expires})`);
  const redeem = (h: string) => pg.sql(`SELECT role FROM consume_magic_token(${q(h)})`);

  it('an owner and an active staff member can each use their link ONCE; the second use gives nothing', async () => {
    const b = await shop(), o = await user(b, 'owner'), s = await user(b, 'staff');
    await token('h-owner-1', b, o); await token('h-staff-1', b, s);
    expect(await redeem('h-owner-1')).toBe('owner'); expect(await redeem('h-owner-1')).toBe('');
    expect(await redeem('h-staff-1')).toBe('staff'); expect(await redeem('h-staff-1')).toBe('');
  });
  it('an inactive staff member, an expired link and an unknown link give nothing', async () => {
    const b = await shop(), gone = await user(b, 'staff', false), s = await user(b, 'staff');
    await token('h-gone-1', b, gone); await token('h-old-1', b, s, "NOW() - INTERVAL '1 minute'");
    expect(await redeem('h-gone-1')).toBe(''); expect(await redeem('h-old-1')).toBe(''); expect(await redeem('h-never-1')).toBe('');
  });
  it('the migration can be run twice', async () => { const sql = fs.readFileSync(new URL('../../supabase/migrations/048_staff_web_login.sql', import.meta.url), 'utf8'); await pg.sql(sql); await pg.sql(sql); });
});
