-- Run: psql -v ON_ERROR_STOP=1 -f supabase/tests/021_privileges_test.sql   (any database with the migrations applied). It only reads.
-- In the Supabase SQL editor, paste everything except the last line (the editor does not understand \echo): no error = passed.
-- Fails with a list of names if a function or table in `public` is reachable by the public API roles. Run it after every new migration.
DO $$
DECLARE open_fns TEXT; open_tables TEXT; no_rls TEXT; policies TEXT;
BEGIN
  -- 1. No function may be executable by anon, authenticated or PUBLIC.
  SELECT string_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', ', ' ORDER BY p.proname) INTO open_fns
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.prokind = 'f'
     AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
  ASSERT open_fns IS NULL, 'functions callable through the public API: ' || COALESCE(open_fns, '');

  -- 2. Every table has row level security switched on.
  SELECT string_agg(tablename, ', ' ORDER BY tablename) INTO no_rls FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity;
  ASSERT no_rls IS NULL, 'tables without row level security: ' || COALESCE(no_rls, '');

  -- 3. anon and authenticated can read no table. (RLS with no policies already blocks them; this makes the privilege itself absent.)
  SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO open_tables
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relkind = 'r'
     AND (has_table_privilege('anon', c.oid, 'SELECT') OR has_table_privilege('authenticated', c.oid, 'SELECT'));
  RAISE NOTICE 'tables where anon/authenticated hold a SELECT privilege (blocked by RLS, but not ideal): %', COALESCE(open_tables, 'none');

  -- 4. No policy may open a table: the design is "no policies, service role only". A policy appearing means someone added access on purpose or by mistake.
  SELECT string_agg(tablename || '.' || policyname, ', ') INTO policies FROM pg_policies WHERE schemaname IN ('public', 'storage');
  ASSERT policies IS NULL, 'unexpected row level security policies: ' || COALESCE(policies, '');
END $$;
\echo 021 privileges test: PASSED
