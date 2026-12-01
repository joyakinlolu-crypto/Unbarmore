/**
 * INTERIM financial safeguards (phase 1), proven END TO END with real Redis + the production BullMQ workers (real retries, 3 attempts):
 * before the safeguards, each failed attempt kept its charge (OCR 3×, flyer 3×, statement 3×, video 2 allowances + 1 bought credit + 3 job rows).
 * Faked: Supabase (an in-memory recorder of every RPC and write), the WhatsApp HTTP API, media download, Gemini, the flyer renderer.
 * These interim refunds are the FALLBACK used when migration 025 is not applied: the fake database answers "function not found" for the ledger
 * functions, so every charge takes the older counters. (With the ledger the lifecycle is charge once / settle / refund on permanent failure:
 * usageLifecycle.redis.test.ts.)
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
    REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
  });
  process.env.QUEUE_NAMESPACE = `t-interim-${Math.random().toString(36).slice(2, 8)}`;
  delete process.env.ADMIN_PHONE; delete process.env.OPS_ALERT_PHONE;
});

const h = vi.hoisted(() => {
  const state = {
    rpcs: [] as { name: string; args: Record<string, unknown> }[],
    writes: [] as { table: string; op: string; payload: Record<string, unknown> | undefined }[],
    jobsInserted: 0, uploadFails: false, ocrFails: false,
    sent: [] as { to: string; body: string }[],
  };
  const now = new Date().toISOString();
  const ownerRow = (phone: string) => ({ id: 'u1', business_id: 'b1', phone_number: phone, full_name: 'Ada', role: 'owner', is_active: true,
    businesses: { id: 'b1', name: 'Ada Fabrics', owner_phone: phone, subscription_tier: 'starter_5k', created_at: now, trial_ends_at: now, subscription_expires_at: now, logo_url: 'none', videos_used_this_month: 0, video_credits: 0 } });
  const chain = (table: string, op = 'select', payload?: Record<string, unknown>, eq: Record<string, unknown> = {}): any => new Proxy({}, {
    get(_t, prop: string) {
      if (prop === 'then') return (res: any, rej: any) => { if (op !== 'select') state.writes.push({ table, op, payload }); return Promise.resolve({ data: [], error: null }).then(res, rej); };
      if (prop === 'maybeSingle' || prop === 'single') return () => {
        if (table === 'business_users') return Promise.resolve({ data: ownerRow(String(eq.phone_number ?? '2348000000099')), error: null });
        if (table === 'products') return Promise.resolve({ data: { id: 'prod1', name: 'Ankara gown', sku_code: 'UNB-AAA', selling_price_ngn: 15000 }, error: null });
        if (table === 'video_jobs' && op === 'insert') { state.jobsInserted += 1; state.writes.push({ table, op, payload }); return Promise.resolve({ data: { id: `vj${state.jobsInserted}` }, error: null }); }
        return Promise.resolve({ data: null, error: null });
      };
      if (prop === 'eq') return (c: string, v: unknown) => chain(table, op, payload, { ...eq, [c]: v });
      if (['insert', 'update', 'upsert', 'delete'].includes(prop)) return (a?: Record<string, unknown>) => chain(table, prop, a, eq);
      return () => chain(table, op, payload, eq);
    },
  });
  const client = {
    from: (t: string) => chain(t),
    rpc: (name: string, args: Record<string, unknown>) => {
      state.rpcs.push({ name, args });
      if (/_op$|_scope$|stale_ops$/.test(name)) return Promise.resolve({ data: null, error: { code: 'PGRST202', message: `Could not find the function public.${name}` } });   // migration 025 not applied
      return Promise.resolve({ data: name.startsWith('consume') ? true : null, error: null });
    },
    storage: { from: () => ({ upload: async () => (state.uploadFails ? { error: { message: 'storage down' } } : { error: null }), createSignedUrl: async () => ({ data: { signedUrl: 'https://signed.example/x' }, error: null }) }) },
  };
  return { state, client };
});

vi.mock('@supabase/supabase-js', () => ({ createClient: () => h.client }));
vi.mock('../services/whatsapp.js', async (orig) => ({ ...(await orig<typeof import('../services/whatsapp.js')>()), downloadMedia: vi.fn(async (id: string) => ({ data: Buffer.from(id), mimeType: 'image/jpeg' })) }));
vi.mock('../services/geminiBrain.js', async (orig) => ({ ...(await orig<typeof import('../services/geminiBrain.js')>()),
  routeMessage: vi.fn(async () => ({ intent: 'VERIFY_BANK_ALERT' })),
  readBankAlert: vi.fn(async () => { if (h.state.ocrFails) throw new Error('Gemini 503 unavailable'); return { is_bank_alert: false, is_supplier_receipt: false }; }) }));
vi.mock('../services/flyer.js', async (orig) => ({ ...(await orig<typeof import('../services/flyer.js')>()), renderFlyer: vi.fn(async () => Buffer.from('png')) }));

import { Redis } from 'ioredis';
import { startMessageWorkers } from '../workers/messageWorker.js';
import { imageBatchQueue, inboundQueue, videoQueue } from '../lib/queues.js';
import { watDateKey } from '../lib/money.js';

const redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
const entry = (id: string, caption = '') => JSON.stringify({ mediaId: id, caption, mime: 'image/jpeg' });
const rpcs = (name: string, metric?: string) => h.state.rpcs.filter((r) => r.name === name && (metric === undefined || r.args.p_metric === metric)).length;
const sentTo = (phone: string, re: RegExp) => h.state.sent.some((s) => s.to === phone && re.test(s.body));
const waitFor = async (fn: () => boolean, ms = 25000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 100)); } };

let workers: { close: (force?: boolean) => Promise<void> }[] = []; let phone = '';
beforeAll(() => { workers = startMessageWorkers(); });
afterAll(async () => { await Promise.all(workers.map((w) => w.close(true))); await redis.quit(); });
beforeEach(async () => {
  phone = `23480${Math.floor(10000000 + Math.random() * 89999999)}`;
  Object.assign(h.state, { jobsInserted: 0, uploadFails: false, ocrFails: false });
  h.state.rpcs.length = 0; h.state.writes.length = 0; h.state.sent.length = 0;
  for (const k of [...(await redis.keys('vid_today:b1:*')), ...(await redis.keys('vid_set:b1:*'))]) await redis.del(k);
  await redis.del(`flyer:${phone}:${watDateKey()}`);
  vi.stubGlobal('fetch', vi.fn(async (_u: string, init?: { body?: string }) => { const b = String(init?.body ?? ''); h.state.sent.push({ to: (JSON.parse(b || '{}') as { to?: string }).to ?? '', body: b }); return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'w' }] }) } as never; }));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
const flush = async (...items: string[]) => { await redis.rpush(`img_buffer:${phone}`, ...items); await imageBatchQueue.add('flush', { phone }); };

describe('bank-screenshot scan (OCR allowance)', () => {
  it('AI keeps failing across all 3 attempts: net charge is ZERO and the owner is told', async () => {
    h.state.ocrFails = true; await flush(entry('s1'));
    await waitFor(() => sentTo(phone, /send them again/));
    expect(rpcs('consume_quota', 'ocr_scans_used_this_month')).toBe(3);      // each attempt charges (interim behaviour)…
    expect(rpcs('refund_quota', 'ocr_scans_used_this_month')).toBe(3);       // …and gives it back
  });
  it('a scan that completes keeps its charge', async () => {
    await flush(entry('s1')); await waitFor(() => sentTo(phone, /doesn.t look like a transfer/));
    expect(rpcs('consume_quota', 'ocr_scans_used_this_month')).toBe(1); expect(rpcs('refund_quota')).toBe(0);
  });
});

describe('template flyer (monthly allowance)', () => {
  it('storage fails after the flyer was drawn: net charge ZERO across 3 attempts', async () => {
    h.state.uploadFails = true; await flush(entry('f1', 'flyer gele 5k'));
    await waitFor(() => sentTo(phone, /send them again/));
    expect(rpcs('consume_flyer')).toBe(3); expect(rpcs('refund_flyer')).toBe(3);
  });
  it('a flyer that is made keeps its charge', async () => {
    await flush(entry('f1', 'flyer gele 5k')); await waitFor(() => sentTo(phone, /is ready/));
    expect(rpcs('consume_flyer')).toBe(1); expect(rpcs('refund_flyer')).toBe(0);
  });
});

describe('video (allowance, daily count, bought credit, job row)', () => {
  it('queueing keeps failing: every charge is returned, every job row is marked failed', async () => {
    const spy = vi.spyOn(videoQueue, 'add').mockRejectedValue(new Error('redis timeout'));
    try {
      await flush(entry('v1', 'Ankara gown 15k'), entry('v2'), entry('v3'));
      await waitFor(() => sentTo(phone, /send them again/));
      const took = rpcs('consume_quota', 'videos_used_this_month') + rpcs('consume_video_credit');
      const gave = rpcs('refund_quota', 'videos_used_this_month') + rpcs('refund_video_credit');
      expect(took).toBe(3); expect(gave).toBe(3);                              // net zero, whichever wallet paid
      expect(h.state.jobsInserted).toBe(3);
      expect(h.state.writes.filter((w) => w.table === 'video_jobs' && w.op === 'update' && w.payload?.status === 'failed').length).toBe(3);
      expect(Number((await redis.get(`vid_today:b1:${new Date(Date.now() + 3600_000).toISOString().slice(0, 10)}`)) ?? 0)).toBe(0);   // the daily count is returned too
    } finally { spy.mockRestore(); }
  });
  it('a video that is queued keeps its charge', async () => {
    const spy = vi.spyOn(videoQueue, 'add').mockResolvedValue({} as never);
    try {
      await flush(entry('v1', 'Ankara gown 15k'), entry('v2')); await waitFor(() => sentTo(phone, /Making your/));
      expect(rpcs('consume_quota', 'videos_used_this_month')).toBe(1); expect(rpcs('refund_quota')).toBe(0); expect(spy).toHaveBeenCalledTimes(1);
    } finally { spy.mockRestore(); }
  });
});

describe('statement PDF (through the real inbound queue)', () => {
  it('upload fails on every attempt: net charge ZERO', async () => {
    h.state.uploadFails = true;
    const id = `wamid.${Math.random().toString(36).slice(2)}`;
    await inboundQueue.add('msg', { msg: { id, from: phone, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'STATEMENT' } }, profileName: null }, { jobId: `wa-${id}` });
    await waitFor(() => sentTo(phone, /couldn.t process that/));
    expect(rpcs('consume_quota', 'pdf_receipts_used_this_month')).toBe(3); expect(rpcs('refund_quota', 'pdf_receipts_used_this_month')).toBe(3);
  });
});
