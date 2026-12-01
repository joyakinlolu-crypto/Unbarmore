/**
 * REAL REDIS + REAL BULLMQ integration tests for the two inbound-recovery fixes.
 *
 *  What is REAL here:  Redis (needs a server on REDIS_URL, default localhost:6379), BullMQ queues/workers/retries/stalled-job recovery,
 *                      the Lua restore script, the real `processInbound`, `flushImageBatch`, `startMessageWorkers` and `onImageBatchFailed`.
 *  What is FAKE here:  Supabase (in-memory), the WhatsApp HTTP API (a stubbed `fetch` that records sends), media download, Gemini, the flyer
 *                      renderer. Failures are injected on purpose by those fakes.
 *
 * If Redis is not running these tests fail with a connection error: that is a dependency failure, not a code failure (start it with
 * `redis-server --daemonize yes`).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
    REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
  });
  process.env.QUEUE_NAMESPACE = `t-recovery-${Math.random().toString(36).slice(2, 8)}`;
  delete process.env.ADMIN_PHONE; delete process.env.OPS_ALERT_PHONE;     // alertAdmin must not try to message anyone
});

const h = vi.hoisted(() => {
  const state = {
    claimed: new Set<string>(),
    sent: [] as { to: string; body: string }[],
    uploadFails: false,
    downloadCalls: [] as string[],
    downloadGate: null as null | Promise<void>,
    downloadFailuresLeft: 0,
    brainFails: false,
    flyerFails: false,
    flyerCalls: 0,
    aiPosterFails: false,
    videoStarted: [] as string[],
  };
  const now = new Date().toISOString();
  const ownerRow = (phone: string) => ({
    id: 'u1', business_id: 'b1', phone_number: phone, full_name: 'Ada', role: 'owner', is_active: true,
    businesses: { id: 'b1', name: 'Ada Fabrics', owner_phone: phone, subscription_tier: 'starter_5k', created_at: now, trial_ends_at: now, subscription_expires_at: now, logo_url: 'none', videos_used_this_month: 0 },
  });
  const chain = (table: string, op = 'select', payload?: Record<string, unknown>, eq: Record<string, unknown> = {}): any => new Proxy({}, {
    get(_t, prop: string) {
      if (prop === 'then') {
        return (res: any, rej: any) => {
          if (table === 'processed_messages' && op === 'insert') {
            const id = String(payload?.wa_message_id);
            if (state.claimed.has(id)) return Promise.resolve({ data: null, error: { code: '23505', message: 'duplicate key' } }).then(res, rej);
            state.claimed.add(id);
          }
          return Promise.resolve({ data: [], error: null }).then(res, rej);
        };
      }
      if (prop === 'maybeSingle' || prop === 'single') {
        return () => Promise.resolve({ data: table === 'business_users' ? ownerRow(String(eq.phone_number ?? '2348000000099')) : null, error: null });
      }
      if (prop === 'eq') return (c: string, v: unknown) => chain(table, op, payload, { ...eq, [c]: v });
      if (['insert', 'update', 'upsert', 'delete'].includes(prop)) return (a: Record<string, unknown>) => chain(table, prop, a, eq);
      return () => chain(table, op, payload, eq);
    },
  });
  const storage = { from: () => ({
    upload: async () => (state.uploadFails ? { error: { message: 'storage down' } } : { error: null }),
    createSignedUrl: async () => ({ data: { signedUrl: 'https://signed.example/x' }, error: null }),
  }) };
  const client = { from: (t: string) => chain(t), rpc: () => Promise.resolve({ data: null, error: null }), storage };
  return { state, client };
});

vi.mock('@supabase/supabase-js', () => ({ createClient: () => h.client }));
vi.mock('../services/whatsapp.js', async (orig) => {
  const real = await orig<typeof import('../services/whatsapp.js')>();
  return {
    ...real,
    downloadMedia: vi.fn(async (id: string) => {
      h.state.downloadCalls.push(id);
      if (h.state.downloadGate) await h.state.downloadGate;
      if (h.state.downloadFailuresLeft > 0) { h.state.downloadFailuresLeft -= 1; throw new Error('WhatsApp media 500'); }
      return { data: Buffer.from(id), mimeType: 'image/jpeg' };
    }),
  };
});
vi.mock('../services/geminiBrain.js', async (orig) => {
  const real = await orig<typeof import('../services/geminiBrain.js')>();
  return { ...real, routeMessage: vi.fn(async () => { if (h.state.brainFails) throw new Error('Gemini 503'); return { intent: 'ACKNOWLEDGE' }; }) };
});
vi.mock('../flows/flyer.js', async (orig) => {
  const real = await orig<typeof import('../flows/flyer.js')>();
  return {
    ...real,
    flyerReply: vi.fn(async (actor: { phone: string }) => { h.state.flyerCalls += 1; if (h.state.flyerFails) throw new Error('flyer render failed'); return (await import('../services/whatsapp.js')).reply(actor.phone).text('flyer ok'); }),
    aiPosterReply: vi.fn(async (actor: { phone: string }) => { h.state.flyerCalls += 1; if (h.state.aiPosterFails) throw new Error('poster failed'); return (await import('../services/whatsapp.js')).reply(actor.phone).text('poster ok'); }),
  };
});
vi.mock('../flows/video.js', async (orig) => {
  const real = await orig<typeof import('../flows/video.js')>();
  return { ...real, startVideo: vi.fn(async (actor: { phone: string }, p: { productName: string }) => { h.state.videoStarted.push(p.productName); return (await import('../services/whatsapp.js')).reply(actor.phone).text(`video for ${p.productName}`); }) };
});

import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { flushImageBatch, onImageBatchFailed, processInbound, startMessageWorkers, type InboundJobData } from '../workers/messageWorker.js';
import { imageBatchQueue } from '../lib/queues.js';
import { imgBufferKey, popImageBatch, restoreImageBatch } from '../lib/imageBuffer.js';
import { watDateKey } from '../lib/money.js';

const redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
const connection = { url: process.env.REDIS_URL! } as never;
const rand = () => Math.random().toString(36).slice(2, 10);
const entry = (id: string, caption = '') => JSON.stringify({ mediaId: id, caption, mime: 'image/jpeg' });
const ids = async (phone: string) => (await redis.lrange(imgBufferKey(phone), 0, -1)).map((s) => (JSON.parse(s) as { mediaId: string }).mediaId);
const sendsTo = (phone: string) => h.state.sent.filter((s) => s.to === phone && !s.body.includes('"status":"read"'));
const waitFor = async (fn: () => boolean | Promise<boolean>, ms = 15000) => {
  const t0 = Date.now();
  while (!(await fn())) { if (Date.now() - t0 > ms) throw new Error('timed out waiting'); await new Promise((r) => setTimeout(r, 50)); }
};

let phone: string;
const cleanup: (() => Promise<unknown>)[] = [];

beforeAll(async () => { await redis.ping(); });
afterAll(async () => { await redis.quit(); });
beforeEach(() => {
  phone = `23480${Math.floor(10000000 + Math.random() * 89999999)}`;
  Object.assign(h.state, { uploadFails: false, downloadGate: null, downloadFailuresLeft: 0, brainFails: false, flyerFails: false, flyerCalls: 0, aiPosterFails: false });
  h.state.claimed.clear(); h.state.sent.length = 0; h.state.downloadCalls.length = 0; h.state.videoStarted.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (_u: string, init?: { body?: string }) => {
    const body = String(init?.body ?? '');
    h.state.sent.push({ to: (JSON.parse(body || '{}') as { to?: string }).to ?? '', body });
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.out' }] }) } as never;
  }));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  for (const c of cleanup.splice(0)) await c().catch(() => undefined);
  await redis.del(imgBufferKey(phone), `lock:msg:${phone}`, `flyer:${phone}:${watDateKey()}`);
});

// ═════════════════════════ S7: the buffer primitives ═════════════════════════

describe('S7 (real Redis): popping and restoring the photo buffer', () => {
  it('restores a popped batch to the FRONT, in its original order, and refreshes the expiry', async () => {
    await redis.rpush(imgBufferKey(phone), entry('p1'), entry('p2'), entry('p3'));
    const popped = await popImageBatch(redis, phone);
    expect(popped.map((s) => JSON.parse(s).mediaId)).toEqual(['p1', 'p2', 'p3']);
    expect(await redis.llen(imgBufferKey(phone))).toBe(0);                    // the pop really removed them
    await restoreImageBatch(redis, phone, popped);
    expect(await ids(phone)).toEqual(['p1', 'p2', 'p3']);                     // same order, byte-identical entries
    expect(await redis.lrange(imgBufferKey(phone), 0, -1)).toEqual(popped);
    const ttl = await redis.pttl(imgBufferKey(phone));
    expect(ttl).toBeGreaterThan(100_000); expect(ttl).toBeLessThanOrEqual(120_000);
  });

  it('photos that arrive while a batch is being processed stay BEHIND the restored ones', async () => {
    await redis.rpush(imgBufferKey(phone), entry('old1'), entry('old2'));
    const popped = await popImageBatch(redis, phone);
    await redis.rpush(imgBufferKey(phone), entry('new1'), entry('new2'));     // arrive during processing
    await restoreImageBatch(redis, phone, popped);
    expect(await ids(phone)).toEqual(['old1', 'old2', 'new1', 'new2']);
  });

  it('restoring while photos keep arriving never loses or reorders anything (50 concurrent arrivals)', async () => {
    await redis.rpush(imgBufferKey(phone), entry('a'), entry('b'), entry('c'));
    const popped = await popImageBatch(redis, phone);
    await Promise.all([
      restoreImageBatch(redis, phone, popped),
      ...Array.from({ length: 50 }, (_, i) => redis.rpush(imgBufferKey(phone), entry(`n${i}`))),
    ]);
    const all = await ids(phone);
    expect(all.length).toBe(53);
    expect(all.slice(0, 3)).toEqual(['a', 'b', 'c']);                         // the restored batch is a contiguous prefix, in order
    expect(new Set(all).size).toBe(53);                                       // nothing duplicated
    const arrived = all.slice(3).map((x) => Number(x.slice(1)));
    expect(arrived).toEqual([...arrived].sort((x, y) => x - y));              // and the newcomers kept their own order (single connection ⇒ FIFO)
  });

  it('pop → restore → pop → restore repeatedly never duplicates the batch', async () => {
    await redis.rpush(imgBufferKey(phone), entry('x1'), entry('x2'));
    for (let i = 0; i < 5; i++) {
      const popped = await popImageBatch(redis, phone);
      expect(popped.length).toBe(2);
      await restoreImageBatch(redis, phone, popped);
    }
    expect(await ids(phone)).toEqual(['x1', 'x2']);
  });

  it('two flushes cannot take the same photo: the pop is atomic', async () => {
    await redis.rpush(imgBufferKey(phone), entry('s1'), entry('s2'), entry('s3'));
    const [a, b] = await Promise.all([popImageBatch(redis, phone), popImageBatch(redis, phone)]);
    expect(a.length + b.length).toBe(3);
    expect([a.length, b.length].sort()).toEqual([0, 3]);
  });

  it('restoring nothing is a no-op (never creates an empty key)', async () => {
    await restoreImageBatch(redis, phone, []);
    expect(await redis.exists(imgBufferKey(phone))).toBe(0);
  });
});

// ═════════════════════════ S7: every processing branch ═════════════════════════

describe('S7 (real Redis, faked services): flushImageBatch on every branch', () => {
  const seed = (...items: string[]) => redis.rpush(imgBufferKey(phone), ...items);

  it('1. a successful batch processes each image once and leaves the buffer empty', async () => {
    await seed(entry('a', 'Ankara gown 15k'), entry('b'), entry('c'));
    await flushImageBatch(phone, { final: false });
    expect(h.state.downloadCalls).toEqual(['a', 'b', 'c']);
    expect(h.state.videoStarted).toEqual(['Ankara gown']);
    expect(sendsTo(phone).length).toBe(1);
    expect(await ids(phone)).toEqual([]);
    await flushImageBatch(phone, { final: false });                           // a second flush finds nothing and does nothing
    expect(h.state.downloadCalls.length).toBe(3);
    expect(sendsTo(phone).length).toBe(1);
  });

  const branches: { name: string; items: string[]; fail: () => void }[] = [
    { name: 'quick-video path', items: [entry('q1', 'Ankara gown 15k'), entry('q2')], fail: () => { h.state.uploadFails = true; } },
    { name: 'single-image path', items: [entry('s1')], fail: () => { h.state.brainFails = true; } },
    { name: 'multi-image path', items: [entry('m1'), entry('m2'), entry('m3')], fail: () => { h.state.uploadFails = true; } },
    { name: 'flyer path (template)', items: [entry('f1', 'flyer gele 5k')], fail: () => { h.state.flyerFails = true; } },
    { name: 'flyer path (AI poster)', items: [entry('f1', 'AI flyer gele 5k')], fail: () => { h.state.aiPosterFails = true; } },
    { name: 'download failure', items: [entry('d1'), entry('d2')], fail: () => { h.state.downloadFailuresLeft = 99; } },
  ];

  for (const b of branches) {
    describe(b.name, () => {
      it('2/3/7. a failure that can be retried puts the photos back in order, and the failure is NOT reported as success', async () => {
        await seed(...b.items);
        const before = await ids(phone);
        b.fail();
        await expect(flushImageBatch(phone, { final: false })).rejects.toThrow();
        expect(await ids(phone)).toEqual(before);                             // not lost, same order
        expect(sendsTo(phone).length).toBe(0);                                // and no premature "sorry" while a retry is still coming
      });

      it('2b. the retry then succeeds on exactly the same photos', async () => {
        await seed(...b.items);
        const before = await ids(phone);
        b.fail();
        await expect(flushImageBatch(phone, { final: false })).rejects.toThrow();
        Object.assign(h.state, { uploadFails: false, brainFails: false, flyerFails: false, aiPosterFails: false, downloadFailuresLeft: 0 });
        h.state.downloadCalls.length = 0;
        await flushImageBatch(phone, { final: false });
        expect(await ids(phone)).toEqual([]);
        expect(h.state.downloadCalls).toEqual(before.slice(0, 5));            // each photo downloaded once on the retry
        expect(sendsTo(phone).length).toBe(1);                                // exactly one reply
      });

      it('6/7. on the LAST attempt the batch is not put back, it still fails loudly, and the sender is told to resend', async () => {
        await seed(...b.items);
        b.fail();
        await expect(flushImageBatch(phone, { final: true })).rejects.toThrow();
        expect(await ids(phone)).toEqual([]);                                 // stale photos must not resurface in the next batch
        const err = new Error('boom');
        onImageBatchFailed({ data: { phone }, attemptsMade: 3, opts: { attempts: 3 } } as never, err);
        await waitFor(() => sendsTo(phone).length > 0);
        expect(sendsTo(phone)[0]!.body).toMatch(/send them again/);          // a visible message to the sender
      });
    });
  }

  it('a failed flyer attempt gives back the owner\'s daily picture, so retries never use up the allowance', async () => {
    await seed(entry('f1', 'flyer gele 5k'));
    h.state.flyerFails = true;
    for (let i = 0; i < 3; i++) await expect(flushImageBatch(phone, { final: false })).rejects.toThrow();
    expect(Number((await redis.get(`flyer:${phone}:${watDateKey()}`)) ?? 0)).toBe(0);
  });

  it('4/5. photos arriving mid-processing are kept, and repeated failed attempts never duplicate the batch', async () => {
    await seed(entry('o1'), entry('o2'));
    let release!: () => void;
    h.state.downloadGate = new Promise<void>((r) => { release = r; });
    h.state.downloadFailuresLeft = 99;
    const running = flushImageBatch(phone, { final: false });                // pops o1,o2, then waits inside the download
    await waitFor(() => h.state.downloadCalls.length >= 2);
    await redis.rpush(imgBufferKey(phone), entry('n1'));                      // a new photo lands while it is being processed
    release();
    await expect(running).rejects.toThrow();
    expect(await ids(phone)).toEqual(['o1', 'o2', 'n1']);                     // originals first, newcomer kept behind them

    h.state.downloadGate = null;
    await expect(flushImageBatch(phone, { final: false })).rejects.toThrow(); // another failed attempt
    await expect(flushImageBatch(phone, { final: false })).rejects.toThrow(); // and another
    expect(await ids(phone)).toEqual(['o1', 'o2', 'n1']);                     // still exactly one copy each

    h.state.downloadFailuresLeft = 0; h.state.downloadCalls.length = 0;
    await flushImageBatch(phone, { final: false });
    expect(h.state.downloadCalls).toEqual(['o1', 'o2', 'n1']);                // processed once, in the right order
    expect(await ids(phone)).toEqual([]);
  });

  it('a failed batch never reports success even when the caller cannot retry (final is the default)', async () => {
    await seed(entry('z1'));
    h.state.brainFails = true;
    await expect(flushImageBatch(phone)).rejects.toThrow();
    expect(await ids(phone)).toEqual([]);
  });

  it('the failure message is only sent on the last attempt', () => {
    onImageBatchFailed({ data: { phone }, attemptsMade: 1, opts: { attempts: 3 } } as never, new Error('boom'));
    expect(sendsTo(phone).length).toBe(0);
  });
});

// ═════════════════════════ S7: the production workers, with real BullMQ retries ═════════════════════════

describe('S7 (real BullMQ): the production image worker retries a failed batch instead of losing it', () => {
  let workers: Worker[] = [];
  beforeAll(() => { workers = startMessageWorkers(); });
  afterAll(async () => { await Promise.all(workers.map((w) => w.close(true))); await imageBatchQueue.close().catch(() => undefined); });

  it('two failures then success: the photos are processed once, in order, and the owner gets one reply', async () => {
    await redis.rpush(imgBufferKey(phone), entry('w1', 'Ankara gown 15k'), entry('w2'));
    h.state.downloadFailuresLeft = 2;                                         // the first two download attempts fail
    await imageBatchQueue.add('flush', { phone });
    await waitFor(() => sendsTo(phone).length > 0, 18000);
    expect(h.state.videoStarted).toEqual(['Ankara gown']);
    expect(sendsTo(phone).length).toBe(1);
    expect(await ids(phone)).toEqual([]);
  }, 25000);

  it('a batch that keeps failing ends as a failed job, with one honest message to the sender', async () => {
    await redis.rpush(imgBufferKey(phone), entry('x1'), entry('x2'));
    h.state.downloadFailuresLeft = 99;
    await imageBatchQueue.add('flush', { phone });
    await waitFor(() => sendsTo(phone).length > 0, 20000);
    expect(sendsTo(phone)[0]!.body).toMatch(/send them again/);
    expect(await ids(phone)).toEqual([]);                                     // not left behind to resurface later
    await new Promise((r) => setTimeout(r, 500));
    expect(sendsTo(phone).length).toBe(1);                                    // told once, not once per attempt
  }, 25000);
});

// ═════════════════════════ S1: real BullMQ job data across retries and a worker crash ═════════════════════════

describe('S1 (real Redis + real BullMQ): the recovery marker survives retries and a crashed worker', () => {
  const msg = (id: string) => ({ id, from: phone, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'Hi' } }) as InboundJobData['msg'];
  const replies = () => sendsTo(phone).length;

  async function makeQueue() {
    const name = `test-inbound-${rand()}`;
    const q = new Queue<InboundJobData>(name, { connection, defaultJobOptions: { attempts: 3, backoff: { type: 'fixed', delay: 100 }, removeOnComplete: false, removeOnFail: false } });
    cleanup.push(async () => { await q.obliterate({ force: true }); await q.close(); });
    return { name, q };
  }

  it('a failure after the database claim but before "claimed" is saved: the next real attempt reads the marker from Redis and recovers', async () => {
    const { name, q } = await makeQueue();
    let attempts = 0;
    const w = new Worker<InboundJobData>(name, async (job, token) => {
      attempts += 1;
      if (attempts === 1) {                                                   // the first attempt "crashes" exactly when it would save `claimed`
        const real = job.updateData.bind(job);
        job.updateData = (async (d: InboundJobData) => { if (d.claimed) throw new Error('simulated crash before claimed was saved'); return real(d); }) as never;
      }
      return processInbound(job, token);
    }, { connection });
    cleanup.push(() => w.close(true));
    const job = await q.add('msg', { msg: msg(`wamid.${rand()}`), profileName: null }, { jobId: `wa-${rand()}` });

    await waitFor(async () => (await q.getJob(job.id!))?.finishedOn !== undefined);
    const done = (await q.getJob(job.id!))!;
    expect(await done.getState()).toBe('completed');
    expect(attempts).toBe(2);
    expect(done.data).toMatchObject({ claiming: true, claimed: true });      // persisted in real Redis
    expect(replies()).toBe(1);                                                // processed exactly once: not lost, not doubled
  }, 20000);

  it('a genuine duplicate delivery (a different job with the same message id) is dropped by the real queue path', async () => {
    const { name, q } = await makeQueue();
    const w = new Worker<InboundJobData>(name, processInbound, { connection });
    cleanup.push(() => w.close(true));
    const id = `wamid.${rand()}`;
    const a = await q.add('msg', { msg: msg(id), profileName: null }, { jobId: `wa-a-${rand()}` });
    await waitFor(async () => (await q.getJob(a.id!))?.finishedOn !== undefined);
    const b = await q.add('msg', { msg: msg(id), profileName: null }, { jobId: `wa-b-${rand()}` });
    await waitFor(async () => (await q.getJob(b.id!))?.finishedOn !== undefined);
    expect(replies()).toBe(1);
  }, 20000);

  it('a worker killed mid-job: BullMQ stalled-job recovery re-runs it, the marker is still there, and the message is processed once', async () => {
    const { name, q } = await makeQueue();
    let hung!: () => void; const hangStarted = new Promise<void>((r) => { hung = r; });
    // Worker 1 gets as far as the database claim, then freezes at the point where it would save `claimed` (as a killed process would).
    const w1 = new Worker<InboundJobData>(name, async (job, token) => {
      const real = job.updateData.bind(job);
      job.updateData = (async (d: InboundJobData) => { if (d.claimed) { hung(); return new Promise<void>(() => undefined); } return real(d); }) as never;
      return processInbound(job, token);
    }, { connection, lockDuration: 1000, stalledInterval: 500 });
    const job = await q.add('msg', { msg: msg(`wamid.${rand()}`), profileName: null }, { jobId: `wa-${rand()}` });
    await hangStarted;
    expect(h.state.claimed.size).toBe(1);                                     // the database row exists
    expect((await q.getJob(job.id!))!.data.claimed).toBeUndefined();          // but `claimed` was never saved
    expect((await q.getJob(job.id!))!.data.claiming).toBe(true);              // while the marker was
    await w1.close(true);                                                     // hard stop: the lock is not released
    await redis.del(`lock:msg:${phone}`);                                     // the per-phone lock has a 60s TTL; do not wait for it to expire

    const w2 = new Worker<InboundJobData>(name, processInbound, { connection, lockDuration: 1000, stalledInterval: 500 });
    cleanup.push(() => w2.close(true));
    await waitFor(async () => (await q.getJob(job.id!))?.finishedOn !== undefined, 15000);
    const done = (await q.getJob(job.id!))!;
    expect(await done.getState()).toBe('completed');
    expect(done.data).toMatchObject({ claiming: true, claimed: true });
    expect(replies()).toBe(1);                                                // before the fix this job completed silently with ZERO replies
  }, 25000);
});
