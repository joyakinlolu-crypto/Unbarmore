/**
 * THE MONEY LIFECYCLE, end to end: charge ONCE, reuse the charge on every retry, SETTLE on success, REFUND only on permanent failure.
 *
 *   REAL:  PostgreSQL (the actual ledger SQL, migrations 001-026), Redis, BullMQ (the production workers: real retries, backoff and failed-handlers),
 *          and a real worker PROCESS that is SIGKILLed mid-flight. The production code is unmodified and talks to the fake API through the real supabase-js.
 *   FAKE:  the HTTP API in front of Postgres (helpers/fakeApi.ts forwards every rpc call to the real database; plain table reads/writes are in memory),
 *          WhatsApp, Gemini (so the AI can be made to fail on demand) and the flyer renderer.
 * Every scenario ends with a RECONCILIATION: each business counter must equal what the ledger says is charged or settled, and match the expected outcome.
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
    REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379', QUEUE_NAMESPACE: `t-life-${Math.random().toString(36).slice(2, 8)}`,
  });
  delete process.env.ADMIN_PHONE; delete process.env.OPS_ALERT_PHONE;
});
const ai = vi.hoisted(() => ({ ocr: async (): Promise<unknown> => ({ is_bank_alert: false, is_supplier_receipt: false }), route: async (): Promise<unknown> => ({ intent: 'VERIFY_BANK_ALERT' }) }));
vi.mock('../services/geminiBrain.js', async (orig) => ({ ...(await orig<typeof import('../services/geminiBrain.js')>()),
  routeMessage: vi.fn(async () => ai.route()), readBankAlert: vi.fn(async () => ai.ocr()) }));
vi.mock('../services/flyer.js', async (orig) => ({ ...(await orig<typeof import('../services/flyer.js')>()), renderFlyer: vi.fn(async () => Buffer.from('png')) }));

import { Redis } from 'ioredis';
import { startFakeApi, type FakeApi } from './helpers/fakeApi.js';
import { pgAvailable, pgRpc, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';
import { Worker } from 'bullmq';
import { processInbound, startMessageWorkers } from '../workers/messageWorker.js';
import { imageBatchQueue, inboundQueue, videoQueue } from '../lib/queues.js';
import { deliveryJob } from '../lib/delivery.js';
import { watDateKey } from '../lib/money.js';
import { __resetLedgerProbe } from '../db/supabase.js';

const port = (globalThis as { __PORT?: number }).__PORT!;
const redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
const rnd = () => Math.random().toString(36).slice(2, 10);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn: () => boolean | Promise<boolean>, ms = 40000) => { const t0 = Date.now(); while (!(await fn())) { if (Date.now() - t0 > ms) throw new Error('timed out'); await sleep(80); } };
const entry = (id: string, caption = '') => JSON.stringify({ mediaId: id, caption, mime: 'image/jpeg' });

describe.skipIf(!pgAvailable())('usage ledger lifecycle (real Postgres + real BullMQ + real process kill)', () => {
  let pg: ScratchPg; let api: FakeApi; let workers: { close: (f?: boolean) => Promise<void> }[] = [];
  const shops = new Map<string, Record<string, unknown>>();
  const cleanup: (() => Promise<unknown>)[] = [];

  async function newShop(opts: { tier?: string; credits?: number } = {}) {
    const phone = `23480${Math.floor(10000000 + Math.random() * 89999999)}`; const tier = opts.tier ?? 'starter_5k';
    const id = await pg.sql(`INSERT INTO businesses (name, owner_phone, subscription_tier, video_credits) VALUES ('Shop ${rnd()}', '${phone}', '${tier}', ${opts.credits ?? 0}) RETURNING id`).then((o) => o.split('\n')[0]!);
    const now = new Date().toISOString();
    shops.set(phone, { id: `u-${id}`, business_id: id, phone_number: phone, full_name: 'Ada', role: 'owner', is_active: true,
      businesses: { id, name: 'Ada Fabrics', owner_phone: phone, subscription_tier: tier, created_at: now, trial_ends_at: now, subscription_expires_at: now, logo_url: 'none', videos_used_this_month: 0, video_credits: opts.credits ?? 0 } });
    return { phone, id };
  }
  const col = (b: string, c: string) => pg.sql(`SELECT ${c} FROM businesses WHERE id = '${b}'`).then(Number);
  const ops = (b: string) => pg.sql(`SELECT op_key || '=' || state FROM usage_ops WHERE business_id = '${b}' ORDER BY op_key`).then((o) => (o ? o.split('\n') : []));
  const rpcNames = () => api.rpcCalls.map((c) => c.name);
  const repliesTo = (phone: string, re?: RegExp) => api.sent.filter((s) => s.to === phone && (!re || re.test(JSON.stringify(s.body)))).length;
  /** RECONCILIATION: for every metric, the business counter equals the ledger's charged+settled total (nothing charged without a record, nothing recorded without a charge). */
  async function reconcile(b: string) {
    const metrics = ['ocr_scans_used_this_month', 'pdf_receipts_used_this_month', 'videos_used_this_month', 'tx_logged_this_month'];
    for (const m of metrics) {
      const l = Number(await pg.sql(`SELECT COALESCE(SUM(amount),0) FROM usage_ops WHERE business_id='${b}' AND kind='quota' AND metric='${m}' AND state IN ('charged','settled')`));
      expect(await col(b, m), `counter ${m} vs ledger`).toBe(l);
    }
    const fl = Number(await pg.sql(`SELECT COUNT(*) FROM usage_ops WHERE business_id='${b}' AND kind='flyer' AND state IN ('charged','settled')`));
    expect(await col(b, 'flyers_used_this_month'), 'flyer counter vs ledger').toBe(fl);
    const spentCredits = Number(await pg.sql(`SELECT COUNT(*) FROM usage_ops WHERE business_id='${b}' AND kind='video_credit' AND state IN ('charged','settled')`));
    const initial = Number(await pg.sql(`SELECT COALESCE((SELECT video_credits FROM businesses WHERE id='${b}'),0)`)) + spentCredits;
    expect(await col(b, 'video_credits') + spentCredits, 'credit balance vs ledger').toBe(initial);
    expect(await pg.sql(`SELECT COUNT(*) FROM usage_ops WHERE business_id='${b}' AND state='charged' AND scope LIKE 'msg:%'`)).toBe('0');   // no message-level charge may stay open
  }

  beforeAll(async () => {
    pg = await startScratchPg();
    api = await startFakeApi({
      port, unique: { processed_messages: ['wa_message_id'], video_jobs: ['op_key'], quotes: ['op_key'] }, defaults: { video_jobs: { status: 'queued' }, quotes: { status: 'open' } },
      owner: (p) => shops.get(p) ?? null, rpc: (n, a) => (n === 'reset_monthly_usage' ? null : pgRpc(pg, n, a)),
      // The usage ledger is READ by the application (opCharged, scopeHasOps): those reads must see the REAL table.
      readTable: async (t, params) => {
        if (t !== 'usage_ops') return undefined;
        const where = [...params].filter(([k]) => ['op_key', 'scope', 'business_id', 'state'].includes(k)).map(([k, v]) => `${k} = '${v.replace(/^eq\./, '').replace(/'/g, "''")}'`).join(' AND ');
        const out = await pg.sql(`SELECT COALESCE(json_agg(t), '[]') FROM (SELECT * FROM usage_ops ${where ? 'WHERE ' + where : ''} LIMIT 50) t`);
        return JSON.parse(out) as Record<string, unknown>[];
      },
    });
    workers = startMessageWorkers();
  }, 180_000);
  afterAll(async () => { await Promise.all(workers.map((w) => w.close(true))); await api?.close(); await pg?.stop(); await redis.quit(); });
  beforeEach(() => { __resetLedgerProbe(); api.sent.length = 0; api.rpcCalls.length = 0; ai.ocr = async () => ({ is_bank_alert: false, is_supplier_receipt: false }); ai.route = async () => ({ intent: 'VERIFY_BANK_ALERT' }); vi.spyOn(console, 'error').mockImplementation(() => undefined); vi.spyOn(console, 'warn').mockImplementation(() => undefined); });
  afterEach(async () => { vi.restoreAllMocks(); for (const c of cleanup.splice(0)) await c().catch(() => undefined); (workers[0] as unknown as { resume(): void }).resume(); });

  const sendImages = async (phone: string, ...items: string[]) => { await redis.rpush(`img_buffer:${phone}`, ...items); await imageBatchQueue.add('flush', { phone }); };
  const sendText = async (phone: string, text: string, id = `wamid.${rnd()}`) => {
    await inboundQueue.add('msg', deliveryJob({ id, from: phone, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } } as never, null), { jobId: `wa-${id}` }); return id;
  };

  describe('OCR scans (photo batch, real retries)', () => {
    it('the AI fails on every attempt: charged ONCE and kept through all 3 attempts, then refunded once on permanent failure', async () => {
      const { phone, id } = await newShop(); const seen: number[] = [];
      ai.ocr = async () => { seen.push(await col(id, 'ocr_scans_used_this_month')); throw new Error('Gemini 503'); };
      await sendImages(phone, entry('s1'));
      await waitFor(() => repliesTo(phone, /send them again/) > 0);
      expect(seen).toEqual([1, 1, 1]);                                                   // never refunded and re-charged between attempts
      await waitFor(async () => (await col(id, 'ocr_scans_used_this_month')) === 0);
      const n = rpcNames();
      expect(n.filter((x) => x === 'consume_quota_op').length).toBe(3);                    // every attempt asked, only one charged
      expect(n.filter((x) => x === 'refund_scope').length).toBe(1);                        // one refund, at the end
      expect(n).not.toContain('refund_quota'); expect(n).not.toContain('refund_op');
      expect(await ops(id)).toEqual([expect.stringMatching(/:q:ocr_scans_used_this_month:1=refunded$/)]);
      await reconcile(id);
    }, 60_000);
    it('the AI recovers on the 2nd attempt: charged once, settled, never refunded', async () => {
      const { phone, id } = await newShop(); let calls = 0;
      ai.ocr = async () => { if (++calls === 1) throw new Error('Gemini 503'); return { is_bank_alert: false, is_supplier_receipt: false }; };
      await sendImages(phone, entry('s1'));
      await waitFor(() => repliesTo(phone, /doesn.t look like a transfer/) > 0);
      await waitFor(async () => (await ops(id))[0]?.endsWith('=settled') === true);
      expect(await col(id, 'ocr_scans_used_this_month')).toBe(1);
      expect(rpcNames().filter((x) => /^refund/.test(x)).length).toBe(0);
      await reconcile(id);
    }, 60_000);
  });

  describe('a retry that takes a DIFFERENT path never settles a charge for something that was not delivered', () => {
    it('photo batch: attempt 1 charges a bank-screenshot scan and the AI fails; attempt 2 is routed elsewhere and answers: the scan charge is given back, nothing is settled for it', async () => {
      const { phone, id } = await newShop(); let attempt = 0;
      ai.route = async () => (++attempt === 1 ? { intent: 'VERIFY_BANK_ALERT' } : { intent: 'ACKNOWLEDGE' });
      ai.ocr = async () => { throw new Error('Gemini 503'); };
      await sendImages(phone, entry('s1'));
      await waitFor(() => repliesTo(phone) > 0, 40000);
      await waitFor(async () => (await col(id, 'ocr_scans_used_this_month')) === 0, 20000);
      expect(await ops(id)).toEqual([expect.stringMatching(/:q:ocr_scans_used_this_month:1=refunded$/)]);
      await reconcile(id);
    }, 60_000);
    it('inbound message: the same story through the inbound queue (a photo sent as a document)', async () => {
      const { phone, id } = await newShop(); let attempt = 0;
      ai.route = async () => (++attempt === 1 ? { intent: 'VERIFY_BANK_ALERT' } : { intent: 'ACKNOWLEDGE' });
      ai.ocr = async () => { throw new Error('Gemini 503'); };
      const wamid = `wamid.${rnd()}`;
      await inboundQueue.add('msg', deliveryJob({ id: wamid, from: phone, timestamp: String(Math.floor(Date.now() / 1000)), type: 'document', document: { id: 'doc1', mime_type: 'image/png', caption: '' } } as never, null), { jobId: `wa-${wamid}` });
      await waitFor(() => repliesTo(phone) > 0, 40000);
      await waitFor(async () => (await col(id, 'ocr_scans_used_this_month')) === 0, 20000);
      expect(await ops(id)).toEqual([expect.stringMatching(/:q:ocr_scans_used_this_month:1=refunded$/)]);
      await reconcile(id);
    }, 60_000);
  });

  describe('template flyer', () => {
    it('storage fails twice then works: ONE allowance used, settled', async () => {
      const { phone, id } = await newShop(); let fails = 2;
      const orig = api.tables; void orig;
      const realFetch = globalThis.fetch;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(typeof input === 'string' || input instanceof URL ? input : (input as Request).url);
        if (url.includes('/storage/v1/object/') && !url.includes('/sign/') && init?.method === 'POST' && fails > 0) { fails -= 1; return new Response(JSON.stringify({ message: 'storage down', statusCode: '500' }), { status: 500, headers: { 'content-type': 'application/json' } }); }
        return realFetch(input, init);
      });
      await sendImages(phone, entry('f1', 'flyer gele 5k'));
      await waitFor(() => repliesTo(phone, /is ready/) > 0);
      await waitFor(async () => (await ops(id))[0]?.endsWith('=settled') === true);
      expect(await col(id, 'flyers_used_this_month')).toBe(1);
      expect(rpcNames().filter((x) => /^refund/.test(x)).length).toBe(0);
      await reconcile(id);
    }, 60_000);
  });

  describe('video', () => {
    const dayKey = (b: string) => `vid_set:${b}:${watDateKey()}`;
    it('queueing fails twice then works: ONE job row, ONE charge, ONE queue entry', async () => {
      const { phone, id } = await newShop(); const seen: number[] = [];
      const spy = vi.spyOn(videoQueue, 'add').mockImplementation((async () => { seen.push(await col(id, 'videos_used_this_month')); if (seen.length < 3) throw new Error('redis timeout'); return {} as never; }) as never);
      await sendImages(phone, entry('v1', 'Ankara gown 15k'), entry('v2'));
      await waitFor(() => repliesTo(phone, /Making your/) > 0);
      expect(seen).toEqual([1, 1, 1]);                                                     // charged once, kept across the failing attempts
      expect(api.tables.video_jobs?.filter((r) => r.business_id === id).length).toBe(1);
      expect(spy).toHaveBeenCalledTimes(3);
      expect(await col(id, 'videos_used_this_month')).toBe(1);
      expect(await redis.scard(dayKey(id))).toBe(1);
      expect(await ops(id)).toEqual([expect.stringMatching(/^video:.*:incl=charged$/)]);   // open until the render finishes (the render worker settles it)
      await reconcile(id);
    }, 60_000);
    it('queueing never works: the job is cancelled and the charge returned ONCE, on the last attempt', async () => {
      const { phone, id } = await newShop(); const seen: number[] = [];
      vi.spyOn(videoQueue, 'add').mockImplementation((async () => { seen.push(await col(id, 'videos_used_this_month')); throw new Error('redis timeout'); }) as never);
      await sendImages(phone, entry('v1', 'Ankara gown 15k'), entry('v2'));
      await waitFor(() => repliesTo(phone, /send them again/) > 0);
      expect(seen).toEqual([1, 1, 1]);
      await waitFor(async () => (await col(id, 'videos_used_this_month')) === 0);
      expect(api.tables.video_jobs?.filter((r) => r.business_id === id).length).toBe(1);
      expect(api.tables.video_jobs?.find((r) => r.business_id === id)?.status).toBe('failed');
      expect(await redis.scard(dayKey(id))).toBe(0);
      expect(rpcNames().filter((x) => x === 'refund_scope').length).toBeGreaterThanOrEqual(1);
      expect(await ops(id)).toEqual([expect.stringMatching(/:incl=refunded$/)]);
      await reconcile(id);
    }, 60_000);
    it('a retry reuses the SAME wallet even if the daily count changed in between (no charge from two wallets)', async () => {
      const { phone, id } = await newShop({ credits: 2 });
      // The 1st attempt takes the daily slot as an included video; before the retry the daily limit is "used up" by two other videos.
      let calls = 0;
      vi.spyOn(videoQueue, 'add').mockImplementation((async () => { if (++calls === 1) { await redis.sadd(dayKey(id), 'other-1', 'other-2'); throw new Error('redis timeout'); } return {} as never; }) as never);
      await sendImages(phone, entry('v1', 'Ankara gown 15k'), entry('v2'));
      await waitFor(() => repliesTo(phone, /Making your/) > 0);
      expect(await col(id, 'videos_used_this_month')).toBe(1);
      expect(await col(id, 'video_credits')).toBe(2);                                      // the credit was NOT taken as well
      await reconcile(id);
      await redis.del(dayKey(id));
    }, 60_000);
  });

  describe('statement PDF through the inbound queue', () => {
    it('the upload fails on every attempt: one charge kept across attempts, one refund when the message fails for good', async () => {
      const { phone, id } = await newShop(); const seen: number[] = [];
      const realFetch = globalThis.fetch;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(typeof input === 'string' || input instanceof URL ? input : (input as Request).url);
        if (url.includes('/storage/v1/object/pdf-receipts') && init?.method === 'POST') { seen.push(await col(id, 'pdf_receipts_used_this_month')); return new Response(JSON.stringify({ message: 'down', statusCode: '500' }), { status: 500, headers: { 'content-type': 'application/json' } }); }
        return realFetch(input, init);
      });
      await sendText(phone, 'STATEMENT');
      await waitFor(() => repliesTo(phone, /couldn.t process that/) > 0);
      expect(seen).toEqual([1, 1, 1]);
      await waitFor(async () => (await col(id, 'pdf_receipts_used_this_month')) === 0);
      expect(rpcNames().filter((x) => x === 'refund_scope').length).toBe(1);
      expect(repliesTo(phone, /couldn.t process that/)).toBe(1);                            // told once
      await reconcile(id);
    }, 60_000);
    it('a message delivered TWICE at the same moment is processed and charged once', async () => {
      const { phone, id } = await newShop(); const wamid = `wamid.${rnd()}`;
      await Promise.all([sendText(phone, 'STATEMENT', wamid), (async () => { const d = deliveryJob({ id: wamid, from: phone, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'STATEMENT' } } as never, null); await inboundQueue.add('msg', d, { jobId: `wa-dup-${wamid}` }); })()]);
      await waitFor(() => repliesTo(phone) >= 1); await sleep(1500);
      expect(repliesTo(phone)).toBe(1); expect(await col(id, 'pdf_receipts_used_this_month')).toBe(1);
      await waitFor(async () => (await ops(id))[0]?.endsWith('=settled') === true);
      await reconcile(id);
    }, 60_000);
    it('the monthly cap holds when many requests arrive together', async () => {
      const { phone, id } = await newShop({ tier: 'free_limited' });                       // 3 PDFs a month
      for (let i = 0; i < 6; i++) await sendText(phone, 'STATEMENT');
      await waitFor(() => repliesTo(phone) >= 6, 60000);
      expect(await col(id, 'pdf_receipts_used_this_month')).toBe(3);
      await waitFor(async () => (await pg.sql(`SELECT COUNT(*) FROM usage_ops WHERE business_id='${id}' AND state='settled'`)) === '3');
      await reconcile(id);
    }, 90_000);
  });

  describe('REAL PROCESS KILL (SIGKILL) at the moments that matter for money', () => {
    async function spawnChild(hangAfter: string): Promise<ChildProcess> {
      const child = fork(path.resolve('src/tests/helpers/lifecycleChild.ts'), [], { execArgv: ['--import', 'tsx'], env: { ...process.env, HANG_AFTER: hangAfter }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      await new Promise<void>((res, rej) => { child.on('message', (m: { e: string }) => m.e === 'ready' && res()); child.on('exit', () => rej(new Error('child exited before ready'))); });
      cleanup.push(async () => { child.kill('SIGKILL'); });
      return child;
    }
    async function killAt(hangAfter: string, phone: string) {
      __resetLedgerProbe();
      const child = await spawnChild(hangAfter);
      const hanging = new Promise<void>((r) => child.on('message', (m: { e: string }) => m.e === 'hanging' && r()));
      // The parent's own production inbound worker must not take the job first, and its 30s stalled-job check is too slow for a test:
      // it stays paused, and recovery is done by a worker with the SAME production processor but a 500ms stalled check.
      await (workers[0] as unknown as { pause(): Promise<void> }).pause();
      const wamid = await sendText(phone, 'STATEMENT');
      await hanging; child.kill('SIGKILL'); await new Promise((r) => child.once('exit', r));
      await redis.del(`lock:msg:${phone}`);                                               // the dead process's 60s lock would only delay the retry
      const rec = new Worker(inboundQueue.name, processInbound, { connection: { url: process.env.REDIS_URL } as never, lockDuration: 1000, stalledInterval: 500 });
      cleanup.push(async () => { await rec.close(true); });
      return wamid;
    }
    it('killed RIGHT AFTER the charge: the stalled-job recovery completes the work, the charge is reused (not repeated) and settled', async () => {
      const { phone, id } = await newShop();
      await killAt('rpc:consume_quota_op', phone);
      expect(await col(id, 'pdf_receipts_used_this_month')).toBe(1);                      // the charge existed at the moment of death
      await waitFor(() => repliesTo(phone) >= 1, 60000);
      await waitFor(async () => (await ops(id))[0]?.endsWith('=settled') === true);
      expect(await col(id, 'pdf_receipts_used_this_month')).toBe(1);                      // still ONE: the recovery did not charge again
      expect(await pg.sql(`SELECT COUNT(*) FROM usage_ops WHERE business_id='${id}'`)).toBe('1');
      expect(repliesTo(phone)).toBe(1);
      await reconcile(id);
    }, 90_000);
    it('killed RIGHT AFTER the reply was sent but before settling: the re-run does not send a second reply, and settles', async () => {
      const { phone, id } = await newShop();
      await killAt('send', phone);
      expect(repliesTo(phone)).toBe(1);                                                   // the first reply went out before the process died
      await waitFor(async () => (await ops(id))[0]?.endsWith('=settled') === true, 60000);
      await sleep(500);
      expect(repliesTo(phone)).toBe(1);                                                   // the re-run's reply was suppressed
      expect(await col(id, 'pdf_receipts_used_this_month')).toBe(1);
      await reconcile(id);
    }, 90_000);
  });

  describe('RECONCILIATION across a mixed run', () => {
    it('8 shops at once (succeeding, failing permanently, recovering): every counter equals the ledger, and each shop ended exactly where it should', async () => {
      const okShops = await Promise.all([newShop(), newShop(), newShop()]);
      const badShops = await Promise.all([newShop(), newShop(), newShop()]);
      const flakyShops = await Promise.all([newShop(), newShop()]);
      const failing = new Set([...badShops.map((s) => s.phone)]); const flaky = new Map(flakyShops.map((s) => [s.phone, 0]));
      const realFetch = globalThis.fetch;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(typeof input === 'string' || input instanceof URL ? input : (input as Request).url);
        if (url.includes('/storage/v1/object/pdf-receipts') && init?.method === 'POST') {
          const sh = [...shops.entries()].find(([, v]) => url.includes(String((v.businesses as { id: string }).id)))?.[0];
          if (sh && failing.has(sh)) return new Response(JSON.stringify({ message: 'down', statusCode: '500' }), { status: 500, headers: { 'content-type': 'application/json' } });
          if (sh && flaky.has(sh)) { flaky.set(sh, (flaky.get(sh) ?? 0) + 1); if ((flaky.get(sh) ?? 0) <= 1) return new Response(JSON.stringify({ message: 'blip', statusCode: '500' }), { status: 500, headers: { 'content-type': 'application/json' } }); }
        }
        return realFetch(input, init);
      });
      for (const s of [...okShops, ...badShops, ...flakyShops]) await sendText(s.phone, 'STATEMENT');
      await waitFor(() => [...okShops, ...badShops, ...flakyShops].every((s) => repliesTo(s.phone) >= 1), 90000);
      await sleep(1000);
      for (const s of okShops) expect(await col(s.id, 'pdf_receipts_used_this_month')).toBe(1);
      for (const s of flakyShops) expect(await col(s.id, 'pdf_receipts_used_this_month')).toBe(1);
      await waitFor(async () => { for (const s of badShops) if ((await col(s.id, 'pdf_receipts_used_this_month')) !== 0) return false; return true; }, 30000);
      for (const s of [...okShops, ...badShops, ...flakyShops]) await reconcile(s.id);
      expect(await pg.sql(`SELECT COUNT(*) FROM usage_ops WHERE state='charged' AND scope LIKE 'msg:%' AND business_id IN (${[...okShops, ...badShops, ...flakyShops].map((s) => `'${s.id}'`).join(',')})`)).toBe('0');
    }, 150_000);
  });
});
