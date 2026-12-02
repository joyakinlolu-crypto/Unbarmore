#!/usr/bin/env node
/**
 * Read-only check of a Redis server against what Unbarmore needs: queued jobs, photo batches in flight, "already sent" markers and pending settlements live
 * in Redis, so it must (1) persist to disk, (2) NEVER evict keys, (3) have memory headroom, (4) be the master.
 *   node scripts/redis-check.mjs  [redis-url]            (default: $REDIS_URL)
 * Run it where the Railway Redis is reachable (the Redis service's "Connect" tab gives a public URL; or `railway run node scripts/redis-check.mjs`).
 * It only reads settings, and writes ONE key `unbarmore:redis-check` (expires in 60 s) to prove the server accepts writes.
 */
import { Redis } from 'ioredis';
const url = process.argv[2] ?? process.env.REDIS_URL;
if (!url) { console.error('give a redis url or set REDIS_URL'); process.exit(2); }
const r = new Redis(url, { maxRetriesPerRequest: 1, connectTimeout: 8000, lazyConnect: true });
const out = []; const add = (name, status, detail) => out.push({ check: name, status, detail });
const kv = (txt) => Object.fromEntries(txt.split(/\r?\n/).filter((l) => l.includes(':')).map((l) => l.split(/:(.*)/s).slice(0, 2)));
try {
  await r.connect();
  const server = kv(await r.info('server')), pers = kv(await r.info('persistence')), repl = kv(await r.info('replication')), mem = kv(await r.info('memory'));
  add('version', 'info', `${server.redis_version} (uptime ${Math.round(Number(server.uptime_in_seconds) / 3600)} h)`);
  let cfg = {};
  try { for (const k of ['appendonly', 'appendfsync', 'save', 'maxmemory', 'maxmemory-policy']) { const [, v] = await r.config('GET', k); cfg[k] = v; } } catch { cfg = null; }
  const aof = pers.aof_enabled === '1';
  add('persistence', aof ? 'PASS' : cfg && cfg.save ? 'WARN' : cfg === null ? 'UNKNOWN' : 'FAIL', `aof_enabled=${pers.aof_enabled}, save="${cfg?.save ?? '?'}", last_bgsave=${pers.rdb_last_bgsave_status}, aof_last_write=${pers.aof_last_write_status ?? 'n/a'}${!aof && cfg?.save ? '  <-- snapshots only: a crash loses everything since the last snapshot (minutes). Turn AOF on (appendonly yes).' : ''}`);
  if (aof) add('aof fsync', cfg?.appendfsync === 'always' || cfg?.appendfsync === 'everysec' ? 'PASS' : 'WARN', `appendfsync=${cfg?.appendfsync ?? '?'} (everysec risks ≤1 s of writes on a crash)`);
  add('eviction', cfg === null ? 'UNKNOWN' : cfg['maxmemory-policy'] === 'noeviction' ? 'PASS' : 'FAIL', `maxmemory-policy=${cfg?.['maxmemory-policy'] ?? '?'} (must be noeviction: any other value can silently delete queued jobs and batches)`);
  const used = Number(mem.used_memory), max = Number(cfg?.maxmemory ?? mem.maxmemory ?? 0);
  add('memory headroom', max === 0 ? 'INFO' : used / max < 0.7 ? 'PASS' : 'WARN', `used ${(used / 1048576).toFixed(1)} MB of ${max ? (max / 1048576).toFixed(0) + ' MB' : 'no limit set (the host\'s limit applies)'}`);
  add('role', repl.role === 'master' ? 'PASS' : 'FAIL', `role=${repl.role}, replicas=${repl.connected_slaves ?? 0}`);
  await r.set('unbarmore:redis-check', String(Date.now()), 'EX', 60); add('accepts writes', 'PASS', 'ok');
} catch (e) { add('connect', 'FAIL', String(e.message ?? e)); }
finally { r.disconnect(); }
for (const o of out) console.log(`${o.status.padEnd(8)} ${o.check.padEnd(16)} ${o.detail}`);
process.exit(out.some((o) => o.status === 'FAIL') ? 1 : 0);
