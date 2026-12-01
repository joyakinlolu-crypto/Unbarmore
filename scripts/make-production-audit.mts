/**
 * Generates supabase/staging/50_production_audit_readonly.sql: ONE read-only SELECT that compares a live project with the schema migrations 001-022 + 027 build
 * (the expected starting state for 024-026), checks the objects 024-026 would create for clashes, and counts a few things. Run: npx tsx scripts/make-production-audit.mts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { startScratchPg } from '../src/tests/helpers/pgScratch.js';

const G = String.raw;
const NEW_FN = ['usage_op_begin', 'consume_quota_op', 'consume_video_credit_op', 'consume_flyer_op', 'refund_op', 'refund_scope', 'settle_scope', 'settle_scope_keep'];
const NEW_FN_SIG = ['usage_op_begin(p_op text, p_scope text, p_business uuid, p_kind text, p_metric text, p_amount integer)', 'consume_quota_op(p_op text, p_scope text, p_business uuid, p_metric text, p_cap integer, p_amount integer)', 'consume_video_credit_op(p_op text, p_scope text, p_business uuid)', 'consume_flyer_op(p_op text, p_scope text, p_business uuid, p_cap integer, p_period text)', 'refund_op(p_op text, p_from_settled boolean)', 'refund_scope(p_scope text)', 'settle_scope(p_scope text)', 'settle_scope_keep(p_scope text, p_keep text[])'];
const DEPS = ['consume_quota(p_business_id uuid, p_metric text, p_cap integer, p_amount integer)', 'consume_video_credit(p_business_id uuid)', 'consume_flyer(p_business_id uuid, p_cap integer, p_period text)', 'refund_quota(p_business_id uuid, p_metric text, p_amount integer)', 'refund_video_credit(p_business_id uuid)', 'refund_flyer(p_business_id uuid, p_period text)'];

// guarded dynamic count: runs only when the table (and columns) exist, so a missing table never breaks the audit
const exists = (t: string) => `to_regclass('public.${t}') IS NOT NULL`;
const hasCol = (t: string, c: string) => `EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='${t}' AND column_name='${c}')`;
const q = (sql: string) => `(xpath('/row/c/text()', query_to_xml('${sql.replace(/'/g, "''")}', false, true, '')))[1]::text`;
const cnt = (t: string, where = 'true', needCols: string[] = []) => `CASE WHEN ${[exists(t), ...needCols.map((c) => hasCol(t, c))].join(' AND ')} THEN ${q(`select count(*) as c from public.${t} where ${where}`)}::bigint END`;

const NORM = String.raw`(SELECT string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text, ',' ORDER BY a.attname) FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attname NOT IN ('claimed_by','op_key'))`;
const CTES = G`
tbl AS (SELECT c.relname AS name, c.relrowsecurity AS rls, left(md5(coalesce(${NORM}, '')), 8) AS h FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','p')),
fn AS (SELECT p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS name, p.proname AS pname, left(md5(pg_get_functiondef(p.oid)), 8) AS h, p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prokind = 'f' AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')),
idx AS (SELECT indexname AS name, left(md5(regexp_replace(indexdef, '\s+', ' ', 'g')), 8) AS h FROM pg_indexes WHERE schemaname = 'public'),
con AS (SELECT conrelid::regclass::text || '.' || conname AS name, left(md5(pg_get_constraintdef(oid)), 8) AS h FROM pg_constraint WHERE connamespace = 'public'::regnamespace),
trg AS (SELECT tgrelid::regclass::text || '.' || tgname AS name, left(md5(pg_get_triggerdef(oid)), 8) AS h FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN (SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace)),
act AS (SELECT jsonb_build_object(
  'tables', coalesce((SELECT jsonb_object_agg(name, h) FROM tbl), '{}'), 'functions', coalesce((SELECT jsonb_object_agg(name, h) FROM fn), '{}'),
  'indexes', coalesce((SELECT jsonb_object_agg(name, h) FROM idx), '{}'), 'constraints', coalesce((SELECT jsonb_object_agg(name, h) FROM con), '{}'),
  'triggers', coalesce((SELECT jsonb_object_agg(name, h) FROM trg), '{}')) AS a)`;

export async function expected(): Promise<unknown> {
  const pg = await startScratchPg({ migrations: [] });
  try {
    for (let n = 1; n <= 4; n++) await pg.sql(readFileSync(`supabase/staging/10_bootstrap_${n}_of_4.sql`, 'utf8'));
    return JSON.parse(await pg.sql(`WITH ${CTES.trim().replace(/^\s*/, '')} SELECT a::text FROM act`));
  } finally { await pg.stop(); }
}

const q2 = (arr: string[]) => `ARRAY[${arr.map((s) => `'${s}'`).join(',')}]`;
export function build(exp: unknown): string {
  return G`-- READ-ONLY production compatibility audit for migrations 024, 025 and 026. ONE statement: it can only read. Paste it into the SQL Editor of the project you want to check.
