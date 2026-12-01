/**
 * S1 with a REAL PROCESS KILL. Production `processInbound` runs in a child process (via tsx) against real Redis + real BullMQ; the child is
 * SIGKILLed after the database claim was written and before `claimed` was saved. A second worker then recovers the job through BullMQ's own
 * stalled-job mechanism. Supabase and WhatsApp are the fake HTTP API (helpers/fakeApi.ts): the real supabase-js and the real fetch calls run.
 * Needs: a Redis server. Not a mock of the worker: the process really dies.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { fork, type ChildProcess } from 'node:child_process';
import path from 'node:path';

const PORT = 41000 + Math.floor(Math.random() * 8000);
vi.hoisted(() => {
  const port = 41000 + Math.floor(Math.random() * 8000);
  (globalThis as { __PORT?: number }).__PORT = port;
  Object.assign(process.env, {
    SUPABASE_URL: `http://127.0.0.1:${port}`, SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'PNID', WHATSAPP_GRAPH_BASE: `http://127.0.0.1:${port}`,
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
    REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379', QUEUE_NAMESPACE: `t-kill-s1-${Math.random().toString(36).slice(2, 8)}`,
  });
  delete process.env.ADMIN_PHONE; delete process.env.OPS_ALERT_PHONE;
});
void PORT;

import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { startFakeApi, type FakeApi } from './helpers/fakeApi.js';
import { inboundQueue } from '../lib/queues.js';
import { processInbound, type InboundJobData } from '../workers/messageWorker.js';

const port = (globalThis as { __PORT?: number }).__PORT!;
const redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn: () => boolean | Promise<boolean>, ms = 20000) => { const t0 = Date.now(); while (!(await fn())) { if (Date.now() - t0 > ms) throw new Error('timed out'); await sleep(50); } };

let api: FakeApi; const cleanup: (() => Promise<unknown>)[] = [];
beforeAll(async () => { api = await startFakeApi({ port, unique: { processed_messages: ['wa_message_id'] } }); });
afterAll(async () => { await api.close(); await redis.quit(); await inboundQueue.close(); });
afterEach(async () => { for (const c of cleanup.splice(0)) await c().catch(() => undefined); api.sent.length = 0; });

const rnd = () => Math.random().toString(36).slice(2, 10);
const delivery = (phone: string, id: string, token: string): InboundJobData => ({ msg: { id, from: phone, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'Hi' } } as never, profileName: null, claimToken: token });
const repliesTo = (phone: string) => api.sent.filter((s) => s.to === phone).length;

async function spawnChild(hangAt: string): Promise<ChildProcess> {
  const child = fork(path.resolve('src/tests/helpers/inboundChild.ts'), [], { execArgv: ['--import', 'tsx'], env: { ...process.env, HANG_AT: hangAt }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  await new Promise<void>((res, rej) => { child.on('message', (m: { e: string }) => m.e === 'ready' && res()); child.on('exit', () => rej(new Error('child exited before ready'))); });
  cleanup.push(async () => { child.kill('SIGKILL'); });
  return child;
}

describe('S1 (REAL process kill, production code, real Redis + BullMQ)', () => {
  it('worker killed after the database claim and before "claimed" is saved: the stalled-job recovery processes the message exactly once', async () => {
    const phone = `23480${Math.floor(10000000 + Math.random() * 89999999)}`, id = `wamid.${rnd()}`, token = `tok-${rnd()}`;
    const child = await spawnChild('claimed');
    const hanging = new Promise<void>((r) => child.on('message', (m: { e: string }) => m.e === 'hanging' && r()));
    const job = await inboundQueue.add('msg', delivery(phone, id, token), { jobId: `wa-${id}` });
    await hanging;
    // State at the moment of death: the row exists with OUR token, the job data has the marker but not `claimed`, nothing was sent.
    expect(api.tables.processed_messages?.find((r) => r.wa_message_id === id)?.claimed_by).toBe(token);
    const mid = (await inboundQueue.getJob(job.id!))!.data;
    expect(mid.claiming).toBe(true); expect(mid.claimed).toBeUndefined(); expect(repliesTo(phone)).toBe(0);

    child.kill('SIGKILL'); await new Promise((r) => child.once('exit', r));                       // the process really dies
    await redis.del(`lock:msg:${phone}`);                                                          // its 60s per-phone lock would otherwise only delay the retry
    const w = new Worker<InboundJobData>(inboundQueue.name, processInbound, { connection: { url: process.env.REDIS_URL } as never, lockDuration: 1000, stalledInterval: 500 });
    cleanup.push(() => w.close(true));
    await waitFor(async () => (await inboundQueue.getJob(job.id!))?.finishedOn !== undefined);
    const done = (await inboundQueue.getJob(job.id!))!;
    expect(await done.getState()).toBe('completed');
    expect(repliesTo(phone)).toBe(1);                                                              // processed once: not lost, not doubled
    expect(done.data).toMatchObject({ claiming: true, claimed: true, claimToken: token });
  }, 40000);

  it('a genuine duplicate delivered while the original is dead is dropped, and the original is still recovered once', async () => {
    const phone = `23480${Math.floor(10000000 + Math.random() * 89999999)}`, id = `wamid.${rnd()}`, t1 = `tok-${rnd()}`, t2 = `tok-${rnd()}`;
    const child = await spawnChild('claimed');
    const hanging = new Promise<void>((r) => child.on('message', (m: { e: string }) => m.e === 'hanging' && r()));
    const job = await inboundQueue.add('msg', delivery(phone, id, t1), { jobId: `wa-${id}` });
    await hanging; child.kill('SIGKILL'); await new Promise((r) => child.once('exit', r)); await redis.del(`lock:msg:${phone}`);
    // Meta redelivers the same message: a DIFFERENT job (as after the first one was cleaned up) with its own token.
    const dup = await inboundQueue.add('msg', delivery(phone, id, t2), { jobId: `wa-dup-${id}` });
    const w = new Worker<InboundJobData>(inboundQueue.name, processInbound, { connection: { url: process.env.REDIS_URL } as never, lockDuration: 1000, stalledInterval: 500 });
    cleanup.push(() => w.close(true));
    await waitFor(async () => (await inboundQueue.getJob(job.id!))?.finishedOn !== undefined && (await inboundQueue.getJob(dup.id!))?.finishedOn !== undefined);
    expect(repliesTo(phone)).toBe(1);                                                              // one reply in total, whichever job ran first
    expect(api.tables.processed_messages?.filter((r) => r.wa_message_id === id).length).toBe(1);
  }, 40000);
});
