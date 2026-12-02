/**
 * DURABLE IN-FLIGHT PHOTO BATCHES (S7), against real Redis, real BullMQ and a real worker process that is SIGKILLed.
 *   Part A  the Redis primitives (lib/imageBuffer.ts), including concurrent claimers.
 *   Part B  the production `flushImageBatch` (real supabase-js and WhatsApp calls against the fake HTTP API): failures, retries, adoption, serialisation,
 *           newer photos, the final-failure policy, a failed acknowledgement, a failed claim, lost owners.
 *   Part C  the production image worker as a real PROCESS, killed at three different moments, then recovered by BullMQ's own stalled-job mechanism.
 * What is faked: Supabase/WhatsApp (helpers/fakeApi.ts). Nothing about Redis or BullMQ is faked.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fork, type ChildProcess } from 'node:child_process';
import path from 'node:path';

vi.hoisted(() => {
  const port = 41000 + Math.floor(Math.random() * 8000);
  (globalThis as { __PORT?: number }).__PORT = port;
  Object.assign(process.env, {
    SUPABASE_URL: `http://127.0.0.1:${port}`, SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'PNID', WHATSAPP_GRAPH_BASE: `http://127.0.0.1:${port}`,
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
    REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379', QUEUE_NAMESPACE: `t-flight-${Math.random().toString(36).slice(2, 8)}`,
  });
  delete process.env.ADMIN_PHONE; delete process.env.OPS_ALERT_PHONE;
});

import { DelayedError, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { defaultOwner, startFakeApi, type FakeApi } from './helpers/fakeApi.js';
import { ackImageBatch, adoptOrphanBatch, claimImageBatch, imgBufferKey, imgInflightKey, imgInflightMetaKey, inflightInfo, ORPHAN_MAX_AGE_MS } from '../lib/imageBuffer.js';
import { flushImageBatch, flushJobAlive, onImageBatchFailed, onInboundFailed, processImageJob, startMessageWorkers } from '../workers/messageWorker.js';
import { imageBatchQueue, videoQueue } from '../lib/queues.js';
import { __resetLedgerProbe } from '../db/supabase.js';
import { PENDING_KEY } from '../lib/ledgerActions.js';
import { reconcileOpenCharges } from '../jobs/ledgerReconcile.js';

const port = (globalThis as { __PORT?: number }).__PORT!;
const redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
const rnd = () => Math.random().toString(36).slice(2, 10);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn: () => boolean | Promise<boolean>, ms = 30000) => { const t0 = Date.now(); while (!(await fn())) { if (Date.now() - t0 > ms) throw new Error('timed out'); await sleep(60); } };
const entry = (id: string, caption = '') => JSON.stringify({ mediaId: id, caption, mime: 'image/jpeg' });
const mediaOf = (raw: string[]) => raw.map((r) => (JSON.parse(r) as { mediaId: string }).mediaId);
const newPhone = () => `23480${Math.floor(10000000 + Math.random() * 89999999)}`;
const cleanup: (() => Promise<unknown>)[] = [];

let api: FakeApi; const failRpc = new Map<string, number>();
beforeAll(async () => { // Every phone is its own shop, so one test's videos never use up another test's daily allowance.
  api = await startFakeApi({ port, unique: { video_jobs: ['op_key'] }, defaults: { video_jobs: { status: 'queued' } },
    rpc: (name, args) => { const k = (name === 'settle_scope' || name === 'settle_scope_keep') && String(args.p_scope).startsWith('batch:') ? `${name}:batch` : name; const left = failRpc.get(k) ?? 0; if (left > 0) { failRpc.set(k, left - 1); return { __httpError: { status: 500, body: { code: 'XX000', message: `injected failure of ${name}` } } }; } return name.startsWith('consume') ? true : null; },
    owner: (p) => { const o = defaultOwner(p); return { ...o, business_id: `b-${p}`, businesses: { ...(o.businesses as object), id: `b-${p}` } }; } }); });
afterAll(async () => { await api.close(); await redis.quit(); await imageBatchQueue.close(); await videoQueue.close(); });
beforeEach(() => { failRpc.clear(); __resetLedgerProbe(); api.sent.length = 0; api.rpcCalls.length = 0; api.calls.length = 0; api.tables.video_jobs = []; vi.spyOn(console, 'error').mockImplementation(() => undefined); vi.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(async () => { vi.restoreAllMocks(); for (const c of cleanup.splice(0)) await c().catch(() => undefined); });

// ═════════════════════════ wiring ═════════════════════════
describe('the production workers are wired to their failure handlers', () => {
  it('both queues report a job that failed for good to the handler that refunds, apologises (once) and alerts', async () => {
    const [inbound, images] = startMessageWorkers() as unknown as Worker[];
    try {
      expect(inbound!.listeners('failed')).toContain(onInboundFailed);
      expect(images!.listeners('failed')).toContain(onImageBatchFailed);
    } finally { await inbound!.close(true); await images!.close(true); }
  });
});

// ═════════════════════════ Part A: the primitives ═════════════════════════
describe('A. in-flight slot primitives (real Redis)', () => {
  const push = (phone: string, ...ids: string[]) => redis.rpush(imgBufferKey(phone), ...ids.map((i) => entry(i)));
  it('claim moves the WHOLE buffer into the slot in one step, in order, owned by the job', async () => {
    const phone = newPhone(); await push(phone, 'a', 'b', 'c');
    const c = await claimImageBatch(redis, phone, 'job-1', 'batch-1');
    expect(c.kind).toBe('claimed'); if (c.kind !== 'claimed') return;
    expect(mediaOf(c.items)).toEqual(['a', 'b', 'c']); expect(c.batchId).toBe('batch-1');
    expect(await redis.llen(imgBufferKey(phone))).toBe(0); expect(await redis.llen(imgInflightKey(phone))).toBe(3);
    expect(await inflightInfo(redis, phone)).toMatchObject({ owner: 'job-1', batchId: 'batch-1' });
    const ttl = await redis.pttl(imgInflightKey(phone)); expect(ttl).toBeGreaterThan(23 * 3600_000); expect(ttl).toBeLessThanOrEqual(24 * 3600_000);
    await ackImageBatch(redis, phone, 'job-1');
  });
  it('the SAME job asking again (a retry, or a re-run after a crash) gets the identical batch back', async () => {
    const phone = newPhone(); await push(phone, 'a', 'b');
    const first = await claimImageBatch(redis, phone, 'job-1', 'batch-1');
    const again = await claimImageBatch(redis, phone, 'job-1', 'batch-OTHER');
    expect(again.kind).toBe('adopted'); if (again.kind !== 'adopted' || first.kind !== 'claimed') return;
    expect(again.batchId).toBe('batch-1'); expect(again.items).toEqual(first.items);
    await ackImageBatch(redis, phone, 'job-1');
  });
  it('photos arriving while a batch is in flight are NOT part of it: they wait in the buffer, in order', async () => {
    const phone = newPhone(); await push(phone, 'a', 'b');
    await claimImageBatch(redis, phone, 'job-1', 'batch-1');
    await push(phone, 'n1', 'n2');
    const again = await claimImageBatch(redis, phone, 'job-1', 'x');
    if (again.kind !== 'adopted') throw new Error('expected adopted');
    expect(mediaOf(again.items)).toEqual(['a', 'b']);
    expect(mediaOf(await redis.lrange(imgBufferKey(phone), 0, -1))).toEqual(['n1', 'n2']);
    await ackImageBatch(redis, phone, 'job-1');
  });
  it('another job finds the slot BUSY: it can neither process nor share the batch', async () => {
    const phone = newPhone(); await push(phone, 'a');
    await claimImageBatch(redis, phone, 'job-1', 'batch-1');
    expect(await claimImageBatch(redis, phone, 'job-2', 'batch-2')).toMatchObject({ kind: 'busy', owner: 'job-1' });
    await ackImageBatch(redis, phone, 'job-1');
  });
  it('40 jobs claiming at the same moment: exactly one gets the photos, the other 39 are told "busy"', async () => {
    const phone = newPhone(); await push(phone, 'a', 'b', 'c');
    const out = await Promise.all(Array.from({ length: 40 }, (_, i) => claimImageBatch(redis, phone, `job-${i}`, `batch-${i}`)));
    expect(out.filter((o) => o.kind === 'claimed').length).toBe(1); expect(out.filter((o) => o.kind === 'busy').length).toBe(39);
    expect(await redis.llen(imgInflightKey(phone))).toBe(3);
    await redis.del(imgInflightKey(phone), imgInflightMetaKey(phone));
  });
  it('an empty buffer is "empty" and creates no slot', async () => {
    const phone = newPhone(); expect((await claimImageBatch(redis, phone, 'job-1', 'b')).kind).toBe('empty');
    expect(await redis.exists(imgInflightKey(phone), imgInflightMetaKey(phone))).toBe(0);
  });
  it('releasing is FENCED: a job that does not own the slot cannot delete it; the owner can', async () => {
    const phone = newPhone(); await push(phone, 'a'); await claimImageBatch(redis, phone, 'job-1', 'b');
    expect(await ackImageBatch(redis, phone, 'job-2')).toBe(false); expect(await redis.llen(imgInflightKey(phone))).toBe(1);
    expect(await ackImageBatch(redis, phone, 'job-1')).toBe(true); expect(await redis.exists(imgInflightKey(phone), imgInflightMetaKey(phone))).toBe(0);
    expect(await ackImageBatch(redis, phone, 'job-1')).toBe(false);                   // releasing twice is harmless
  });
  it('a dead owner\'s batch can be adopted by exactly ONE of several jobs racing for it', async () => {
    const phone = newPhone(); await push(phone, 'a'); await claimImageBatch(redis, phone, 'dead-job', 'b');
    const wins = await Promise.all(Array.from({ length: 20 }, (_, i) => adoptOrphanBatch(redis, phone, 'dead-job', `rescuer-${i}`)));
    expect(wins.filter(Boolean).length).toBe(1);
    const owner = (await inflightInfo(redis, phone))!.owner; expect(owner).toBe(`rescuer-${wins.findIndex(Boolean)}`);
    await redis.del(imgInflightKey(phone), imgInflightMetaKey(phone));
  });
});

// ═════════════════════════ Part B: the production flush ═════════════════════════
describe('B. flushImageBatch (production code, real Redis)', () => {
  let phone: string;
  beforeEach(() => { phone = newPhone(); });
  afterEach(async () => { await redis.del(imgBufferKey(phone), imgInflightKey(phone), imgInflightMetaKey(phone), `img_seen:${phone}`); });
  const seed = (...items: string[]) => redis.rpush(imgBufferKey(phone), ...items);
  const sends = () => api.sent.filter((s) => s.to === phone);
  const slotFree = async () => (await redis.exists(imgInflightKey(phone), imgInflightMetaKey(phone))) === 0;
  const videoPhotos = () => (api.tables.video_jobs ?? []).map((r) => (r.raw_image_urls as string[]).length);
  const ownerKeys = () => [...new Set(api.rpcCalls.filter((c) => c.name === 'consume_quota_op').map((c) => String(c.args.p_op)))];
  const ctx = (jobId: string, extra: Partial<Parameters<typeof flushImageBatch>[1]> = {}) => ({ jobId, final: false, ...extra });

  it('1. a successful batch is processed once, released, and leaves the buffer empty', async () => {
    await seed(entry('a', 'Ankara gown 15k'), entry('b'), entry('c'));
    const r = await flushImageBatch(phone, ctx('job-1'));
    expect(r).toEqual({}); expect(videoPhotos()).toEqual([3]); expect(sends().length).toBe(1);
    expect(await slotFree()).toBe(true); expect(await redis.llen(imgBufferKey(phone))).toBe(0);
  });

  it('2. it fails after taking the batch: the batch is KEPT, the retry (same job id) adopts the IDENTICAL batch and finishes it, with ONE charge key and ONE video', async () => {
    await seed(entry('a', 'Ankara gown 15k'), entry('b'), entry('c'));
    let n = 0; vi.spyOn(videoQueue, 'add').mockImplementation((async () => { if (++n === 1) throw new Error('redis timeout'); return {} as never; }) as never);
    await expect(flushImageBatch(phone, ctx('job-1'))).rejects.toThrow('redis timeout');
    const kept = await inflightInfo(redis, phone); expect(kept).toMatchObject({ owner: 'job-1' });
    expect(mediaOf(await redis.lrange(imgInflightKey(phone), 0, -1))).toEqual(['a', 'b', 'c']);
    await flushImageBatch(phone, ctx('job-1'));                                         // the retry
    expect(videoPhotos()).toEqual([3]); expect(ownerKeys().length).toBe(1); expect(sends().length).toBe(1); expect(await slotFree()).toBe(true);
    expect(api.rpcCalls.filter((c) => /^refund/.test(c.name)).length).toBe(0);
  });

  it('3. a SECOND flush job while the first still owns the batch waits ("run me again"), processes nothing, and never shares the batch', async () => {
    await seed(entry('a', 'Ankara gown 15k'), entry('b'));
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    vi.spyOn(videoQueue, 'add').mockImplementation((async () => { await gate; return {} as never; }) as never);
    const first = flushImageBatch(phone, ctx('job-1'));
    await waitFor(async () => (await inflightInfo(redis, phone))?.owner === 'job-1' && api.calls.some((c) => /\/rest\/v1\/rpc\//.test(c.path)));
    const second = await flushImageBatch(phone, ctx('job-2', { ownerAlive: async () => true }));
    expect(second.rerunInMs).toBeGreaterThan(0); expect(videoPhotos()).toEqual([2]);   // job-1's single video row; job-2 added nothing and downloaded nothing
    release(); await first;
    expect(videoPhotos()).toEqual([2]);                                                 // job-1 did it, once
    expect((await flushImageBatch(phone, ctx('job-2', { ownerAlive: async () => true })))).toEqual({});
    expect(videoPhotos()).toEqual([2]);
  });

  it('4. photos that arrive while a batch is in flight become the NEXT batch: never mixed in, never lost, and found without any scheduled trigger', async () => {
    await seed(entry('a', 'Ankara gown 15k'), entry('b'), entry('c'));
    let arrived = false;
    vi.spyOn(videoQueue, 'add').mockImplementation((async () => { if (!arrived) { arrived = true; await redis.rpush(imgBufferKey(phone), entry('n1', 'Cord lace 8k'), entry('n2')); await redis.set(`img_seen:${phone}`, String(Date.now())); } return {} as never; }) as never);
    const r = await flushImageBatch(phone, ctx('job-1'));
    expect(videoPhotos()).toEqual([3]);                                                 // the first batch had exactly its own 3 photos
    expect(r.rerunInMs).toBeGreaterThanOrEqual(250);                                    // it noticed the newcomers itself and asks to run again after the quiet moment
    expect(mediaOf(await redis.lrange(imgBufferKey(phone), 0, -1))).toEqual(['n1', 'n2']);
    expect(await slotFree()).toBe(true);
    const r2 = await flushImageBatch(phone, ctx('job-1'));
    expect(r2).toEqual({}); expect(videoPhotos()).toEqual([3, 2]);                      // …and processed them as their own batch
    const downloads = api.calls.filter((c) => c.method === 'GET' && /^\/(a|b|c|n1|n2)$/.test(c.path)).map((c) => c.path.slice(1));
    expect(downloads).toEqual(['a', 'b', 'c', 'n1', 'n2']);                             // first batch before the second, in arrival order
  });

  it('5. the whole-batch outcome is the same whichever photo comes first: a failure on the LAST attempt is final, visible, and keeps nothing', async () => {
    await seed(entry('a', 'Ankara gown 15k'), entry('b'));
    vi.spyOn(videoQueue, 'add').mockImplementation((async () => { await redis.rpush(imgBufferKey(phone), entry('later')); throw new Error('redis timeout'); }) as never);   // a newer photo arrives while it fails
    const job = { id: 'job-F', data: { phone }, attemptsMade: 3, opts: { attempts: 3 } } as never;
    await expect(flushImageBatch(phone, { jobId: 'job-F', final: true })).rejects.toThrow('redis timeout');
    expect(await slotFree()).toBe(true);                                                // the failed batch is NOT retained (no dead letter)…
    expect(await redis.keys('img_dead*')).toEqual([]); expect(await redis.keys(`*${phone}*`).then((k) => k.filter((x) => /dead|failed/.test(x)))).toEqual([]);
    expect(mediaOf(await redis.lrange(imgBufferKey(phone), 0, -1))).toEqual(['later']);   // …and the owner's NEWER photo is untouched
    expect(api.rpcCalls.filter((c) => c.name === 'refund_scope' && String(c.args.p_scope).startsWith('batch:')).length).toBe(1);   // the batch's charges given back, once
    await onImageBatchFailed(job, new Error('redis timeout')); await onImageBatchFailed(job, new Error('redis timeout'));
    await waitFor(() => sends().some((s) => /send them again/.test(JSON.stringify(s.body))));
    expect(sends().filter((s) => /send them again/.test(JSON.stringify(s.body))).length).toBe(1);     // told once, however often the handler runs
    await redis.del(imgBufferKey(phone));
  });

  it('6. failing to RELEASE the batch (Redis error on the acknowledgement) loses nothing and duplicates nothing: the retry adopts it, finds the work already done, and releases it', async () => {
    await seed(entry('a', 'Ankara gown 15k'), entry('b'), entry('c'));
    let failAck = true;
    const flaky = new Proxy(redis, { get: (t, p, rcv) => (p === 'eval' ? (async (script: string, ...rest: unknown[]) => { if (failAck && /DEL/.test(script) && /'owner'/.test(script) && !/EXISTS/.test(script)) { failAck = false; throw new Error('redis: connection reset'); } return (t.eval as (...a: unknown[]) => unknown)(script, ...rest); }) : Reflect.get(t, p, rcv)) }) as Redis;
    await expect(flushImageBatch(phone, { jobId: 'job-1', final: false, redis: flaky })).rejects.toThrow('connection reset');
    expect(await inflightInfo(redis, phone)).toMatchObject({ owner: 'job-1' });         // the batch is still there: nothing was lost
    expect(videoPhotos()).toEqual([3]); expect(sends().length).toBe(1);
    await flushImageBatch(phone, { jobId: 'job-1', final: false, redis: flaky });       // the retry
    expect(videoPhotos()).toEqual([3]);                                                  // no second video
    expect(sends().length).toBe(1);                                                      // no second message
    expect(ownerKeys().length).toBe(1);                                                  // no second charge
    expect(await slotFree()).toBe(true);
  });

  it('6b. the database cannot SETTLE the charges (an outage): the finished work is NOT re-run and NOT refunded; the settlement is queued, the batch released, and the reconciler applies it later', async () => {
    await seed(entry('a', 'Ankara gown 15k'), entry('b'));
    failRpc.set('settle_scope_keep:batch', 99); failRpc.set('settle_scope:batch', 99);
    await flushImageBatch(phone, ctx('job-1'));                                            // does NOT throw: the work is delivered
    expect(videoPhotos()).toEqual([2]); expect(sends().length).toBe(1); expect(await slotFree()).toBe(true);
    const pending = await redis.hgetall(PENDING_KEY); const scope = Object.keys(pending).find((k) => k.startsWith('batch:'))!;
    expect(scope).toBeTruthy(); expect(JSON.parse(pending[scope]!).action).toBe('settle');
    expect(api.rpcCalls.filter((c) => /^refund/.test(c.name)).length).toBe(0);
    failRpc.clear();                                                                       // the database is back
    await reconcileOpenCharges();
    expect(await redis.hexists(PENDING_KEY, scope)).toBe(0);
    expect(api.rpcCalls.some((c) => c.name === 'settle_scope_keep' && c.args.p_scope === scope)).toBe(true);
    expect(videoPhotos()).toEqual([2]); expect(sends().length).toBe(1);                    // nothing was done twice
  });

  it('7. failing to TAKE the batch (Redis error on the claim) leaves every photo where it was', async () => {
    await seed(entry('a', 'Ankara gown 15k'), entry('b'));
    const broken = new Proxy(redis, { get: (t, p, rcv) => (p === 'eval' ? (async () => { throw new Error('redis: connection reset'); }) : Reflect.get(t, p, rcv)) }) as Redis;
    await expect(flushImageBatch(phone, { jobId: 'job-1', final: false, redis: broken })).rejects.toThrow('connection reset');
    expect(mediaOf(await redis.lrange(imgBufferKey(phone), 0, -1))).toEqual(['a', 'b']); expect(await slotFree()).toBe(true);
    await flushImageBatch(phone, ctx('job-1')); expect(videoPhotos()).toEqual([2]);
  });

  it('8. the owner\'s job is gone (finished, removed or failed for good) and the batch is recent: another job ADOPTS it and processes it', async () => {
    await seed(entry('a', 'Ankara gown 15k'), entry('b'));
    await claimImageBatch(redis, phone, 'dead-job', 'batch-x');
    const r = await flushImageBatch(phone, ctx('job-2', { ownerAlive: async () => false }));
    expect(r).toEqual({}); expect(videoPhotos()).toEqual([2]); expect(await slotFree()).toBe(true);
  });

  it('9. …but a batch abandoned for longer than the age limit is NOT processed hours later: it is discarded, its charges are NOT refunded (nobody can tell if it was finished), flagged for reconciliation, and the sender is asked to resend', async () => {
    await seed(entry('a', 'Ankara gown 15k'), entry('b'));
    const oldId = `batch-old-${rnd()}`;
    await claimImageBatch(redis, phone, 'dead-job', oldId, Date.now() - ORPHAN_MAX_AGE_MS - 60_000);
    const r = await flushImageBatch(phone, ctx('job-2', { ownerAlive: async () => false }));
    expect(r.rerunInMs).toBe(0); expect(videoPhotos()).toEqual([]);                      // nothing was processed
    expect(await slotFree()).toBe(true);
    expect(api.rpcCalls.some((c) => c.name === 'refund_scope')).toBe(false);             // NOT refunded
    expect(api.calls.some((c) => c.method === 'PATCH' && c.path === '/rest/v1/usage_ops' && JSON.stringify(c.body).includes(`"review_at"`))).toBe(true);   // marked for review
    await waitFor(() => sends().some((s) => /could not confirm/.test(JSON.stringify(s.body))));
  });

  describe('9b. an owner that is merely DELAYED, WAITING or TEMPORARILY UNREACHABLE never loses its batch', () => {
    const ownerJob = async (jobId: string, opts: { delay?: number }) => { await imageBatchQueue.add('flush', { phone }, { jobId, ...opts }); cleanup.push(async () => { await (await imageBatchQueue.getJob(jobId))?.remove().catch(() => undefined); }); };
    const oldSlot = async (owner: string) => { await seed(entry('a', 'Ankara gown 15k'), entry('b')); await claimImageBatch(redis, phone, owner, `batch-${rnd()}`, Date.now() - 3 * 3600_000); };   // 3 hours old
    it('the owner job is DELAYED (retry backoff / our own wait): the batch stays, however old', async () => {
      const owner = `own-delayed-${rnd()}`; await ownerJob(owner, { delay: 3_600_000 }); await oldSlot(owner);
      const r = await flushImageBatch(phone, ctx('job-2', { ownerAlive: flushJobAlive }));
      expect(r.rerunInMs).toBeGreaterThan(0); expect((await inflightInfo(redis, phone))?.owner).toBe(owner); expect(videoPhotos()).toEqual([]);
      expect(api.rpcCalls.some((c) => c.name === 'refund_scope')).toBe(false);
    });
    it('the owner job is WAITING (no worker is running right now, e.g. during a deploy): the batch stays', async () => {
      const owner = `own-waiting-${rnd()}`; await ownerJob(owner, {}); await oldSlot(owner);
      expect((await imageBatchQueue.getJob(owner))!.opts.delay ?? 0).toBe(0);
      const r = await flushImageBatch(phone, ctx('job-2', { ownerAlive: flushJobAlive }));
      expect(r.rerunInMs).toBeGreaterThan(0); expect((await inflightInfo(redis, phone))?.owner).toBe(owner); expect(videoPhotos()).toEqual([]);
    });
    it('the queue cannot be asked right now (Redis/BullMQ briefly unreachable): the flush FAILS and retries; nothing is adopted, discarded or lost', async () => {
      await oldSlot('own-x');
      vi.spyOn(imageBatchQueue, 'getJob').mockRejectedValue(new Error('redis: connection reset'));
      await expect(flushImageBatch(phone, ctx('job-2', { ownerAlive: flushJobAlive }))).rejects.toThrow('connection reset');
      expect((await inflightInfo(redis, phone))?.owner).toBe('own-x'); expect(await redis.llen(imgInflightKey(phone))).toBe(2); expect(videoPhotos()).toEqual([]);
      expect(api.rpcCalls.length).toBe(0); expect(sends().length).toBe(0);
    });
    it('the owner looked gone once but is back on the second look (a transient glitch): the batch is NOT discarded', async () => {
      await oldSlot('own-glitch'); let looks = 0;
      const r = await flushImageBatch(phone, ctx('job-2', { ownerAlive: async () => ++looks > 1 }));
      expect(r.rerunInMs).toBeGreaterThan(0); expect((await inflightInfo(redis, phone))?.owner).toBe('own-glitch'); expect(videoPhotos()).toEqual([]);
    });
    it('a RECENT batch whose owner really is gone is adopted and processed, not discarded', async () => {
      await seed(entry('a', 'Ankara gown 15k'), entry('b')); await claimImageBatch(redis, phone, 'gone', `batch-${rnd()}`, Date.now() - 60_000);
      await flushImageBatch(phone, ctx('job-2', { ownerAlive: async () => false }));
      expect(videoPhotos()).toEqual([2]);
    });
  });

  it('10. the owner\'s NEXT photos are not blocked by a failed batch (the slot is freed on the last attempt)', async () => {
    await seed(entry('a', 'Ankara gown 15k'));
    vi.spyOn(videoQueue, 'add').mockRejectedValueOnce(new Error('redis timeout'));
    await expect(flushImageBatch(phone, { jobId: 'job-1', final: true })).rejects.toThrow();
    await seed(entry('b', 'Cord lace 8k'));
    await flushImageBatch(phone, { jobId: 'job-2', final: true });
    expect((api.tables.video_jobs ?? []).filter((r) => r.status !== 'failed').map((r) => (r.raw_image_urls as string[]).length)).toEqual([1]);   // the new photo was processed (the failed one was cancelled)
  });
});

// ═════════════════════════ Part C: a real process, killed ═════════════════════════
describe('C. the production image worker as a REAL PROCESS, killed (SIGKILL) mid-batch', () => {
  async function spawnChild(hangAfter: string): Promise<ChildProcess> {
    const child = fork(path.resolve('src/tests/helpers/imageChild.ts'), [], { execArgv: ['--import', 'tsx'], env: { ...process.env, HANG_AFTER: hangAfter }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    await new Promise<void>((res, rej) => { child.on('message', (m: { e: string }) => m.e === 'ready' && res()); child.on('exit', () => rej(new Error('child exited before ready'))); });
    cleanup.push(async () => { child.kill('SIGKILL'); });
    return child;
  }
  const recovery = (opts: { maxStalledCount?: number; failed?: boolean } = {}) => {
    const w = new Worker(imageBatchQueue.name, processImageJob, { connection: { url: process.env.REDIS_URL } as never, lockDuration: 1000, stalledInterval: 500, ...(opts.maxStalledCount !== undefined ? { maxStalledCount: opts.maxStalledCount } : {}) });
    if (opts.failed) w.on('failed', (j, e) => { void onImageBatchFailed(j as never, e); });
    cleanup.push(async () => { await w.close(true); });
    return w;
  };
  let phone: string;
  beforeEach(() => { phone = newPhone(); });
  afterEach(async () => { await redis.del(imgBufferKey(phone), imgInflightKey(phone), imgInflightMetaKey(phone), `img_seen:${phone}`); });
  const sends = () => api.sent.filter((s) => s.to === phone);
  const slotFree = async () => (await redis.exists(imgInflightKey(phone), imgInflightMetaKey(phone))) === 0;
  const jobFinished = async (id: string) => (await imageBatchQueue.getJob(id))?.finishedOn !== undefined;

  async function killAt(hangAfter: string, withNewPhotos = false): Promise<string> {
    const child = await spawnChild(hangAfter);
    const hanging = new Promise<void>((r) => child.on('message', (m: { e: string }) => m.e === 'hanging' && r()));
    await redis.rpush(imgBufferKey(phone), entry('a', 'Ankara gown 15k'), entry('b'), entry('c'));
    const job = await imageBatchQueue.add('flush', { phone });
    await hanging;
    if (withNewPhotos) { await redis.rpush(imgBufferKey(phone), entry('n1', 'Cord lace 8k'), entry('n2')); await redis.set(`img_seen:${phone}`, String(Date.now() - 20_000)); }
    child.kill('SIGKILL'); await new Promise((r) => child.once('exit', r));
    return job.id!;
  }

  it('killed while the batch is in flight and nothing has been done yet: the stalled-job recovery adopts the SAME batch and completes it once', async () => {
    const id = await killAt('media');
    expect(mediaOf(await redis.lrange(imgInflightKey(phone), 0, -1))).toEqual(['a', 'b', 'c']);   // the photos survived the death of their process
    expect(await redis.llen(imgBufferKey(phone))).toBe(0);
    recovery(); await waitFor(() => jobFinished(id), 40000);
    expect((await imageBatchQueue.getJob(id))!.failedReason).toBeUndefined();
    expect((api.tables.video_jobs ?? []).map((r) => (r.raw_image_urls as string[]).length)).toEqual([3]);
    expect(sends().length).toBe(1); expect(await slotFree()).toBe(true);
  }, 70_000);

  it('killed RIGHT AFTER the charge was made: the recovery reuses the charge, the job row and the queue entry (nothing doubled)', async () => {
    const id = await killAt('rpc:consume_quota_op');
    recovery(); await waitFor(() => jobFinished(id), 40000);
    expect(new Set(api.rpcCalls.filter((c) => c.name === 'consume_quota_op').map((c) => c.args.p_op)).size).toBe(1);   // asked twice, ONE operation
    expect((api.tables.video_jobs ?? []).length).toBe(1);
    expect(sends().length).toBe(1); expect(await slotFree()).toBe(true);
    expect(api.rpcCalls.filter((c) => /^refund/.test(c.name)).length).toBe(0);
  }, 70_000);

  it('killed RIGHT AFTER the reply was sent, before the batch was released: the re-run sends no second reply and releases the batch', async () => {
    const id = await killAt('send');
    expect(sends().length).toBe(1);
    recovery(); await waitFor(() => jobFinished(id), 40000); await sleep(300);
    expect(sends().length).toBe(1); expect((api.tables.video_jobs ?? []).length).toBe(1); expect(await slotFree()).toBe(true);
  }, 70_000);

  it('photos that arrived while the worker was dying are NOT mixed into the recovered batch: they are processed afterwards as their own batch', async () => {
    const id = await killAt('media', true);
    recovery(); await waitFor(async () => (await jobFinished(id)) && (api.tables.video_jobs ?? []).length === 2, 60000);
    expect((api.tables.video_jobs ?? []).map((r) => (r.raw_image_urls as string[]).length).sort()).toEqual([2, 3]);
    expect(await slotFree()).toBe(true); expect(await redis.llen(imgBufferKey(phone))).toBe(0);
  }, 90_000);

  it('the worker dies and BullMQ GIVES UP on the job (so no retry will come): the production failure handler frees the slot, tells the sender ONCE (neutrally), and leaves the newer photos alone; the charge is NOT refunded (it may have been delivered) and is marked for review', async () => {
    const id = await killAt('rpc:consume_quota_op');
    await redis.rpush(imgBufferKey(phone), entry('later'));
    recovery({ maxStalledCount: 0, failed: true });
    await waitFor(() => sends().some((s) => /could not confirm/.test(JSON.stringify(s.body))), 40000);
    await waitFor(() => slotFree());
    expect(sends().filter((s) => /could not confirm/.test(JSON.stringify(s.body))).length).toBe(1);
    expect(api.rpcCalls.some((c) => c.name === 'refund_scope' && String(c.args.p_scope).startsWith('batch:'))).toBe(false);
    expect(api.calls.some((c) => c.method === 'PATCH' && c.path === '/rest/v1/usage_ops' && JSON.stringify(c.body).includes('review_at'))).toBe(true);
    expect(mediaOf(await redis.lrange(imgBufferKey(phone), 0, -1))).toEqual(['later']);
    expect((await imageBatchQueue.getJob(id))!.failedReason).toMatch(/stalled/);
    void DelayedError;
  }, 70_000);
});