-- It compares this project with the schema that migrations 001-022 + 027 build, checks what 024-026 would create for clashes, and counts a few things.
-- It returns counts, object names and dates only: no customer names, phone numbers or message text. Generated by scripts/make-production-audit.mts; do not edit.
WITH exp AS (SELECT $j$${JSON.stringify(exp)}$j$::jsonb AS e),${CTES},
cats(cat) AS (VALUES ('tables'),('functions'),('indexes'),('constraints'),('triggers')),
diff AS (SELECT cat,
  (SELECT coalesce(jsonb_agg(k ORDER BY k), '[]'::jsonb) FROM jsonb_object_keys(exp.e -> cat) k WHERE NOT ((act.a -> cat) ? k)) AS missing,
  (SELECT coalesce(jsonb_agg(k ORDER BY k), '[]'::jsonb) FROM jsonb_object_keys(act.a -> cat) k WHERE NOT ((exp.e -> cat) ? k) AND k !~ '(usage_ops|op_key|claimed_by)' AND k !~ '^(${NEW_FN.join('|')})\(') AS extra_unexplained,
  (SELECT coalesce(jsonb_agg(k ORDER BY k), '[]'::jsonb) FROM jsonb_each_text(exp.e -> cat) x(k, v) WHERE (act.a -> cat) ? k AND (act.a -> cat) ->> k <> v) AS changed
  FROM cats, exp, act),
changed_tables AS (SELECT coalesce(jsonb_object_agg(c.relname, (SELECT string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN ':notnull' ELSE '' END, ', ' ORDER BY a.attname) FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped)), '{}'::jsonb) AS j
  FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p') AND (c.relname IN (SELECT jsonb_array_elements_text(changed) FROM diff WHERE cat = 'tables') OR c.relname IN (SELECT jsonb_array_elements_text(extra_unexplained) FROM diff WHERE cat = 'tables'))),
deps AS (SELECT coalesce(jsonb_agg(jsonb_build_object('function', d, 'state', CASE WHEN NOT (act.a -> 'functions') ? d THEN 'MISSING' WHEN (act.a -> 'functions') ->> d <> (exp.e -> 'functions') ->> d THEN 'DIFFERS_FROM_MIGRATIONS' ELSE 'ok' END)), '[]'::jsonb) AS j
  FROM unnest(${q2(DEPS)}) d, act, exp),
