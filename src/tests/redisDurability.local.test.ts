/**
 * EVIDENCE ABOUT REDIS CONFIGURATION, on throw-away local Redis servers that this test starts and kills itself. It does NOT test Railway; it shows what the
 * Railway settings must be, and why, by killing a Redis holding exactly the data Unbarmore keeps there (a queued BullMQ job, a photo batch in flight, an
 * "already sent" marker, a pending settlement) and looking at what survives.
 *   AOF on  + noeviction : everything survives a SIGKILL and a restart
 *   persistence OFF      : everything is GONE after the same kill
 *   eviction policy that evicts : keys are silently deleted under memory pressure; noeviction refuses writes loudly instead
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

const has = (() => { try { execFileSync('redis-server', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dirs: string[] = []; const procs: ChildProcess[] = [];
afterAll(() => { procs.forEach((p) => p.kill('SIGKILL')); dirs.forEach((d) => rmSync(d, { recursive: true, force: true })); });

async function start(port: number, dir: string, args: string[]): Promise<ChildProcess> {
  const p = spawn('redis-server', ['--port', String(port), '--dir', dir, '--bind', '127.0.0.1', ...args], { stdio: 'ignore' }); procs.push(p);
  for (let i = 0; i < 100; i++) { try { const c = new Redis(port, '127.0.0.1', { lazyConnect: true, maxRetriesPerRequest: 0 }); await c.connect(); await c.ping(); c.disconnect(); return p; } catch { await sleep(50); } }
  throw new Error('redis did not start');
}
const kill9 = async (p: ChildProcess) => { p.kill('SIGKILL'); await new Promise((r) => p.once('exit', r)); };
async function seed(port: number) {
  const r = new Redis(port, '127.0.0.1', { maxRetriesPerRequest: null }); const q = new Queue('drill', { connection: { host: '127.0.0.1', port } });
  await q.add('flush', { phone: '2348011112222' }, { jobId: 'job-1', delay: 3_600_000 });
  await r.rpush('img_inflight:2348011112222', '{"mediaId":"a"}'); await r.hset('img_inflight_meta:2348011112222', 'owner', 'job-1', 'batch', 'b1');
  await r.set('sent:reply:wamid.X', 'sent', 'EX', 3600); await r.hset('ledger:pending', 'msg:X', JSON.stringify({ action: 'settle', at: Date.now(), tries: 0 }));
  await q.close(); return r;
}
async function survivors(port: number) {
  const r = new Redis(port, '127.0.0.1', { maxRetriesPerRequest: null }); const q = new Queue('drill', { connection: { host: '127.0.0.1', port } });
  const out = { queuedJob: !!(await q.getJob('job-1')), photoBatch: (await r.llen('img_inflight:2348011112222')) === 1, sentMarker: (await r.get('sent:reply:wamid.X')) === 'sent', pendingSettlement: (await r.hexists('ledger:pending', 'msg:X')) === 1 };
  await q.close(); r.disconnect(); return out;
}

describe.skipIf(!has)('Redis durability (local drill)', () => {
  it('AOF + noeviction: a SIGKILL and restart lose nothing Unbarmore keeps in Redis', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rd-aof-')); dirs.push(dir); const port = 47000 + Math.floor(Math.random() * 1000);
    const p = await start(port, dir, ['--appendonly', 'yes', '--appendfsync', 'everysec', '--maxmemory-policy', 'noeviction', '--save', '']);
    const r = await seed(port); await sleep(1300); r.disconnect();                    // everysec: wait for the fsync, as a real service has long since done
    await kill9(p);
    await start(port, dir, ['--appendonly', 'yes', '--appendfsync', 'everysec', '--maxmemory-policy', 'noeviction', '--save', '']);
    expect(await survivors(port)).toEqual({ queuedJob: true, photoBatch: true, sentMarker: true, pendingSettlement: true });
  }, 40_000);

  it('NO persistence (a default memory-only Redis): the same kill loses ALL of it: queued jobs, in-flight photos, sent markers, pending settlements', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rd-none-')); dirs.push(dir); const port = 48000 + Math.floor(Math.random() * 1000);
    const flags = ['--appendonly', 'no', '--save', ''];
    const p = await start(port, dir, flags); const r = await seed(port); await sleep(300); r.disconnect(); await kill9(p);
    await start(port, dir, flags);
    expect(await survivors(port)).toEqual({ queuedJob: false, photoBatch: false, sentMarker: false, pendingSettlement: false });
  }, 40_000);

  it('an EVICTING policy silently deletes keys under memory pressure; noeviction refuses the write loudly instead', async () => {
    const fill = async (port: number) => { const r = new Redis(port, '127.0.0.1', { maxRetriesPerRequest: 0 }); await r.set('img_inflight:keep', 'x'); let err = ''; try { for (let i = 0; i < 3000; i++) await r.set(`filler:${i}`, 'y'.repeat(2000)); } catch (e) { err = String((e as Error).message); } const kept = await r.get('img_inflight:keep').catch(() => null); const n = await r.dbsize(); r.disconnect(); return { kept, err, n }; };
    const d1 = mkdtempSync(path.join(tmpdir(), 'rd-ev-')); dirs.push(d1); const p1 = 49000 + Math.floor(Math.random() * 400);
    await start(p1, d1, ['--maxmemory', '2mb', '--maxmemory-policy', 'allkeys-lru', '--save', '', '--appendonly', 'no']);
    const evicting = await fill(p1);
    const d2 = mkdtempSync(path.join(tmpdir(), 'rd-no-')); dirs.push(d2); const p2 = 49500 + Math.floor(Math.random() * 400);
    await start(p2, d2, ['--maxmemory', '2mb', '--maxmemory-policy', 'noeviction', '--save', '', '--appendonly', 'no']);
    const strict = await fill(p2);
    expect(evicting.err).toBe('');                       // every write "succeeded"…
    expect(evicting.n).toBeLessThan(3001);               // …because Redis made room by deleting other keys (the filler AND possibly Unbarmore's)
    expect(strict.err).toMatch(/OOM|maxmemory/i);        // noeviction: the failing write is an ERROR the application sees (and can retry/alert on)
    expect(strict.kept).toBe('x');                       // and the existing key is untouched
  }, 60_000);
});
