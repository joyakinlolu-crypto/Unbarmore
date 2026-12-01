/** The start-up Redis safety check, against REAL throw-away Redis servers started with each configuration that matters (not Railway itself). */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { afterAll, describe, expect, it } from 'vitest';
import { Redis } from 'ioredis';
import { checkRedisSafety, evaluateRedisFacts, type RedisFacts } from '../lib/redisSafety.js';

const has = (() => { try { execFileSync('redis-server', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const procs: ChildProcess[] = []; const dirs: string[] = [];
afterAll(() => { procs.forEach((p) => p.kill('SIGKILL')); dirs.forEach((d) => rmSync(d, { recursive: true, force: true })); });
let nextPort = 47200 + Math.floor(Math.random() * 400);
async function serve(args: string[]): Promise<{ port: number; r: Redis }> {
  const port = nextPort++; const dir = mkdtempSync(`${tmpdir()}/rs-`); dirs.push(dir);
  const p = spawn('redis-server', ['--port', String(port), '--dir', dir, '--bind', '127.0.0.1', ...args], { stdio: 'ignore' }); procs.push(p);
  const r = new Redis(port, '127.0.0.1', { lazyConnect: true, maxRetriesPerRequest: 0 });
  for (let i = 0; i < 100; i++) { try { await r.connect(); await r.ping(); return { port, r }; } catch { await new Promise((x) => setTimeout(x, 50)); } }
  throw new Error('redis did not start');
}
const run = async (args: string[]) => {
  const { r } = await serve(args); const raised: { title: string; key: string }[] = []; const logs: string[] = [];
  const problems = await checkRedisSafety(r, async (title, _d, key) => { raised.push({ title, key }); }, (m) => logs.push(m));
  r.disconnect(); return { codes: problems.map((p) => p.code), raised, logs };
};

describe.skipIf(!has)('Redis start-up safety check on real servers', () => {
  it('AOF on + noeviction: all clear, no alert', async () => {
    const x = await run(['--appendonly', 'yes', '--maxmemory-policy', 'noeviction']);
    expect(x.codes).toEqual([]); expect(x.raised).toEqual([]); expect(x.logs.join()).toMatch(/ok \(aof=true, policy=noeviction/);
  });
  it('snapshots only (Redis default, AOF off): warns in plain words', async () => {
    const x = await run(['--appendonly', 'no', '--save', '60 1', '--maxmemory-policy', 'noeviction']);
    expect(x.codes).toEqual(['snapshots_only']); expect(x.raised[0]!.title).toMatch(/only saves occasional snapshots/);
  });
  it('no saving at all: says it loses everything on restart', async () => {
    const x = await run(['--appendonly', 'no', '--save', '', '--maxmemory-policy', 'noeviction']);
    expect(x.codes).toEqual(['no_persistence']); expect(x.raised[0]!.title).toMatch(/does NOT save to disk/);
  });
  it('an evicting policy is flagged even when AOF is on', async () => {
    const x = await run(['--appendonly', 'yes', '--maxmemory-policy', 'allkeys-lru']);
    expect(x.codes).toEqual(['evicts']); expect(x.raised[0]!.title).toMatch(/allkeys-lru/);
  });
  it('several problems at once give several alerts, each with its own key', async () => {
    const x = await run(['--appendonly', 'no', '--save', '', '--maxmemory-policy', 'volatile-lru']);
    expect(x.codes.sort()).toEqual(['evicts', 'no_persistence']); expect(new Set(x.raised.map((q) => q.key)).size).toBe(2);
  });
  it('a replica is flagged', async () => {
    const main = await serve(['--appendonly', 'yes']);
    const { r } = await serve(['--appendonly', 'yes', '--replicaof', '127.0.0.1', String(main.port)]);
    const out = await checkRedisSafety(r, async () => undefined, () => undefined);
    expect(out.map((p) => p.code)).toContain('not_master'); r.disconnect(); main.r.disconnect();
  });
  it('a managed Redis that forbids reading settings: no false alarm when AOF is on, a milder warning when it is not', async () => {
    const on = await run(['--appendonly', 'yes', '--rename-command', 'CONFIG', '']);
    expect(on.codes).toEqual([]); expect(on.logs.join()).toMatch(/not readable/);
    const off = await run(['--appendonly', 'no', '--rename-command', 'CONFIG', '']);
    expect(off.codes).toEqual(['snapshots_only']);
  });
  it('a check that cannot run never throws and never alerts', async () => {
    const r = new Redis(1, '127.0.0.1', { lazyConnect: true, maxRetriesPerRequest: 0 });
    const raised: string[] = [];
    await expect(checkRedisSafety(r, async (t) => { raised.push(t); }, () => undefined)).resolves.toEqual([]); expect(raised).toEqual([]);
  });
});

describe('evaluateRedisFacts (pure)', () => {
  const ok: RedisFacts = { configReadable: true, aofEnabled: true, save: '', policy: 'noeviction', role: 'master' };
  it('clear when everything is right, and when facts are unknown', () => {
    expect(evaluateRedisFacts(ok)).toEqual([]);
    expect(evaluateRedisFacts({ configReadable: false, aofEnabled: null, save: null, policy: null, role: null })).toEqual([]);
  });
  it('every bad fact maps to exactly one problem', () => {
    expect(evaluateRedisFacts({ ...ok, aofEnabled: false, save: '3600 1' }).map((p) => p.code)).toEqual(['snapshots_only']);
    expect(evaluateRedisFacts({ ...ok, aofEnabled: false }).map((p) => p.code)).toEqual(['no_persistence']);
    expect(evaluateRedisFacts({ ...ok, policy: 'allkeys-lfu' }).map((p) => p.code)).toEqual(['evicts']);
    expect(evaluateRedisFacts({ ...ok, role: 'slave' }).map((p) => p.code)).toEqual(['not_master']);
  });
});
