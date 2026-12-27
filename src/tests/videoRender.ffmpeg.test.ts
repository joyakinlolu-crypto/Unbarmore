/**
 * THE REAL RENDERER: actual ffmpeg, actual files, no mocks. Builds product photos and a voice track with ffmpeg itself, runs the production `renderVideo`, and
 * inspects the result with ffprobe. Establishes that the render step produces a playable 1080x1920 H.264/AAC video under the data budget for every plan shape
 * (full HD ad, ~10-second preview, one photo, five photos, clearance, no voice, every watermark, low-memory retry mode). Skips only if ffmpeg is not installed.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x', REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
  });
});
import { renderVideo, type RenderInput } from '../workers/videoWorker.js';

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const MAX = 3.5 * 1024 * 1024;
const probe = (f: string) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', f]).toString()) as { streams: { codec_type: string; codec_name: string; width?: number; height?: number }[]; format: { duration: string; size: string } };

describe.skipIf(!hasFfmpeg)('real ffmpeg rendering', () => {
  let dir = ''; let photos: string[] = []; let voice = '';
  const font = path.resolve('assets/fonts/DejaVuSans-Bold.ttf');
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'unb-render-'));
    for (let i = 0; i < 5; i++) {                                           // five different "product photos": a coloured test card each
      const f = path.join(dir, `p${i}.jpg`); photos.push(f);
      execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=900x1200:rate=1:duration=1,hue=h=${i * 60}`, '-frames:v', '1', f]);
    }
    voice = path.join(dir, 'vo.mp3');
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=16', '-c:a', 'libmp3lame', '-b:a', '64k', voice]);
  }, 60_000);
  afterAll(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  const base = (over: Partial<RenderInput> = {}, name = 'out'): RenderInput => ({
    images: photos.slice(0, 3), voiceover: voice, bgm: null, captions: ['Fresh Ankara gown', 'Ready this week', 'Order on WhatsApp'], priceText: '₦15,000', contactPhone: '0803 123 4567',
    watermark: 'subtle', clearance: false, fontPath: font, outPath: path.join(dir, `${name}.mp4`), workDir: dir, ...over,
  });
  const check = async (input: RenderInput, secs: [number, number]) => {
    const r = await renderVideo(input);
    const p = probe(input.outPath);
    const v = p.streams.find((s) => s.codec_type === 'video')!; const a = p.streams.find((s) => s.codec_type === 'audio');
    expect(v.codec_name).toBe('h264'); expect([v.width, v.height]).toEqual([1080, 1920]);
    expect(Number(p.format.size)).toBeLessThanOrEqual(MAX); expect(r.bytes).toBe(Number(p.format.size));
    expect(Number(p.format.duration)).toBeGreaterThanOrEqual(secs[0]); expect(Number(p.format.duration)).toBeLessThanOrEqual(secs[1]);
    return { v, a, p };
  };

  it('a full ad: 3 photos + voiceover + captions + price + number + watermark', async () => { const { a } = await check(base({}, 'full'), [10, 20]); expect(a?.codec_name).toBe('aac'); }, 120_000);
  it('the ~10 second preview (trial / free plan)', async () => { await check(base({ mini: true, images: photos.slice(0, 2) }, 'mini'), [6, 14]); }, 120_000);
  it('one photo only', async () => { await check(base({ images: photos.slice(0, 1) }, 'one'), [6, 20]); }, 120_000);
  it('five photos', async () => { await check(base({ images: photos }, 'five'), [10, 25]); }, 180_000);
  it('a product in sizes: a 3-line price badge renders (and on a flash sale too)', async () => { await check(base({ priceText: '1L  ₦2,500\n2L  ₦4,800\n3L  ₦7,000' }, 'sizes'), [10, 20]); await check(base({ clearance: true, priceText: '1L  ₦2,500\n2L  ₦4,800' }, 'sizesclear'), [10, 20]); }, 240_000);
  it('flash-sale clearance styling', async () => { await check(base({ clearance: true }, 'clear'), [10, 20]); }, 120_000);
  it('no voiceover (music-only fallback when the voice could not be made): still a valid video, silent or with audio', async () => { await check(base({ voiceover: null }, 'novo'), [8, 20]); }, 120_000);
  it('every watermark style, and no price / no number', async () => { for (const w of ['full', 'subtle', 'none'] as const) await check(base({ watermark: w, priceText: w === 'none' ? null : '₦15,000', contactPhone: w === 'none' ? null : '0803 123 4567' }, `wm-${w}`), [10, 20]); }, 240_000);
  it('the low-memory retry mode used when a small container kills ffmpeg', async () => { await check(base({ lowMem: true }, 'lowmem'), [10, 20]); }, 240_000);
  it('Naira signs, apostrophes and quotes in captions do not break the render', async () => { await check(base({ captions: ["Mama's \"best\" lace: ₦7,500 only", 'Pay: 50% now', '100% cotton, 5 yards'] }, 'text'), [10, 20]); }, 120_000);
  it('a corrupt photo fails loudly (the job then retries) instead of producing a broken video', async () => {
    const bad = path.join(dir, 'bad.jpg'); await fs.writeFile(bad, 'not an image');
    await expect(renderVideo(base({ images: [photos[0]!, bad] }, 'bad'))).rejects.toThrow();
  }, 120_000);
});
