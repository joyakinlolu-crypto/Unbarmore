/**
 * Does the Redis the bot uses keep what Unbarmore stores in it? Queued messages, photos in flight, "already sent" markers and pending refunds live there.
 * Checked on every start (so every deploy), and the owner is told on WhatsApp in plain words if the setup is unsafe. Read-only: it only READS settings.
 * Managed Redis services that forbid reading settings answer "unknown": that is logged, never alerted (no false alarms).
 */
import type { Redis } from 'ioredis';

export interface RedisFacts { configReadable: boolean; aofEnabled: boolean | null; save: string | null; policy: string | null; role: string | null }
export interface RedisProblem { code: 'no_persistence' | 'snapshots_only' | 'evicts' | 'not_master'; title: string; detail: string }

const kv = (txt: string): Record<string, string> => Object.fromEntries(txt.split(/\r?\n/).filter((l) => l.includes(':')).map((l) => { const i = l.indexOf(':'); return [l.slice(0, i), l.slice(i + 1)]; }));

export async function readRedisFacts(r: Pick<Redis, 'info' | 'config'>): Promise<RedisFacts> {
  const pers = kv(await r.info('persistence')), repl = kv(await r.info('replication'));
  const facts: RedisFacts = { configReadable: true, aofEnabled: pers.aof_enabled === undefined ? null : pers.aof_enabled === '1', save: null, policy: null, role: repl.role ?? null };
  try {
    facts.policy = String(((await r.config('GET', 'maxmemory-policy')) as string[])[1] ?? '') || null;
    facts.save = String(((await r.config('GET', 'save')) as string[])[1] ?? '');
  } catch { facts.configReadable = false; }
  return facts;
}

export function evaluateRedisFacts(f: RedisFacts): RedisProblem[] {
  const out: RedisProblem[] = [];
  if (f.aofEnabled === false) {
    const snapshots = !f.configReadable || !!f.save; // when settings can't be read we can't prove snapshots are off: use the milder wording
    out.push(snapshots
      ? { code: 'snapshots_only', title: 'Redis only saves occasional snapshots', detail: 'If Redis restarts, the last few minutes of queued messages, photos and "already sent" markers can be lost. Fix: in Railway open the Redis service, turn on AOF (appendonly yes, appendfsync everysec), and make sure it has a volume.' }
      : { code: 'no_persistence', title: 'Redis does NOT save to disk', detail: 'A Redis restart loses every queued message, photo batch and "already sent" marker, and can send customers duplicates. Fix: in Railway open the Redis service, turn on AOF (appendonly yes) and attach a volume.' });
  }
  if (f.configReadable && f.policy && f.policy !== 'noeviction') {
    out.push({ code: 'evicts', title: `Redis may silently delete queued jobs (policy ${f.policy})`, detail: 'When memory fills, this setting throws away keys instead of refusing new ones. Set maxmemory-policy to noeviction.' });
  }
  if (f.role && f.role !== 'master') out.push({ code: 'not_master', title: `The bot is connected to a Redis replica (role ${f.role})`, detail: 'A replica cannot take writes safely. Point REDIS_URL at the primary.' });
  return out;
}

/** Run at start-up. `raise` is the WhatsApp alert; a failure to check must never stop the bot from starting. */
export async function checkRedisSafety(
  r: Pick<Redis, 'info' | 'config'>,
  raise: (title: string, detail: string, key: string) => Promise<unknown>,
  log: (msg: string) => void = console.log,
): Promise<RedisProblem[]> {
  try {
    const facts = await readRedisFacts(r);
    if (!facts.configReadable) log('[redis-safety] settings not readable on this Redis service: cannot check eviction/saving (persistence flag: ' + String(facts.aofEnabled) + ')');
    const problems = evaluateRedisFacts(facts);
    if (!problems.length) log(`[redis-safety] ok (aof=${String(facts.aofEnabled)}, policy=${facts.policy ?? 'unknown'}, role=${facts.role ?? 'unknown'})`);
    for (const p of problems) { log(`[redis-safety] PROBLEM ${p.code}: ${p.title}`); await raise(p.title, p.detail, p.code); }
    return problems;
  } catch (e) { log('[redis-safety] check could not run: ' + String((e as Error)?.message ?? e).slice(0, 160)); return []; }
}
