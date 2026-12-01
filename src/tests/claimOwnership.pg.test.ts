/**
 * Migration 024 against REAL PostgreSQL (a throw-away cluster with every migration applied; see helpers/pgScratch.ts).
 * Establishes: the column is additive and nullable, existing rows survive, old-style inserts still work, concurrent claims of one message id have
 * exactly one winner whose token is the one stored, and the migration is re-runnable and reversible.
 * It does NOT test the application code (that is inboundClaim.test.ts + inboundKill.redis.test.ts); it tests what the database guarantees.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrationSql, pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

describe.skipIf(!pgAvailable())('migration 024 on real PostgreSQL', () => {
  let pg: ScratchPg;
  beforeAll(async () => { pg = await startScratchPg(); }, 120_000);
  afterAll(async () => { await pg?.stop(); });

  it('adds a nullable TEXT column with no default', async () => {
    expect(await pg.sql(`SELECT data_type || '/' || is_nullable || '/' || COALESCE(column_default, 'none') FROM information_schema.columns WHERE table_name='processed_messages' AND column_name='claimed_by'`)).toBe('text/YES/none');
  });
  it('an OLD-style insert (no claimed_by, as the previous code does) still works and stores NULL', async () => {
    await pg.sql(`INSERT INTO processed_messages (wa_message_id) VALUES ('legacy-1')`);
    expect(await pg.sql(`SELECT COALESCE(claimed_by, 'NULL') FROM processed_messages WHERE wa_message_id='legacy-1'`)).toBe('NULL');
  });
  it('a duplicate message id is refused with the unique-violation code the application checks (23505)', async () => {
    await pg.sql(`INSERT INTO processed_messages (wa_message_id, claimed_by) VALUES ('dup-1', 'T1')`);
    const [r] = await pg.parallel([`INSERT INTO processed_messages (wa_message_id, claimed_by) VALUES ('dup-1', 'T2')`]);
    expect(r!.ok).toBe(false); expect(r!.out).toMatch(/duplicate key|23505/);
    expect(await pg.sql(`SELECT claimed_by FROM processed_messages WHERE wa_message_id='dup-1'`)).toBe('T1');   // the loser did not overwrite the owner
  });
  it('30 concurrent claims of ONE message id (30 separate sessions): exactly one wins and its token is the stored owner', async () => {
    const tokens = Array.from({ length: 30 }, (_, i) => `tok-${i}`);
    const results = await pg.parallel(tokens.map((t) => `INSERT INTO processed_messages (wa_message_id, claimed_by) VALUES ('race-1', '${t}')`));
    const winners = results.map((r, i) => (r.ok ? i : -1)).filter((i) => i >= 0);
    expect(winners.length).toBe(1);
    expect(await pg.sql(`SELECT claimed_by FROM processed_messages WHERE wa_message_id='race-1'`)).toBe(tokens[winners[0]!]);
    expect(await pg.sql(`SELECT count(*) FROM processed_messages WHERE wa_message_id='race-1'`)).toBe('1');
  }, 60_000);
  it('CONTROL: the same race against a table WITHOUT the primary key lets every session in, so the check above can fail', async () => {
    await pg.sql(`CREATE TABLE pm_control (wa_message_id TEXT, claimed_by TEXT)`);
    const results = await pg.parallel(Array.from({ length: 10 }, (_, i) => `INSERT INTO pm_control VALUES ('race-2', 'tok-${i}')`));
    expect(results.filter((r) => r.ok).length).toBe(10);
  });
  it('the migration is re-runnable (IF NOT EXISTS) and does not disturb existing data', async () => {
    const before = await pg.sql(`SELECT count(*) FROM processed_messages`);
    await pg.sql(migrationSql('024_processed_messages_claimed_by.sql'));
    expect(await pg.sql(`SELECT count(*) FROM processed_messages`)).toBe(before);
    expect(await pg.sql(`SELECT claimed_by FROM processed_messages WHERE wa_message_id='dup-1'`)).toBe('T1');
  });
  it('ROLLBACK works: dropping the column leaves the table working for the old code, and the migration can be applied again', async () => {
    await pg.sql(`ALTER TABLE processed_messages DROP COLUMN IF EXISTS claimed_by`);
    await pg.sql(`INSERT INTO processed_messages (wa_message_id) VALUES ('after-rollback')`);
    expect(await pg.sql(`SELECT count(*) FROM processed_messages WHERE wa_message_id='after-rollback'`)).toBe('1');
    await pg.sql(migrationSql('024_processed_messages_claimed_by.sql'));
    expect(await pg.sql(`SELECT count(*) FROM information_schema.columns WHERE table_name='processed_messages' AND column_name='claimed_by'`)).toBe('1');
  });
  it('applied to a table that already holds many rows: nothing is rewritten or lost, old rows read as NULL', async () => {
    const big = await startScratchPg({ migrations: ['001_init_schema.sql'] });
    try {
      await big.sql(`INSERT INTO processed_messages (wa_message_id) SELECT 'old-' || g FROM generate_series(1, 50000) g`);
      await big.sql(migrationSql('024_processed_messages_claimed_by.sql'));
      expect(await big.sql(`SELECT count(*) FROM processed_messages`)).toBe('50000');
      expect(await big.sql(`SELECT count(*) FROM processed_messages WHERE claimed_by IS NULL`)).toBe('50000');
    } finally { await big.stop(); }
  }, 120_000);
});
