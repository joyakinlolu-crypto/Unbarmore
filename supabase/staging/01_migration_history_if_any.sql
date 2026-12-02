-- STAGING ONLY. READ-ONLY. Run ONLY if 00_inspect_readonly.sql says migration_history_table = "present". Returns the versions recorded by the Supabase CLI.
SELECT version, name FROM supabase_migrations.schema_migrations ORDER BY version DESC LIMIT 40;