newfn AS (SELECT p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS sig FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY(${q2(NEW_FN)})),
cols AS (SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public'),
mig AS (SELECT
  (SELECT jsonb_build_object('type', data_type, 'nullable', is_nullable) FROM cols WHERE table_name = 'processed_messages' AND column_name = 'claimed_by') AS claimed_by,
  (to_regclass('public.usage_ops') IS NOT NULL) AS usage_ops_exists,
  (SELECT coalesce(jsonb_agg(column_name ORDER BY column_name), '[]'::jsonb) FROM cols WHERE table_name = 'usage_ops') AS usage_ops_columns,
  (SELECT coalesce(jsonb_agg(sig ORDER BY sig), '[]'::jsonb) FROM newfn) AS ledger_functions_present,
  (SELECT jsonb_build_object('type', data_type) FROM cols WHERE table_name = 'video_jobs' AND column_name = 'op_key') AS video_jobs_op_key,
  (SELECT jsonb_build_object('type', data_type) FROM cols WHERE table_name = 'quotes' AND column_name = 'op_key') AS quotes_op_key,
  (SELECT coalesce(jsonb_agg(indexname), '[]'::jsonb) FROM pg_indexes WHERE schemaname = 'public' AND indexname IN ('video_jobs_op_key_uniq','quotes_op_key_uniq','usage_ops_scope_idx','usage_ops_open_idx')) AS indexes_present),
blockers AS (SELECT array_remove(ARRAY[
  CASE WHEN NOT ${exists('processed_messages')} THEN 'table processed_messages is missing' END,
  CASE WHEN NOT ${exists('video_jobs')} THEN 'table video_jobs is missing' END,
  CASE WHEN NOT ${exists('quotes')} THEN 'table quotes is missing' END,
  CASE WHEN NOT ${exists('businesses')} THEN 'table businesses is missing' END,
  CASE WHEN mig.claimed_by IS NOT NULL AND (mig.claimed_by ->> 'type' <> 'text' OR mig.claimed_by ->> 'nullable' <> 'YES') THEN 'processed_messages.claimed_by already exists with a different definition' END,
  CASE WHEN mig.usage_ops_exists AND NOT (mig.usage_ops_columns @> '["op_key","scope","business_id","kind","amount","state"]'::jsonb) THEN 'a table named usage_ops already exists with different columns' END,
  CASE WHEN EXISTS (SELECT 1 FROM newfn WHERE NOT (sig = ANY(${q2(NEW_FN_SIG)}))) THEN 'a function with a ledger name exists with a different signature (it would sit beside the new one)' END,
  CASE WHEN mig.video_jobs_op_key IS NOT NULL AND mig.video_jobs_op_key ->> 'type' <> 'text' THEN 'video_jobs.op_key already exists with a different type' END,
  CASE WHEN mig.quotes_op_key IS NOT NULL AND mig.quotes_op_key ->> 'type' <> 'text' THEN 'quotes.op_key already exists with a different type' END,
  CASE WHEN ${exists('video_jobs')} AND ${hasCol('video_jobs', 'op_key')} AND (${q(`select count(*) as c from (select op_key from public.video_jobs where op_key is not null group by 1 having count(*) > 1) d`)})::bigint > 0 THEN 'video_jobs.op_key has duplicate values: the unique index in 026 would fail' END,
  CASE WHEN ${exists('quotes')} AND ${hasCol('quotes', 'op_key')} AND (${q(`select count(*) as c from (select business_id, op_key from public.quotes where op_key is not null group by 1,2 having count(*) > 1) d`)})::bigint > 0 THEN 'quotes.op_key has duplicate values: the unique index in 026 would fail' END,
  CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(deps.j) x WHERE x ->> 'state' = 'MISSING') THEN 'a function the new ledger calls does not exist (see dependency_functions)' END,
  CASE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN 'role service_role does not exist (the migration grants to it)' END
], NULL) AS b FROM mig, deps)
SELECT jsonb_pretty(jsonb_build_object(
  'audit', 'read-only compatibility audit for migrations 024-026',
  'project', jsonb_build_object('database', current_database(), 'server_version', current_setting('server_version'), 'read_at_utc', to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD HH24:MI'), 'transaction_read_only', current_setting('transaction_read_only')),
  'VERDICT', jsonb_build_object('can_apply_024_026', (SELECT cardinality(b) = 0 FROM blockers), 'blockers', (SELECT to_jsonb(b) FROM blockers),
     'already_applied_in_whole_or_part', (SELECT usage_ops_exists OR claimed_by IS NOT NULL OR video_jobs_op_key IS NOT NULL OR quotes_op_key IS NOT NULL OR jsonb_array_length(ledger_functions_present) > 0 FROM mig)),
  'differences_from_expected_schema', (SELECT jsonb_object_agg(cat, jsonb_build_object('missing', missing, 'extra_not_from_024_026', extra_unexplained, 'changed_definition', changed)) FROM diff),
  'columns_of_changed_or_extra_tables', (SELECT j FROM changed_tables),
  'dependency_functions', (SELECT j FROM deps),
  'what_024_026_would_touch', (SELECT to_jsonb(mig) FROM mig),
  'permissions', jsonb_build_object(
    'functions_callable_by_anon_or_authenticated', (SELECT coalesce(jsonb_agg(name ORDER BY name), '[]'::jsonb) FROM fn WHERE has_function_privilege('anon', oid, 'EXECUTE') OR has_function_privilege('authenticated', oid, 'EXECUTE')),
    'tables_anon_or_authenticated_can_read', (SELECT coalesce(jsonb_agg(c.relname ORDER BY c.relname), '[]'::jsonb) FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND (has_table_privilege('anon', c.oid, 'SELECT') OR has_table_privilege('authenticated', c.oid, 'SELECT'))),
    'tables_without_row_level_security', (SELECT coalesce(jsonb_agg(name ORDER BY name), '[]'::jsonb) FROM tbl WHERE NOT rls),
    'row_level_security_policies', (SELECT coalesce(jsonb_agg(schemaname || '.' || tablename || '.' || policyname), '[]'::jsonb) FROM pg_policies WHERE schemaname IN ('public','storage')),
    'default_function_privileges_in_public', (SELECT coalesce(jsonb_agg(defaclacl::text), '[]'::jsonb) FROM pg_default_acl WHERE defaclobjtype = 'f')),
  'migration_history', jsonb_build_object('supabase_migrations_table', to_regclass('supabase_migrations.schema_migrations') IS NOT NULL,
    'versions', CASE WHEN to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN ${q(`select string_agg(version, ',' order by version) as c from supabase_migrations.schema_migrations`)} END),
  'data_counts', jsonb_build_object(
    'businesses', ${cnt('businesses')}, 'processed_messages', ${cnt('processed_messages')}, 'quotes', ${cnt('quotes')}, 'video_jobs', ${cnt('video_jobs')},
    'video_jobs_not_finished', ${cnt('video_jobs', "status not in ('done','failed','completed','sent','delivered','cancelled')", ['status'])},
    'video_jobs_by_status', CASE WHEN ${exists('video_jobs')} AND ${hasCol('video_jobs', 'status')} THEN (${q(`select coalesce(jsonb_object_agg(status, n), '{}'::jsonb)::text as c from (select status::text as status, count(*) as n from public.video_jobs group by 1) s`)})::jsonb END,
    'negative_video_credits', ${cnt('businesses', 'video_credits < 0', ['video_credits'])},
    'negative_videos_used', ${cnt('businesses', 'videos_used_this_month < 0', ['videos_used_this_month'])},
    'customer_messages_last_10_min', ${cnt('whatsapp_sessions', "last_inbound_at > now() - interval '10 minutes'", ['last_inbound_at'])},
    'customer_messages_last_24_h', ${cnt('whatsapp_sessions', "last_inbound_at > now() - interval '24 hours'", ['last_inbound_at'])}),
  'size', jsonb_build_object('database_mb', round(pg_database_size(current_database()) / 1048576.0, 1),
    'largest_tables', (SELECT coalesce(jsonb_agg(jsonb_build_object('table', relname, 'approx_rows', reltuples::bigint, 'mb', round(pg_total_relation_size(oid) / 1048576.0, 2))), '[]'::jsonb) FROM (SELECT oid, relname, reltuples FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY pg_total_relation_size(oid) DESC LIMIT 5) t))
)) AS production_audit
FROM blockers, mig, deps, diff d0 WHERE d0.cat = 'tables';
`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const sql = build(await expected());
  writeFileSync('supabase/staging/50_production_audit_readonly.sql', sql);
  console.log('written', Buffer.byteLength(sql), 'bytes');
}
