/**
 * Migration 027 (website sessions) against a REAL PostgreSQL with every earlier migration applied.
 * What this proves: the SQL does what the website relies on, including under concurrent calls, and the migration can be re-run and rolled back.
 * What it does not prove: the website code itself (see web/src/tests) or behaviour on Supabase's hosted Postgres.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrationSql, pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch';

const run = pgAvailable() ? describe : describe.skip;
if (!pgAvailable()) console.warn('SKIPPED: PostgreSQL binaries not installed, migration 027 NOT tested');

let pg: ScratchPg;
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const B1 = uid(1), B2 = uid(2), OWNER1 = uid(11), OWNER2 = uid(12), STAFF1 = uid(13), GONE1 = uid(14);
const create = (user: string, biz: string, label = 'Chrome on Android phone') => pg.sql(`SELECT create_web_session('${user}','${biz}','${label}')`);
const q = (sql: string) => pg.sql(sql);

beforeAll(async () => {
  pg = await startScratchPg();
  await q(`INSERT INTO businesses (id, name, owner_phone) VALUES ('${B1}','Ada Fabrics','2348000000001'), ('${B2}','Bola Bags','2348000000002');
    INSERT INTO business_users (id, business_id, phone_number, full_name, role, is_active) VALUES
      ('${OWNER1}','${B1}','2348000000001','Ada','owner',true), ('${OWNER2}','${B2}','2348000000002','Bola','owner',true),
      ('${STAFF1}','${B1}','2348000000003','Chidi','staff',true), ('${GONE1}','${B1}','2348000000004','Old','owner',false);`);
}, 120_000);
afterAll(async () => { await pg?.stop(); });

run('migration 027: web sessions (real PostgreSQL)', () => {
  it('creates a tracked session for an active owner only', async () => {
    const id = await create(OWNER1, B1);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await q(`SELECT device_label FROM web_sessions WHERE id='${id}'`)).toBe('Chrome on Android phone');
    const days = Number(await q(`SELECT round(extract(epoch FROM expires_at - created_at)/86400) FROM web_sessions WHERE id='${id}'`));
    expect(days).toBe(90);
    await expect(create(STAFF1, B1)).rejects.toThrow(/not an active owner/);
    await expect(create(GONE1, B1)).rejects.toThrow(/not an active owner/);
    await expect(create(OWNER1, B2)).rejects.toThrow(/not an active owner/);   // right user, wrong business
    await expect(create(uid(99), B1)).rejects.toThrow(/not an active owner/);
  });

  it('the device label is cut to 80 characters and the absolute cap is bounded', async () => {
    const id = await pg.sql(`SELECT create_web_session('${OWNER2}','${B2}','${'x'.repeat(500)}', 100000)`);
    expect(Number(await q(`SELECT length(device_label) FROM web_sessions WHERE id='${id}'`))).toBe(80);
    expect(Number(await q(`SELECT round(extract(epoch FROM expires_at - created_at)/86400) FROM web_sessions WHERE id='${id}'`))).toBe(180);
  });

  it('one customer can never end another customer\'s session', async () => {
    const mine = await create(OWNER1, B1), theirs = await create(OWNER2, B2);
    expect(await q(`SELECT revoke_web_session('${OWNER1}','${theirs}')`)).toBe('f');
    expect(await q(`SELECT revoked_at IS NULL FROM web_sessions WHERE id='${theirs}'`)).toBe('t');
    expect(await q(`SELECT revoke_web_session('${OWNER1}','${mine}','user')`)).toBe('t');
    expect(await q(`SELECT revoke_web_session('${OWNER1}','${mine}','user')`)).toBe('f');            // second time: nothing to end
    expect(await q(`SELECT revoked_reason FROM web_sessions WHERE id='${mine}'`)).toBe('user');
  });

  it('concurrent revokes of the same session: exactly one reports success; concurrent logins all get distinct ids', async () => {
    const id = await create(OWNER1, B1);
    const r = await pg.parallel(Array.from({ length: 12 }, () => `SELECT revoke_web_session('${OWNER1}','${id}')`));
    expect(r.every((x) => x.ok)).toBe(true);
    expect(r.filter((x) => x.out === 't')).toHaveLength(1);
    const c = await pg.parallel(Array.from({ length: 12 }, () => `SELECT create_web_session('${OWNER2}','${B2}','Firefox on Windows PC')`));
    expect(c.every((x) => x.ok)).toBe(true);
    expect(new Set(c.map((x) => x.out)).size).toBe(12);
  });

  it('log out everywhere ends every session of that user, marks the older-cookie cutoff, and touches nobody else', async () => {
    await q(`UPDATE web_sessions SET revoked_at = now() WHERE user_id = '${OWNER1}' AND revoked_at IS NULL`);
    const a = await create(OWNER1, B1), b = await create(OWNER1, B1), other = await create(OWNER2, B2);
    expect(await q(`SELECT sessions_valid_after IS NULL FROM business_users WHERE id='${OWNER1}'`)).toBe('t');
    expect(await q(`SELECT revoke_all_web_sessions('${OWNER1}')`)).toBe('2');
    expect(await q(`SELECT count(*) FROM web_sessions WHERE id IN ('${a}','${b}') AND revoked_at IS NOT NULL AND revoked_reason='logout_all'`)).toBe('2');
    expect(await q(`SELECT sessions_valid_after IS NOT NULL FROM business_users WHERE id='${OWNER1}'`)).toBe('t');
    expect(await q(`SELECT revoked_at IS NULL FROM web_sessions WHERE id='${other}'`)).toBe('t');
    expect(await q(`SELECT sessions_valid_after IS NULL FROM business_users WHERE id='${OWNER2}'`)).toBe('t');
  });

  it('"log out my other devices" keeps the one you name', async () => {
    const keep = await create(OWNER1, B1), x = await create(OWNER1, B1), y = await create(OWNER1, B1);
    expect(await q(`SELECT revoke_all_web_sessions('${OWNER1}','${keep}','logout_others')`)).toBe('2');
    expect(await q(`SELECT revoked_at IS NULL FROM web_sessions WHERE id='${keep}'`)).toBe('t');
    expect(await q(`SELECT count(*) FROM web_sessions WHERE id IN ('${x}','${y}') AND revoked_at IS NOT NULL`)).toBe('2');
  });

  it('keeps at most 20 live sessions per user (the least recently used ends first)', async () => {
    await q(`UPDATE web_sessions SET revoked_at = now() WHERE user_id = '${OWNER2}' AND revoked_at IS NULL`);
    const ids: string[] = [];
    for (let i = 0; i < 23; i++) ids.push(await create(OWNER2, B2, `device ${i}`));
    expect(await q(`SELECT count(*) FROM web_sessions WHERE user_id='${OWNER2}' AND revoked_at IS NULL`)).toBe('20');
    expect(await q(`SELECT revoked_at IS NOT NULL AND revoked_reason='too_many_devices' FROM web_sessions WHERE id='${ids[0]}'`)).toBe('t');
    expect(await q(`SELECT revoked_at IS NULL FROM web_sessions WHERE id='${ids[22]}'`)).toBe('t');
  });

  it('old finished rows are cleaned up on the next login', async () => {
    const old = await create(OWNER1, B1);
    await q(`UPDATE web_sessions SET revoked_at = now() - interval '40 days' WHERE id='${old}'`);
    await create(OWNER1, B1);
    expect(await q(`SELECT count(*) FROM web_sessions WHERE id='${old}'`)).toBe('0');
  });

  it('"last used" is only written when it is more than 30 minutes stale', async () => {
    const id = await create(OWNER1, B1);
    const before = await q(`SELECT last_seen_at FROM web_sessions WHERE id='${id}'`);
    await q(`SELECT touch_web_session('${id}')`);
    expect(await q(`SELECT last_seen_at FROM web_sessions WHERE id='${id}'`)).toBe(before);
    await q(`UPDATE web_sessions SET last_seen_at = now() - interval '2 hours' WHERE id='${id}'`);
    await q(`SELECT touch_web_session('${id}')`);
    expect(await q(`SELECT last_seen_at > now() - interval '1 minute' FROM web_sessions WHERE id='${id}'`)).toBe('t');
    await q(`SELECT revoke_web_session('${OWNER1}','${id}')`);
    await q(`UPDATE web_sessions SET last_seen_at = now() - interval '2 hours' WHERE id='${id}'`);
    await q(`SELECT touch_web_session('${id}')`);
    expect(await q(`SELECT last_seen_at < now() - interval '1 hour' FROM web_sessions WHERE id='${id}'`)).toBe('t'); // a revoked session is not resurrected or refreshed
  });

  it('deleting a user (or business) removes its sessions', async () => {
    const u = uid(21);
    await q(`INSERT INTO business_users (id, business_id, phone_number, full_name) VALUES ('${u}','${B1}','2348000000021','Temp')`);
    await create(u, B1);
    await q(`DELETE FROM business_users WHERE id='${u}'`);
    expect(await q(`SELECT count(*) FROM web_sessions WHERE user_id='${u}'`)).toBe('0');
  });

  it('is closed to the public API roles (the repository\'s own privileges test passes with 027 applied)', async () => {
    expect(await q(`SELECT count(*) FROM pg_proc p WHERE proname IN ('create_web_session','revoke_web_session','revoke_all_web_sessions','touch_web_session') AND (has_function_privilege('anon',p.oid,'EXECUTE') OR has_function_privilege('authenticated',p.oid,'EXECUTE') OR has_function_privilege('public',p.oid,'EXECUTE'))`)).toBe('0');
    expect(await q(`SELECT has_table_privilege('anon','web_sessions','SELECT') OR has_table_privilege('authenticated','web_sessions','SELECT')`)).toBe('f');
    expect(await q(`SELECT relrowsecurity FROM pg_class WHERE relname='web_sessions'`)).toBe('t');
    const test = readFileSync(path.resolve(import.meta.dirname, '../../supabase/tests/021_privileges_test.sql'), 'utf8').split('\n').filter((l) => !l.startsWith('\\echo')).join('\n');
    await expect(q(test)).resolves.toBeDefined();
    // (service_role's own access comes from Supabase's default privileges, which this scratch database does not replicate, so it is not asserted here.)
  });

  it('can be applied a second time without error or data loss', async () => {
    const id = await create(OWNER1, B1, 'keep me');
    await q(migrationSql('027_web_sessions.sql'));
    expect(await q(`SELECT device_label FROM web_sessions WHERE id='${id}'`)).toBe('keep me');
  });

  it('rolls back with the documented steps and re-applies cleanly', async () => {
    await q(`DROP FUNCTION create_web_session(UUID,UUID,TEXT,INT); DROP FUNCTION revoke_web_session(UUID,UUID,TEXT); DROP FUNCTION revoke_all_web_sessions(UUID,UUID,TEXT); DROP FUNCTION touch_web_session(UUID);
      DROP TABLE web_sessions; ALTER TABLE business_users DROP COLUMN sessions_valid_after;`);
    expect(await q(`SELECT count(*) FROM information_schema.tables WHERE table_name='web_sessions'`)).toBe('0');
    await q(migrationSql('027_web_sessions.sql'));
    expect((await create(OWNER1, B1))).toMatch(/^[0-9a-f-]{36}$/);
  });
});
