/**
 * A throw-away REAL PostgreSQL for tests: initdb in a temp dir, start on a private port + unix socket, create the Supabase roles and the
 * storage stub that migration 001 expects, then apply every file in supabase/migrations (in order, drafts excluded).
 * Postgres refuses to run as root, so under root the commands run as the `postgres` OS user (`runuser`).
 * `pgAvailable()` is false when no PostgreSQL 14+ binaries are installed: the real-database tests then skip, loudly, instead of passing.
 */
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const BIN_DIRS = ['/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/15/bin', '/usr/lib/postgresql/14/bin'];
const binDir = BIN_DIRS.find((d) => existsSync(path.join(d, 'initdb')));
const psqlBin = ['/usr/bin/psql', '/usr/local/bin/psql'].find(existsSync);
export const pgAvailable = (): boolean => !!binDir && !!psqlBin;

const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const wrap = (cmd: string, args: string[]): [string, string[]] => (asRoot ? ['runuser', ['-u', 'postgres', '--', cmd, ...args]] : [cmd, args]);

export interface ScratchPg {
  dir: string; port: number;
  /** Runs SQL and returns the plain (unaligned, tuples-only) text output. Throws on any SQL error. */
  sql(query: string): Promise<string>;
  /** Runs several statements at the same moment, each in its own session (its own psql process). */
  parallel(queries: string[]): Promise<{ ok: boolean; out: string }[]>;
  stop(): Promise<void>;
}

const MIGRATION_DIR = path.resolve(import.meta.dirname, '../../../supabase/migrations');

export async function startScratchPg(opts: { migrations?: 'all' | string[] } = {}): Promise<ScratchPg> {
  if (!pgAvailable()) throw new Error('PostgreSQL binaries not found');
  const dir = mkdtempSync(path.join(tmpdir(), 'unbarmore-pg-'));
  chmodSync(dir, 0o755);
  if (asRoot) execFileSync('chown', ['postgres', dir]);
  const port = 45000 + Math.floor(Math.random() * 10000);
  const pgctl = path.join(binDir!, 'pg_ctl');
  await run(...wrap(path.join(binDir!, 'initdb'), ['-D', `${dir}/data`, '-A', 'trust', '-U', 'postgres']));
  await run(...wrap(pgctl, ['-D', `${dir}/data`, '-o', `-p ${port} -k ${dir} -c listen_addresses='' -c fsync=off -c max_connections=200`, '-l', `${dir}/log`, '-w', 'start']));
  const base = ['-h', dir, '-p', String(port), '-U', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-tA'];
  const sql = async (query: string) => (await run(psqlBin!, [...base, '-c', query])).stdout.trim();
  const file = async (f: string) => { await run(psqlBin!, [...base, '-f', f]); };
  await sql(`CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
    CREATE SCHEMA storage; CREATE TABLE storage.buckets (id TEXT PRIMARY KEY, name TEXT, public BOOLEAN, file_size_limit BIGINT, allowed_mime_types TEXT[]);`);
  const files = opts.migrations && opts.migrations !== 'all' ? opts.migrations
    : readdirSync(MIGRATION_DIR).filter((f) => /^\d{3}_.*\.sql$/.test(f) && !/DRAFT/i.test(f)).sort();
  for (const f of files) {
    try { await file(path.join(MIGRATION_DIR, f)); } catch (e) { throw new Error(`migration ${f} failed: ${String((e as { stderr?: string }).stderr ?? e).slice(0, 400)}`); }
  }
  return {
    dir, port, sql,
    parallel: (queries) => Promise.all(queries.map((q) => run(psqlBin!, [...base, '-c', q]).then((r) => ({ ok: true, out: r.stdout.trim() }), (e: { stderr?: string; stdout?: string }) => ({ ok: false, out: String(e.stderr ?? e.stdout ?? e) })))),
    stop: async () => {
      await run(...wrap(pgctl, ['-D', `${dir}/data`, '-m', 'immediate', '-w', 'stop'])).catch(() => undefined);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
/** Calls a database function the way PostgREST does (named arguments) and returns its JSON result: lets the fake API forward rpc calls to REAL Postgres. */
export async function pgRpc(pg: ScratchPg, name: string, args: Record<string, unknown>): Promise<unknown> {
  const lit = (v: unknown): string => (Array.isArray(v) ? `ARRAY[${v.map((x) => lit(x)).join(', ')}]::text[]` : v === null || v === undefined ? 'NULL' : typeof v === 'number' || typeof v === 'boolean' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
  const list = Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}`).join(', ');
  try { const out = await pg.sql(`SELECT to_json(${name}(${list}))`); return out === '' || out === 'null' ? null : JSON.parse(out); }
  catch (e) {
    const msg = String((e as { stderr?: string }).stderr ?? e);
    return { __httpError: { status: /does not exist/.test(msg) ? 404 : 400, body: { code: /does not exist/.test(msg) ? 'PGRST202' : 'P0001', message: msg.slice(0, 300), details: null, hint: null } } };
  }
}
export const migrationSql = (name: string): string => readFileSync(path.join(MIGRATION_DIR, name), 'utf8');
