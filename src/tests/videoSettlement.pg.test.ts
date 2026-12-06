/**
 * The video's money after it left the chat: render finished, render failed for good, or nobody finished it. REAL PostgreSQL ledger; the render itself
 * (ffmpeg, Gemini) is not run: these tests call the production functions that do the bookkeeping around it (workers/videoWorker.ts, jobs/stuckVideos.ts).
 * Establishes: a finished video is settled and announced ONCE; a cancelled one is never delivered afterwards; a video is refunded exactly once however
 * many paths (last failed attempt, 3-hour cleanup, a late worker) try; a refund never touches a settled charge.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const port = 41000 + Math.floor(Math.random() * 8000);
  (globalThis as { __PORT?: number }).__PORT = port;
  Object.assign(process.env, {
    SUPABASE_URL: `http://127.0.0.1:${port}`, SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'PNID', WHATSAPP_GRAPH_BASE: `http://127.0.0.1:${port}`,
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
    REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379', QUEUE_NAMESPACE: `t-vid-${Math.random().toString(36).slice(2, 8)}`,
  });
  delete process.env.ADMIN_PHONE; delete process.env.OPS_ALERT_PHONE;
});

import { Redis } from 'ioredis';
import { startFakeApi, type FakeApi } from './helpers/fakeApi.js';
import { pgAvailable, pgRpc, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';
import { announceVideo, failVideoForGood, markVideoCompleted } from '../workers/videoWorker.js';
import { cancelStuckVideos } from '../jobs/stuckVideos.js';
import { settleScope, __resetLedgerProbe } from '../db/supabase.js';
import { countVideoToday, videosToday } from '../lib/videoDaily.js';

const port = (globalThis as { __PORT?: number }).__PORT!;
const redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
const rnd = () => Math.random().toString(36).slice(2, 10);

describe.skipIf(!pgAvailable())('video settlement and refunds (real PostgreSQL ledger)', () => {
  let pg: ScratchPg; let api: FakeApi; const shops = new Map<string, Record<string, unknown>>();
  const col = (b: string, c: string) => pg.sql(`SELECT ${c} FROM businesses WHERE id = '${b}'`).then(Number);
  const state = (op: string) => pg.sql(`SELECT COALESCE((SELECT state FROM usage_ops WHERE op_key = '${op}'), 'none')`);
  const sends = (phone: string) => api.sent.filter((s) => s.to === phone).length;

  beforeAll(async () => {
    pg = await startScratchPg();
    api = await startFakeApi({ port, unique: { video_jobs: ['op_key'] }, defaults: { video_jobs: { status: 'queued' } }, owner: (p) => shops.get(p) ?? null, rpc: (n, a) => pgRpc(pg, n, a),
      readTable: async (t, params) => { if (t !== 'usage_ops') return undefined; const where = [...params].filter(([k]) => ['op_key', 'scope'].includes(k)).map(([k, v]) => `${k} = '${v.replace(/^eq\./, '')}'`).join(' AND ');
        return JSON.parse(await pg.sql(`SELECT COALESCE(json_agg(t), '[]') FROM (SELECT * FROM usage_ops ${where ? 'WHERE ' + where : ''} LIMIT 50) t`)); } });
  }, 120_000);
  afterAll(async () => { await api?.close(); await pg?.stop(); await redis.quit(); });
  beforeEach(() => { __resetLedgerProbe(); api.sent.length = 0; api.rpcCalls.length = 0; vi.spyOn(console, 'error').mockImplementation(() => undefined); vi.spyOn(console, 'warn').mockImplementation(() => undefined); });

  /** A shop that has just been charged for one included video, exactly as startVideoOnce does it. */
  async function chargedVideo(opts: { credit?: boolean } = {}) {
    const phone = `23480${Math.floor(10000000 + Math.random() * 89999999)}`;
    const biz = await pg.sql(`INSERT INTO businesses (name, owner_phone, subscription_tier, video_credits) VALUES ('S', '${phone}', 'starter_5k', 3) RETURNING id`).then((o) => o.split('\n')[0]!);
    const videoId = `vid-${rnd()}`; const scope = `video:${videoId}`;
    if (opts.credit) await pg.sql(`SELECT consume_video_credit_op('${scope}:credit', '${scope}', '${biz}')`);
    else { await pg.sql(`SELECT consume_quota_op('${scope}:incl', '${scope}', '${biz}', 'videos_used_this_month', 15, 1)`); await countVideoToday(biz, videoId); }
    const now = new Date().toISOString();
    shops.set(phone, { id: 'u', business_id: biz, phone_number: phone, role: 'owner', is_active: true, businesses: { id: biz, name: 'Ada Fabrics', owner_phone: phone, subscription_tier: 'starter_5k', created_at: now, trial_ends_at: now, subscription_expires_at: now, logo_url: 'none' } });
    api.tables.video_jobs = (api.tables.video_jobs ?? []).filter((r) => r.id !== videoId);
    api.tables.video_jobs.push({ id: videoId, business_id: biz, status: 'processing', credit_funded: !!opts.credit, created_at: new Date().toISOString() });
    const row = { id: videoId, credit_funded: !!opts.credit, voice_language: 'en-NG' } as Record<string, unknown>;
    const business = { id: biz, name: 'Ada Fabrics', owner_phone: phone, subscription_tier: 'starter_5k', sales_phone: null } as never;
    const product = { name: 'Gown', selling_price_ngn: 15000 } as never;
    return { phone, biz, videoId, scope, row, business, product, incl: `${scope}:incl`, credit: `${scope}:credit` };
  }
  const status = (id: string) => api.tables.video_jobs?.find((r) => r.id === id)?.status;

  it('a render that finishes: recorded, SETTLED, announced exactly once (even if the job runs the finishing steps again)', async () => {
    const v = await chargedVideo();
    expect(await markVideoCompleted(v.videoId, `${v.biz}/${v.videoId}.mp4`)).toBe(true);
    await settleScope(v.scope); await settleScope(v.scope);
    await announceVideo({ videoId: v.videoId, phone: v.phone, business: v.business, product: v.product, row: v.row, videoPath: 'p.mp4', bytes: 1_000_000 });
    await announceVideo({ videoId: v.videoId, phone: v.phone, business: v.business, product: v.product, row: v.row, videoPath: 'p.mp4', bytes: null });   // the re-run
    expect(sends(v.phone)).toBe(2);   // the video with its caption, then the buttons: each exactly once; the re-run adds none
    expect(await state(v.incl)).toBe('settled'); expect(await col(v.biz, 'videos_used_this_month')).toBe(1);
    // …and a later failure path can no longer take it back
    await failVideoForGood({ videoId: v.videoId, businessId: v.biz, phone: v.phone, productName: 'Gown', creditFunded: false });
    expect(await state(v.incl)).toBe('settled'); expect(await col(v.biz, 'videos_used_this_month')).toBe(1);
  });

  it('the 3-hour cleanup cancelled it first: the late worker delivers NOTHING and the charge stays refunded (no free video)', async () => {
    const v = await chargedVideo();
    api.tables.video_jobs!.find((r) => r.id === v.videoId)!.created_at = new Date(Date.now() - 4 * 3600_000).toISOString();
    expect(await cancelStuckVideos()).toBe(1);
    expect(status(v.videoId)).toBe('failed'); expect(await state(v.incl)).toBe('refunded'); expect(await col(v.biz, 'videos_used_this_month')).toBe(0);
    expect(await markVideoCompleted(v.videoId, 'late.mp4')).toBe(false);              // the worker finishes after the cancel
    expect(status(v.videoId)).toBe('failed'); expect(await col(v.biz, 'videos_used_this_month')).toBe(0);
    expect(await videosToday(v.biz)).toBe(0);
  });

  it('three paths all try to refund one failed video (last failed attempt twice + the cleanup): given back exactly ONCE', async () => {
    const v = await chargedVideo({ credit: true });
    expect(await col(v.biz, 'video_credits')).toBe(2);
    await failVideoForGood({ videoId: v.videoId, businessId: v.biz, phone: v.phone, productName: 'Gown', creditFunded: true });
    await failVideoForGood({ videoId: v.videoId, businessId: v.biz, phone: v.phone, productName: 'Gown', creditFunded: true });
    api.tables.video_jobs!.find((r) => r.id === v.videoId)!.created_at = new Date(Date.now() - 4 * 3600_000).toISOString();
    api.tables.video_jobs!.find((r) => r.id === v.videoId)!.status = 'processing';
    await cancelStuckVideos();
    expect(await col(v.biz, 'video_credits')).toBe(3);                                 // 3 bought, 1 spent, 1 returned: back to 3, never 4 or 5
    expect(await state(v.credit)).toBe('refunded');
    expect(sends(v.phone)).toBeGreaterThanOrEqual(1);
    expect(api.sent.filter((s) => s.to === v.phone && /failed to render/.test(JSON.stringify(s.body))).length).toBe(1);   // the failure notice, once
  });

  it('a stuck video that was charged BEFORE the ledger existed (no ledger rows) is still refunded, once, from the older counter', async () => {
    const phone = `23480${Math.floor(10000000 + Math.random() * 89999999)}`;
    const biz = await pg.sql(`INSERT INTO businesses (name, owner_phone, subscription_tier, videos_used_this_month) VALUES ('Old', '${phone}', 'starter_5k', 4) RETURNING id`).then((o) => o.split('\n')[0]!);
    const now = new Date().toISOString();
    shops.set(phone, { id: 'u', business_id: biz, phone_number: phone, role: 'owner', is_active: true, businesses: { id: biz, name: 'Old', owner_phone: phone, subscription_tier: 'starter_5k', created_at: now, trial_ends_at: now, subscription_expires_at: now, logo_url: 'none' } });
    api.tables.video_jobs = [{ id: 'old-vid', business_id: biz, status: 'queued', credit_funded: false, created_at: new Date(Date.now() - 5 * 3600_000).toISOString() }];
    await cancelStuckVideos();
    expect(await col(biz, 'videos_used_this_month')).toBe(3);
  });

  it('RECONCILIATION: after finishing, failing and leaving several videos unresolved, the counters equal the ledger', async () => {
    const biz = await pg.sql(`INSERT INTO businesses (name, owner_phone, subscription_tier, video_credits) VALUES ('R', 'r${rnd()}', 'starter_5k', 0) RETURNING id`).then((o) => o.split('\n')[0]!);
    for (let i = 0; i < 9; i++) await pg.sql(`SELECT consume_quota_op('video:r${i}:incl', 'video:r${i}', '${biz}', 'videos_used_this_month', 15, 1)`);
    for (let i = 0; i < 3; i++) await pg.sql(`SELECT settle_scope('video:r${i}')`);                               // finished
    for (let i = 3; i < 6; i++) await Promise.all([pg.sql(`SELECT refund_scope('video:r${i}')`), pg.sql(`SELECT refund_scope('video:r${i}')`)]);   // failed (two paths at once)
    // i = 6..8: unresolved. They STAY charged (no automatic refund): the counter and the ledger still agree.
    const ledger = Number(await pg.sql(`SELECT COALESCE(SUM(amount),0) FROM usage_ops WHERE business_id='${biz}' AND state IN ('charged','settled')`));
    expect(await col(biz, 'videos_used_this_month')).toBe(ledger); expect(ledger).toBe(6);
  });
});
