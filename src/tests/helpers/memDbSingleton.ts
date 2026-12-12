import { makeMemDb } from './memDb.js';
/** One shared in-memory database per test file, so the production code (through a mocked '../db/supabase.js') and the test see the same tables. */
export const mem = makeMemDb();
