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
import { processInbound, type InboundJobData } from '../workers/messageWorker.js';
import { imgBufferKey } from '../lib/imageBuffer.js';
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
