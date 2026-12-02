-- STAGING ONLY. READ-ONLY: changes nothing. Paste into the Supabase SQL editor of the STAGING project and run. It returns ONE row of JSON: send it back.
-- Purpose: what the schema, roles, privileges and migration history of this project actually are, before migrations 024-026 are applied.
SELECT jsonb_pretty(jsonb_build_object(
  'project_check', jsonb_build_object('database', current_database(), 'server_version', current_setting('server_version'), 'timezone', current_setting('TimeZone'), 'max_connections', current_setting('max_connections')),
  'roles', (SELECT jsonb_agg(jsonb_build_object('role', rolname, 'superuser', rolsuper, 'bypass_rls', rolbypassrls, 'can_login', rolcanlogin) ORDER BY rolname) FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role', 'postgres', 'authenticator')),
  'extensions', (SELECT jsonb_agg(extname || ' ' || extversion ORDER BY extname) FROM pg_extension),
  'public_tables', (SELECT jsonb_agg(jsonb_build_object('table', c.relname, 'rls', c.relrowsecurity, 'approx_rows', c.reltuples::bigint) ORDER BY c.relname) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r'),
  'policies', (SELECT COALESCE(jsonb_agg(schemaname || '.' || tablename || '.' || policyname), '[]'::jsonb) FROM pg_policies WHERE schemaname IN ('public', 'storage')),
  'public_functions', (SELECT jsonb_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' ORDER BY p.proname) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prokind = 'f'),
  'functions_callable_by_anon_or_authenticated', (SELECT COALESCE(jsonb_agg(p.proname ORDER BY p.proname), '[]'::jsonb) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prokind = 'f' AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))),
  'default_privileges_for_new_functions', (SELECT COALESCE(jsonb_agg(defaclacl::text), '[]'::jsonb) FROM pg_default_acl WHERE defaclobjtype = 'f'),
  'migration_objects_already_present', jsonb_build_object(
    'processed_messages.claimed_by', EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'processed_messages' AND column_name = 'claimed_by'),
    'usage_ops_table', to_regclass('public.usage_ops') IS NOT NULL,
    'video_jobs.op_key', EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'video_jobs' AND column_name = 'op_key'),
    'quotes.op_key', EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'quotes' AND column_name = 'op_key'),
    'migration_022_column', EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'businesses' AND column_name = 'staff_can_record_expenses_and_restock'),
    'refund_flyer_function', EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'refund_flyer')),
  'processed_messages_columns', (SELECT jsonb_agg(column_name || ' ' || data_type || CASE WHEN is_nullable = 'NO' THEN ' NOT NULL' ELSE '' END ORDER BY ordinal_position) FROM information_schema.columns WHERE table_name = 'processed_messages' AND table_schema = 'public'),
  'migration_history_table', CASE WHEN to_regclass('supabase_migrations.schema_migrations') IS NULL THEN 'none: migrations here are applied by hand' ELSE 'present' END,
  'storage_buckets', (SELECT COALESCE(jsonb_agg(id ORDER BY id), '[]'::jsonb) FROM storage.buckets)
)) AS staging_inspection;
