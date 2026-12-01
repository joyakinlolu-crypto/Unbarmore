/**
 * The window between "migrations 024-026 applied" and "new bot deployed": the OLD bot is still running. This proves, on a real PostgreSQL built from the
 * expected production starting state (001-022 + 027), that applying 024-026 changes NOTHING the old bot depends on: every existing function is
 * byte-identical, every existing column/constraint/index is unchanged, and the only additions are the new table, three nullable columns, 8 new functions
 * and their indexes. Plus: the old bot's own kinds of writes still work, and the old duplicate-message behaviour is unchanged.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrationSql, pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const parts = [1, 2, 3, 4].map((n) => readFileSync(path.resolve(`supabase/staging/10_bootstrap_${n}_of_4.sql`), 'utf8'));
// every database function the currently deployed bot (main) calls, from `git grep ".rpc('...')" src`
const OLD_BOT_RPCS = ['add_video_credits', 'apply_subscription_payment', 'confirm_batch', 'consume_flyer', 'consume_quota', 'consume_video_credit', 'decide_payout', 'downgrade_expired', 'expenses_by_category', 'extend_boost', 'issue_admin_token', 'issue_magic_token', 'ledger_summary', 'log_ai_usage', 'purge_old_magic_tokens', 'refund_flyer', 'refund_quota', 'refund_video_credit', 'request_payout', 'reset_monthly_usage', 'top_products', 'undo_batch'];

const snapshot = async (pg: ScratchPg) => ({
  functions: await pg.sql(`SELECT coalesce(json_object_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', md5(pg_get_functiondef(p.oid))), '{}') FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')`).then(JSON.parse) as Record<string, string>,
  columns: await pg.sql(`SELECT coalesce(json_object_agg(table_name || '.' || column_name, data_type || ':' || is_nullable || ':' || coalesce(column_default, '')), '{}') FROM information_schema.columns WHERE table_schema = 'public'`).then(JSON.parse) as Record<string, string>,
  constraints: await pg.sql(`SELECT coalesce(json_object_agg(conrelid::regclass::text || '.' || conname, md5(pg_get_constraintdef(oid))), '{}') FROM pg_constraint WHERE connamespace = 'public'::regnamespace`).then(JSON.parse) as Record<string, string>,
  indexes: await pg.sql(`SELECT coalesce(json_object_agg(indexname, md5(indexdef)), '{}') FROM pg_indexes WHERE schemaname = 'public'`).then(JSON.parse) as Record<string, string>,
  rls: await pg.sql(`SELECT coalesce(json_object_agg(relname, relrowsecurity), '{}') FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'`).then(JSON.parse) as Record<string, boolean>,
});
const added = (before: Record<string, unknown>, after: Record<string, unknown>) => Object.keys(after).filter((k) => !(k in before)).sort();
const changed = (before: Record<string, unknown>, after: Record<string, unknown>) => Object.keys(before).filter((k) => JSON.stringify(after[k]) !== JSON.stringify(before[k]));

describe.skipIf(!pgAvailable())('old bot vs migrations 024-026 (the window between applying them and deploying)', () => {
  let pg: ScratchPg; let before: Awaited<ReturnType<typeof snapshot>>; let after: typeof before;
  beforeAll(async () => {
    pg = await startScratchPg({ migrations: [] });
    for (const p of parts) await pg.sql(p);
    before = await snapshot(pg);
    for (const f of ['024_processed_messages_claimed_by.sql', '025_usage_ledger.sql', '026_operation_keys.sql']) await pg.sql(migrationSql(f));
    after = await snapshot(pg);
  }, 120_000);
  afterAll(async () => { await pg?.stop(); });

  it('changes NOTHING that already existed: functions, columns, constraints, indexes, row-level security', () => {
    expect(changed(before.functions, after.functions)).toEqual([]);
    expect(changed(before.columns, after.columns)).toEqual([]);
    expect(changed(before.constraints, after.constraints)).toEqual([]);
    expect(changed(before.indexes, after.indexes)).toEqual([]);
    expect(changed(before.rls, after.rls)).toEqual([]);
  });
  it('adds exactly: 3 nullable columns, the usage_ops table, 8 functions, 4 indexes (+ the table\'s own keys)', () => {
    expect(added(before.columns, after.columns).filter((c) => !c.startsWith('usage_ops.'))).toEqual(['processed_messages.claimed_by', 'quotes.op_key', 'video_jobs.op_key']);
    for (const c of ['processed_messages.claimed_by', 'quotes.op_key', 'video_jobs.op_key']) expect(after.columns[c]).toMatch(/:YES:$/);   // nullable, no default
    expect(added(before.functions, after.functions).map((f) => f.split('(')[0]).sort()).toEqual(['consume_flyer_op', 'consume_quota_op', 'consume_video_credit_op', 'refund_op', 'refund_scope', 'settle_scope', 'settle_scope_keep', 'usage_op_begin']);
    expect(added(before.indexes, after.indexes).filter((i) => !i.startsWith('usage_ops_pkey'))).toEqual(['quotes_op_key_uniq', 'usage_ops_open_idx', 'usage_ops_scope_idx', 'video_jobs_op_key_uniq']);
    expect(added(before.rls, after.rls)).toEqual(['usage_ops']); expect(after.rls.usage_ops).toBe(true);
  });
  it('every database function the deployed bot calls still exists', async () => {
    const present = (await pg.sql(`SELECT json_agg(DISTINCT proname) FROM pg_proc WHERE pronamespace = 'public'::regnamespace`).then(JSON.parse)) as string[];
    expect(OLD_BOT_RPCS.filter((f) => !present.includes(f))).toEqual([]);
  });
  it('the old bot\'s own writes still work and old duplicate handling is unchanged', async () => {
    const B = '00000000-0000-4000-8000-0000000000aa';
    await pg.sql(`INSERT INTO businesses (id, name, owner_phone) VALUES ('${B}', 'Old Bot Shop', '2348000000aa')`);
    await pg.sql(`INSERT INTO processed_messages (wa_message_id) VALUES ('wamid.old1')`);                         // exactly what db/supabase.ts does
    await expect(pg.sql(`INSERT INTO processed_messages (wa_message_id) VALUES ('wamid.old1')`)).rejects.toThrow(/23505|duplicate key/);
    expect(await pg.sql(`SELECT claimed_by IS NULL FROM processed_messages WHERE wa_message_id='wamid.old1'`)).toBe('t');
    await pg.sql(`INSERT INTO quotes (business_id, quote_no, lines, total_ngn) VALUES ('${B}', 1, '[]', 0)`);       // no op_key, like the old flow
    await pg.sql(`INSERT INTO quotes (business_id, quote_no, lines, total_ngn) VALUES ('${B}', 2, '[]', 0)`);       // two rows with NULL op_key must not collide
    expect(await pg.sql(`SELECT count(*) FROM quotes WHERE business_id='${B}'`)).toBe('2');
    expect(await pg.sql(`SELECT consume_video_credit('${B}')`)).toMatch(/^[tf]$/);                                // an old function still runs
    await pg.sql(`DELETE FROM businesses WHERE id='${B}'; DELETE FROM processed_messages`);
  });
});
