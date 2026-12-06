/**
 * THE WHOLE VIDEO JOB, with REAL Gemini (photo clean-up, script, voice) and REAL ffmpeg, through the production `processVideo`, the real usage ledger in
 * PostgreSQL, and the real WhatsApp/storage calls going to the fake HTTP API.
 *   GEMINI_E2E=1          needs a real GEMINI_API_KEY in the environment; makes real (paid, small) Gemini calls. Skipped otherwise.
 *   GEMINI_E2E_NETWORK=1  needs only internet access: proves that a REAL Google rejection (bad key) ends in one refund and one apology. Free.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const realKey = process.env.GEMINI_E2E === '1' ? process.env.GEMINI_API_KEY : undefined;
vi.hoisted(() => {
  const port = 41000 + Math.floor(Math.random() * 8000);
  (globalThis as { __PORT?: number }).__PORT = port;
  Object.assign(process.env, {
    SUPABASE_URL: `http://127.0.0.1:${port}`, SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'PNID', WHATSAPP_GRAPH_BASE: `http://127.0.0.1:${port}`,
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
    QUEUE_NAMESPACE: `t-e2e-${Math.random().toString(36).slice(2, 8)}`,
    GEMINI_API_KEY: process.env.GEMINI_E2E === '1' && process.env.GEMINI_API_KEY ? process.env.GEMINI_API_KEY : 'AIzaSyINVALID-key-for-the-failure-path-000000',
  });
  delete process.env.ADMIN_PHONE; delete process.env.OPS_ALERT_PHONE;
});

import { startFakeApi, type FakeApi } from './helpers/fakeApi.js';
import { pgAvailable, pgRpc, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';
import { announceVideo, processVideo } from '../workers/videoWorker.js';
import { getBusiness, getProduct } from '../db/supabase.js';
import { isRecentVideo } from '../lib/videoFix.js';
import { __resetLedgerProbe } from '../db/supabase.js';

const port = (globalThis as { __PORT?: number }).__PORT!;
const want = !!realKey || process.env.GEMINI_E2E_NETWORK === '1';
const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const q = (v: string) => `'${v.replace(/'/g, "''")}'`;

describe.skipIf(!want || !pgAvailable() || !hasFfmpeg)('video job end to end (real Gemini + real ffmpeg)', () => {
  let pg: ScratchPg; let api: FakeApi; let dir = ''; let photo!: Buffer;
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'unb-e2e-'));
    const f = path.join(dir, 'p.png'); execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=900x1200:rate=1:duration=1', '-frames:v', '1', f]); photo = await fs.readFile(f);
    pg = await startScratchPg();
    api = await startFakeApi({ port, storageBytes: photo, rpc: (n, a) => pgRpc(pg, n, a), unique: { video_jobs: ['op_key'] },
      readTable: async (t, params) => { if (t !== 'usage_ops') return undefined; const w = [...params].filter(([k, v]) => ['op_key', 'scope'].includes(k) && v.startsWith('eq.')).map(([k, v]) => `${k} = '${v.slice(3)}'`).join(' AND ');
        return JSON.parse(await pg.sql(`SELECT COALESCE(json_agg(t), '[]') FROM (SELECT * FROM usage_ops ${w ? 'WHERE ' + w : ''} LIMIT 50) t`)); } });
  }, 120_000);
  afterAll(async () => { await api?.close(); await pg?.stop(); await fs.rm(dir, { recursive: true, force: true }); });

  async function setup(attempts: number) {
    __resetLedgerProbe();
    const phone = `23480${Math.floor(10000000 + Math.random() * 89999999)}`;
    const biz = await pg.sql(`INSERT INTO businesses (name, owner_phone, subscription_tier) VALUES ('Ada Fabrics', '${phone}', 'starter_5k') RETURNING id`).then((o) => o.split('\n')[0]!);
    const vid = `vid-${Math.random().toString(36).slice(2, 10)}`; const scope = `video:${vid}`;
    await pg.sql(`SELECT consume_quota_op('${scope}:incl', '${scope}', ${q(biz)}, 'videos_used_this_month', 15, 1)`);
    const now = new Date().toISOString();
    (api.tables.businesses ??= []).push({ id: biz, name: 'Ada Fabrics', owner_phone: phone, subscription_tier: 'starter_5k', studio_theme: 'clean_minimalist', sales_phone: null, created_at: now, trial_ends_at: now, subscription_expires_at: now, logo_url: 'none', video_credits: 0, videos_used_this_month: 1 });
    (api.tables.products ??= []).push({ id: `prod-${vid}`, business_id: biz, name: 'Ankara gown', selling_price_ngn: 15000, sku_code: 'UNB-AAA' });
    (api.tables.video_jobs ??= []).push({ id: vid, business_id: biz, product_id: `prod-${vid}`, status: 'queued', credit_funded: false, include_watermark: true, is_clearance: false, voice_language: 'en-NG', delivery_info: 'Delivery within Lagos 2k',
      raw_image_urls: [`${biz}/a.png`, `${biz}/b.png`], cleaned_image_urls: null, created_at: now });
    const job = { data: { videoId: vid, businessId: biz, phone }, attemptsMade: attempts - 1, opts: { attempts } } as never;
    return { phone, biz, vid, scope, job };
  }
  const state = (op: string) => pg.sql(`SELECT COALESCE((SELECT state FROM usage_ops WHERE op_key = ${q(op)}), 'none')`);
  const counter = (b: string) => pg.sql(`SELECT videos_used_this_month FROM businesses WHERE id = ${q(b)}`).then(Number);

  it.skipIf(!realKey)('REAL Gemini photo clean-up + script + voice, REAL ffmpeg: the job completes, the video is a valid 1080x1920 MP4 under 3.5MB, the charge is settled, the owner is told once', async () => {
    const t = await setup(1); const t0 = Date.now();
    await processVideo(t.job);
    const secs = Math.round((Date.now() - t0) / 1000);
    const row = api.tables.video_jobs!.find((r) => r.id === t.vid)!;
    expect(row.status).toBe('completed');
    const up = Object.entries(api.uploads).find(([k]) => k.endsWith(`${t.vid}.mp4`));
    expect(up, 'the mp4 was uploaded').toBeTruthy();
    const f = path.join(dir, 'result.mp4'); await fs.writeFile(f, up![1]);
    const p = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', f]).toString());
    const v = p.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
    const hasAudio = p.streams.some((s: { codec_type: string }) => s.codec_type === 'audio');
    await fs.writeFile(path.join(dir, 'report.json'), JSON.stringify({ seconds: secs, bytes: up![1].length, width: v.width, height: v.height, codec: v.codec_name, duration: p.format.duration, audio: hasAudio, script: row.generated_script }));
    const summary = { seconds: secs, bytes: up![1].length, width: v.width, height: v.height, codec: v.codec_name, duration: Number(p.format.duration).toFixed(1), audio: hasAudio, voiceoverUploaded: Object.keys(api.uploads).some((k) => k.includes(t.vid) && !k.endsWith('.mp4')), cleanedPhotos: Object.keys(api.uploads).filter((k) => k.startsWith('cleaned-images/')).length, scriptWords: String(row.generated_script ?? '').split(/\s+/).length };
    if (process.env.E2E_REPORT_FILE) await fs.writeFile(process.env.E2E_REPORT_FILE, JSON.stringify(summary));
    expect([v.width, v.height]).toEqual([1080, 1920]); expect(v.codec_name).toBe('h264'); expect(up![1].length).toBeLessThanOrEqual(3.5 * 1024 * 1024);
    expect(await state(`${t.scope}:incl`)).toBe('settled'); expect(await counter(t.biz)).toBe(1);
    expect(api.sent.filter((m) => m.to === t.phone && m.body.type === 'video').length).toBe(1);
  }, 600_000);

  it('a REAL Google rejection (invalid API key) on the last attempt: the job fails, the charge is refunded exactly once, the owner gets one apology, and nothing is delivered', async () => {
    if (realKey) return;                                                  // with a valid key this path is not reachable; it is covered when run without GEMINI_E2E
    const t = await setup(1);
    await expect(processVideo(t.job)).rejects.toThrow();
    expect(api.tables.video_jobs!.find((r) => r.id === t.vid)!.status).toBe('failed');
    expect(await state(`${t.scope}:incl`)).toBe('refunded'); expect(await counter(t.biz)).toBe(0);
    expect(api.sent.filter((m) => m.to === t.phone && /failed to render/.test(JSON.stringify(m.body))).length).toBe(1);
    expect(api.sent.filter((m) => m.to === t.phone && m.body.type === 'video').length).toBe(0);
  }, 300_000);

  it('a REAL Google rejection on a NON-final attempt: the job goes back to the queue, nothing is refunded yet, nothing is said to the owner', async () => {
    if (realKey) return;
    const t = await setup(2); t.job.attemptsMade = 0;
    await expect(processVideo(t.job)).rejects.toThrow();
    expect(api.tables.video_jobs!.find((r) => r.id === t.vid)!.status).toBe('queued');
    expect(await state(`${t.scope}:incl`)).toBe('charged'); expect(await counter(t.biz)).toBe(1);
    expect(api.sent.filter((m) => m.to === t.phone).length).toBe(0);
  }, 300_000);

  it('a FREE REMAKE (owner fixed the name) that cannot be made on its last attempt: the first video stays valid, NOTHING is refunded, and the owner is told once', async () => {
    if (realKey) return;
    const t = await setup(1);
    const row = api.tables.video_jobs!.find((r) => r.id === t.vid)!;
    Object.assign(row, { status: 'queued', final_video_url: `${t.biz}/${t.vid}.mp4` });          // what fixLastVideo does: a delivered video put back in the queue
    await pg.sql(`SELECT settle_scope('${t.scope}')`).catch(() => undefined);
    const before = await state(`${t.scope}:incl`);
    (t.job as unknown as { data: Record<string, unknown> }).data.redo = true;
    await expect(processVideo(t.job)).rejects.toThrow();
    expect(row.status).toBe('completed');                                                        // not "failed": the first video is still the owner's
    expect(await state(`${t.scope}:incl`)).toBe(before); expect(await state(`${t.scope}:incl`)).not.toBe('refunded');
    expect(await counter(t.biz)).toBe(1);                                                        // the charge for the first video was not given back
    expect(api.sent.filter((m) => m.to === t.phone && /could not remake that video/.test(JSON.stringify(m.body))).length).toBe(1);
    expect(api.sent.filter((m) => m.to === t.phone && /failed to render/.test(JSON.stringify(m.body))).length).toBe(0);
  }, 300_000);

  it('the video arrives with ONLY the words to post as its caption; the fix buttons come in a second message; and the owner is remembered as having just received a video', async () => {
    const t = await setup(1);
    const row = api.tables.video_jobs!.find((r) => r.id === t.vid)!;
    await announceVideo({ videoId: t.vid, phone: t.phone, business: await getBusiness(t.biz), product: await getProduct(row.product_id as string), row, videoPath: `${t.biz}/${t.vid}.mp4`, bytes: 1_000_000 });
    const vid = api.sent.find((m) => m.to === t.phone && m.body.type === 'video');
    expect(vid, 'the first message is the plain video with its caption').toBeTruthy();
    expect(JSON.stringify(vid!.body)).not.toMatch(/Fix words|VFIX/);
    const msg = api.sent.find((m) => m.to === t.phone && m.body.type === 'interactive');
    expect(msg, 'the second message has the buttons').toBeTruthy();
    expect(JSON.stringify(msg!.body)).toContain(`VFIX:${t.vid}`);
    expect(JSON.stringify(msg!.body)).toContain(`VREAL:${t.vid}`);
    expect(await isRecentVideo(t.phone)).toBe(true);
  }, 120_000);
});
