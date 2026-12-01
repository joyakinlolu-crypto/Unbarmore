/** The read-only function/migration check (51_function_check_readonly.sql) on scratch databases: identical, CRLF-pasted, hand-edited, partly applied. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { migrationSql, pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const rd = (p: string) => readFileSync(path.resolve(p), 'utf8');
const check = rd('supabase/staging/51_function_check_readonly.sql');
const parts = [1, 2, 3, 4].map((n) => rd(`supabase/staging/10_bootstrap_${n}_of_4.sql`));
const NEW = ['024_processed_messages_claimed_by.sql', '025_usage_ledger.sql', '026_operation_keys.sql'];
const dbs: ScratchPg[] = [];
afterAll(async () => { for (const d of dbs) await d.stop(); });
async function build(transform: (s: string) => string = (s) => s): Promise<ScratchPg> {
  const pg = await startScratchPg({ migrations: [] }); dbs.push(pg);
  for (const p of parts) await pg.sql(transform(p));
  for (const f of NEW) await pg.sql(transform(migrationSql(f)));
  return pg;
}
const run = async (pg: ScratchPg): Promise<any> => JSON.parse(await pg.sql(`BEGIN READ ONLY; ${check} COMMIT;`));

describe.skipIf(!pgAvailable())('function + migration completeness check', () => {
  it('is one read-only statement, no write verbs in code or in its dynamic SQL, and exposes no customer data', async () => {
    const code = check.split('\n').filter((l) => !l.startsWith('--')).join('\n').replace(/\$j\$[\s\S]*?\$j\$/g, '');
    const noStr = code.replace(/'(?:[^']|'')*'/g, "''");
    expect(noStr).not.toMatch(/\b(insert|update|delete|drop|create|alter|truncate|grant|revoke|vacuum|copy|call|execute|set|do)\b/i);
    expect((noStr.match(/;/g) ?? []).length).toBe(1);
    for (const s of code.match(/'(?:[^']|'')*'/g) ?? []) if (/\bselect\b/i.test(s)) expect(s).not.toMatch(/\b(insert|update|delete|drop|create|alter|truncate)\b/i);
  });

  it('exactly the expected state: every function IDENTICAL, all three migrations FULLY applied, project identified by its counts', async () => {
    const pg = await build(); const r = await run(pg);
    expect(r.FUNCTIONS).toMatchObject({ total_expected: 40, identical: 40, same_code_only_line_endings_or_spaces_differ: 0, DIFFERENT_CODE: [], MISSING: [], not_in_expected_set: [], carriage_returns_found_in_function_bodies: 0 });
    expect(r.SIX_DEPENDENCY_FUNCTIONS.map((d: any) => d.status)).toEqual(Array(6).fill('IDENTICAL'));
    expect(r.SIX_DEPENDENCY_FUNCTIONS.map((d: any) => d.source_if_not_identical)).toEqual(Array(6).fill(null));   // code is shown only when it differs
    expect(r.MIGRATIONS_FULLY_APPLIED.all_three_fully_applied).toBe(true);
    expect(r.WHICH_PROJECT_IS_THIS).toMatchObject({ businesses: 0, transactions: 0, customers: 0 });
    expect(r.project.transaction_read_only).toBe('on');
  });

  it('SQL pasted with Windows line endings: all functions flagged as "same code, different line endings", none as changed code', async () => {
    const pg = await build((s) => s.replace(/\n/g, '\r\n')); const r = await run(pg);
    expect(r.FUNCTIONS.DIFFERENT_CODE).toEqual([]); expect(r.FUNCTIONS.MISSING).toEqual([]);
    expect(r.FUNCTIONS.same_code_only_line_endings_or_spaces_differ).toBe(40);
    expect(r.FUNCTIONS.carriage_returns_found_in_function_bodies).toBeGreaterThan(0);
    expect(r.FUNCTIONS.functions_containing_carriage_returns).toBe(40);
    expect(r.SIX_DEPENDENCY_FUNCTIONS.every((d: any) => d.status === 'SAME_CODE_DIFFERENT_LINE_ENDINGS_OR_SPACES' && d.source_if_not_identical)).toBe(true);
    expect(r.MIGRATIONS_FULLY_APPLIED.all_three_fully_applied).toBe(true);
  });

  it('a REAL edit is caught as different code, and the source is shown only for the six dependency functions', async () => {
    const pg = await build();
    await pg.sql(`CREATE OR REPLACE FUNCTION refund_flyer(p_business_id UUID, p_period TEXT) RETURNS VOID LANGUAGE sql AS $$ SELECT 1 $$`);
    const r = await run(pg);
    expect(r.FUNCTIONS.DIFFERENT_CODE.join()).toMatch(/refund_flyer/);
    const dep = r.SIX_DEPENDENCY_FUNCTIONS.find((d: any) => d.function.startsWith('refund_flyer'));
    expect(dep.status).toBe('DIFFERENT_CODE'); expect(dep.source_if_not_identical).toMatch(/SELECT 1/);
    expect(r.SIX_DEPENDENCY_FUNCTIONS.filter((d: any) => d.status === 'IDENTICAL')).toHaveLength(5);
  });

  it('a settings change (SECURITY DEFINER) is "same code, different settings"; a missing function is MISSING', async () => {
    const pg = await build();
    await pg.sql(`ALTER FUNCTION consume_quota(UUID, TEXT, INT, INT) SECURITY DEFINER; DROP FUNCTION consume_flyer(UUID, INT, TEXT) CASCADE`);
    const r = await run(pg);
    expect(r.FUNCTIONS.same_code_different_settings.join()).toMatch(/consume_quota/);
    expect(r.FUNCTIONS.MISSING.join()).toMatch(/consume_flyer\(/);
  });

  it.each([
    ['024 incomplete: claimed_by has the wrong type', `ALTER TABLE processed_messages DROP COLUMN claimed_by; ALTER TABLE processed_messages ADD COLUMN claimed_by integer`, (r: any) => r.MIGRATIONS_FULLY_APPLIED['024'] === false],
    ['025 incomplete: one ledger function missing', `DROP FUNCTION settle_scope(TEXT)`, (r: any) => r.MIGRATIONS_FULLY_APPLIED['025'].all_8_functions_present_with_exact_signatures === false],
    ['025 unsafe: anon may run a ledger function', `GRANT EXECUTE ON FUNCTION refund_scope(TEXT) TO anon`, (r: any) => r.MIGRATIONS_FULLY_APPLIED['025'].outsiders_cannot_run_ledger_functions === false],
    ['025 unsafe: row-level security off', `ALTER TABLE usage_ops DISABLE ROW LEVEL SECURITY`, (r: any) => r.MIGRATIONS_FULLY_APPLIED['025'].row_level_security_on === false],
    ['025 incomplete: an index missing', `DROP INDEX usage_ops_open_idx`, (r: any) => r.MIGRATIONS_FULLY_APPLIED['025'].indexes_present === false],
    ['026 incomplete: unique index missing', `DROP INDEX video_jobs_op_key_uniq`, (r: any) => r.MIGRATIONS_FULLY_APPLIED['026'].video_jobs_unique_index_ignores_nulls === false],
    ['026 wrong: unique index that does not ignore NULLs', `DROP INDEX quotes_op_key_uniq; CREATE UNIQUE INDEX quotes_op_key_uniq ON quotes (business_id, op_key)`, (r: any) => r.MIGRATIONS_FULLY_APPLIED['026'].quotes_unique_index_ignores_nulls === false],
  ])('not fully applied: %s', async (_n, sql, flagged) => {
    const pg = await build(); await pg.sql(sql);
    const r = await run(pg);
    expect(flagged(r)).toBe(true); expect(r.MIGRATIONS_FULLY_APPLIED.all_three_fully_applied).toBe(false);
  });

  it('identifies a shop-holding project by its counts without exposing any name or number', async () => {
    const pg = await build();
    await pg.sql(`INSERT INTO businesses (id, name, owner_phone) VALUES ('00000000-0000-4000-8000-0000000000b1', 'Hidden Shop', '2348055550000'); INSERT INTO whatsapp_sessions (phone_number, last_inbound_at) VALUES ('2348055550000', now())`);
    const text = await pg.sql(`BEGIN READ ONLY; ${check} COMMIT;`);
    expect(JSON.parse(text).WHICH_PROJECT_IS_THIS.businesses).toBe(1); expect(text).not.toMatch(/Hidden Shop|2348055550000/);
  });
});
