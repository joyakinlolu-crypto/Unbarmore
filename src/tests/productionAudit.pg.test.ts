/**
 * The read-only production audit (supabase/staging/50_production_audit_readonly.sql) against scratch databases shaped like the expected starting state,
 * like staging after 024-026, and deliberately tampered with the kinds of hand-made changes the audit exists to find.
 * Proves the audit script reads correctly and flags clashes. It cannot prove anything about the real production database: someone has to run it there.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrationSql, pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const rd = (p: string) => readFileSync(path.resolve(p), 'utf8');
const audit = rd('supabase/staging/50_production_audit_readonly.sql');
const parts = [1, 2, 3, 4].map((n) => rd(`supabase/staging/10_bootstrap_${n}_of_4.sql`));
const NEW = ['024_processed_messages_claimed_by.sql', '025_usage_ledger.sql', '026_operation_keys.sql'];

describe.skipIf(!pgAvailable())('production compatibility audit script', () => {
  let pg: ScratchPg;
  const run = async (): Promise<any> => JSON.parse(await pg.sql(`BEGIN READ ONLY; ${audit} COMMIT;`));
  /** apply `sql`, audit, then undo with `undo` */
  const tampered = async (sql: string, undo: string) => { await pg.sql(sql); try { return await run(); } finally { await pg.sql(undo); } };
  beforeAll(async () => { pg = await startScratchPg({ migrations: [] }); for (const p of parts) await pg.sql(p); }, 120_000);
  afterAll(async () => { await pg?.stop(); });

  it('is one read-only statement: no write verbs outside strings and comments, and it runs inside a READ ONLY transaction', async () => {
    const code = audit.split('\n').filter((l) => !l.startsWith('--')).join('\n').replace(/\$j\$[\s\S]*?\$j\$/g, '').replace(/'(?:[^']|'')*'/g, "''");
    expect(code).not.toMatch(/\b(insert|update|delete|drop|create|alter|truncate|grant|revoke|vacuum|copy|call|execute)\b/i);
    expect(Buffer.byteLength(audit)).toBeLessThan(40_000);
    expect((await run()).project.transaction_read_only).toBe('on');
  });

  it('the expected starting state (001-022 + 027): no differences, nothing applied, can apply 024-026', async () => {
    const r = await run();
    expect(r.VERDICT).toMatchObject({ can_apply_024_026: true, blockers: [], already_applied_in_whole_or_part: false });
    for (const cat of Object.values(r.differences_from_expected_schema) as any[]) expect(cat).toEqual({ missing: [], extra_not_from_024_026: [], changed_definition: [] });
    expect(r.dependency_functions.map((d: any) => d.state)).toEqual(Array(6).fill('ok'));
    expect(r.permissions.functions_callable_by_anon_or_authenticated).toEqual([]);
    expect(r.permissions.tables_without_row_level_security).toEqual([]);
    expect(r.permissions.row_level_security_policies).toEqual([]);
    expect(r.data_counts).toMatchObject({ businesses: 0, processed_messages: 0, video_jobs: 0 });
    expect(r.size.database_mb).toBeGreaterThan(0);
  });

  it('counts real-looking data without exposing it', async () => {
    await pg.sql(`INSERT INTO businesses (id, name, owner_phone) VALUES ('00000000-0000-4000-8000-000000000001', 'Secret Shop Name', '2348011112222');
      INSERT INTO whatsapp_sessions (phone_number, last_inbound_at) VALUES ('2348011112222', now());
      INSERT INTO processed_messages (wa_message_id) VALUES ('wamid.SECRET');`);
    const text = await pg.sql(`BEGIN READ ONLY; ${audit} COMMIT;`);
    const r = JSON.parse(text);
    expect(r.data_counts).toMatchObject({ businesses: 1, processed_messages: 1, customer_messages_last_10_min: 1, customer_messages_last_24_h: 1 });
    expect(text).not.toMatch(/Secret Shop|2348011112222|wamid\.SECRET/);
    await pg.sql(`DELETE FROM processed_messages; DELETE FROM whatsapp_sessions; DELETE FROM businesses;`);
  });

  it('flags hand-made changes: extra table/column/index, changed or removed function, open permissions, RLS off, a policy', async () => {
    const r = await tampered(`CREATE TABLE manual_notes (id int); ALTER TABLE businesses ADD COLUMN nickname text; CREATE INDEX manual_idx ON businesses (name);
      CREATE OR REPLACE FUNCTION refund_flyer(p_business_id UUID, p_period TEXT) RETURNS VOID LANGUAGE sql AS $$ SELECT 1 $$;
      DROP FUNCTION consume_flyer(UUID, INTEGER, TEXT);
      GRANT EXECUTE ON FUNCTION refund_quota(UUID, TEXT, INT) TO anon; ALTER TABLE manual_notes DISABLE ROW LEVEL SECURITY;
      ALTER TABLE products ENABLE ROW LEVEL SECURITY; CREATE POLICY open ON products FOR SELECT USING (true);`,
      `DROP POLICY open ON products; DROP TABLE manual_notes; ALTER TABLE businesses DROP COLUMN nickname; DROP INDEX manual_idx;
       CREATE OR REPLACE FUNCTION refund_flyer(p_business_id UUID, p_period TEXT) RETURNS VOID LANGUAGE sql AS $$
         UPDATE businesses SET flyers_used_this_month = GREATEST(0, flyers_used_this_month - 1) WHERE id = p_business_id AND flyers_period = p_period; $$;
       REVOKE EXECUTE ON FUNCTION refund_quota(UUID, TEXT, INT) FROM anon;`);
    const d = r.differences_from_expected_schema;
    expect(d.tables.extra_not_from_024_026).toEqual(['manual_notes']);
    expect(d.tables.changed_definition).toContain('businesses');
    expect(r.columns_of_changed_or_extra_tables.businesses).toMatch(/nickname:text/);
    expect(d.indexes.extra_not_from_024_026).toEqual(['manual_idx']);
    expect(d.functions.changed_definition.join()).toMatch(/refund_flyer/);
    expect(d.functions.missing).toContain('consume_flyer(p_business_id uuid, p_cap integer, p_period text)');
    expect(r.dependency_functions.find((x: any) => x.function.startsWith('consume_flyer')).state).toBe('MISSING');
    expect(r.dependency_functions.find((x: any) => x.function.startsWith('refund_flyer')).state).toBe('DIFFERS_FROM_MIGRATIONS');
    expect(r.VERDICT.can_apply_024_026).toBe(false);
    expect(r.VERDICT.blockers.join()).toMatch(/does not exist/);
    expect(r.permissions.functions_callable_by_anon_or_authenticated.join()).toMatch(/refund_quota/);
    expect(r.permissions.tables_without_row_level_security).toContain('manual_notes');
    expect(r.permissions.row_level_security_policies.join()).toMatch(/products\.open/);
  });

  it.each([
    ['a table named usage_ops with other columns', `CREATE TABLE usage_ops (id int)`, `DROP TABLE usage_ops`, /usage_ops already exists with different columns/],
    ['claimed_by with another type', `ALTER TABLE processed_messages ADD COLUMN claimed_by integer`, `ALTER TABLE processed_messages DROP COLUMN claimed_by`, /claimed_by already exists with a different definition/],
    ['a ledger-named function with another signature', `CREATE FUNCTION refund_scope(a int, b int) RETURNS int LANGUAGE sql AS $$ SELECT 1 $$`, `DROP FUNCTION refund_scope(int, int)`, /different signature/],
    ['video_jobs.op_key with another type', `ALTER TABLE video_jobs ADD COLUMN op_key integer`, `ALTER TABLE video_jobs DROP COLUMN op_key`, /video_jobs.op_key already exists with a different type/],
    ['a missing table', `ALTER TABLE quotes RENAME TO quotes_x`, `ALTER TABLE quotes_x RENAME TO quotes`, /table quotes is missing/],
  ])('blocks: %s', async (_n, sql, undo, re) => {
    const r = await tampered(sql, undo);
    expect(r.VERDICT.can_apply_024_026).toBe(false); expect(r.VERDICT.blockers.join()).toMatch(re);
  });

  it('blocks when op_key values already exist twice (the 026 unique index would fail), and does not crash on a missing table', async () => {
    await pg.sql(`INSERT INTO businesses (id, name, owner_phone) VALUES ('00000000-0000-4000-8000-000000000009', 'x', '2348000000009'); ALTER TABLE quotes ADD COLUMN op_key text;`);
    await pg.sql(`INSERT INTO quotes (business_id, op_key, quote_no, lines, total_ngn) VALUES ('00000000-0000-4000-8000-000000000009', 'dup', 1, '[]', 0), ('00000000-0000-4000-8000-000000000009', 'dup', 2, '[]', 0)`);
    const r = await run();
    expect(r.VERDICT.blockers.join()).toMatch(/quotes.op_key has duplicate values/);
    await pg.sql(`DROP TABLE video_jobs CASCADE`);
    const r2 = await run();
    expect(r2.VERDICT.blockers.join()).toMatch(/video_jobs is missing/); expect(r2.data_counts.video_jobs).toBeNull();
  });

  it('after 024-026 are applied (like staging): recognised as already applied, no blockers, nothing unexplained', async () => {
    const p2 = await startScratchPg({ migrations: [] });
    try {
      for (const p of parts) await p2.sql(p);
      for (const f of NEW) await p2.sql(migrationSql(f));
      const r = JSON.parse(await p2.sql(`BEGIN READ ONLY; ${audit} COMMIT;`));
      expect(r.VERDICT).toMatchObject({ can_apply_024_026: true, blockers: [], already_applied_in_whole_or_part: true });
      for (const cat of Object.values(r.differences_from_expected_schema) as any[]) expect(cat).toEqual({ missing: [], extra_not_from_024_026: [], changed_definition: [] });
      expect(r.what_024_026_would_touch.ledger_functions_present).toHaveLength(8);
    } finally { await p2.stop(); }
  });
});
