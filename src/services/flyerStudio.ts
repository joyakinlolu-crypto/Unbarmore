import { isUnnamed } from '../lib/businessName.js';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Resvg } from '@resvg/resvg-js';
import { limiter } from '../lib/limit.js';
import satori from 'satori';

/**
 * The free (no AI) poster: 1080×1350 PNG drawn with Satori (HTML/CSS-style layout) + resvg. Three templates:
 *   new   = NEW ARRIVAL  (blurred photo backdrop, rounded hero photo, tilted price badge)
 *   flash = FLASH PROMO  (bold colour, big headline, starburst price)
 *   price = PRICE TAG    (clean light poster with a hanging price tag)
 * Fonts are bundled in assets/fonts (Montserrat ExtraBold + Plus Jakarta Sans, both SIL OFL). Any phone photo works: it is normalised
 * (rotated upright, shrunk) with FFmpeg, and a blurred copy of it becomes the backdrop so even a messy background looks designed.
 * The ₦ sign is DRAWN, not typed: the bundled fonts do not draw it properly.
 */
const run = promisify(execFile);
export const POSTER_W = 1080, POSTER_H = 1350;

/** Heavy work (4 FFmpeg runs + layout + PNG): at most 2 at a time, so a burst of flyers cannot starve videos and chat on the same server. */
const renderGate = limiter(2);

export type Template = 'new' | 'flash' | 'price';
export const TEMPLATES: Template[] = ['new', 'flash', 'price'];

/** A flyer colour theme (the three built-in ones, or an owner's brand colour). */
export interface Theme { name: string; bg: string; mid: string; accent: string; ink: string }
/** Colour themes. `bg` is the deep colour, `accent` the bright one, `ink` text on the accent. */
export const THEMES = [
  { name: 'Green', bg: '#0B3D2E', mid: '#116149', accent: '#FFD23F', ink: '#0B1F17' },
  { name: 'Navy', bg: '#14213D', mid: '#25407A', accent: '#FCA311', ink: '#14213D' },
  { name: 'Wine', bg: '#5B1530', mid: '#8F2349', accent: '#F4D35E', ink: '#3B0A1C' },
] as const;

const font = async (n: string) => fs.readFile(path.resolve('assets/fonts', n));
let fontsCache: Promise<{ name: string; data: Buffer; weight: 500 | 700 | 800; style: 'normal' }[]> | null = null;
function loadFonts() {
  fontsCache ??= Promise.all([
    font('montserrat-latin-800-normal.woff').then((data) => ({ name: 'Montserrat', data, weight: 800 as const, style: 'normal' as const })),
    font('plus-jakarta-sans-latin-500-normal.woff').then((data) => ({ name: 'Jakarta', data, weight: 500 as const, style: 'normal' as const })),
    font('plus-jakarta-sans-latin-700-normal.woff').then((data) => ({ name: 'Jakarta', data, weight: 700 as const, style: 'normal' as const })),
    font('plus-jakarta-sans-latin-800-normal.woff').then((data) => ({ name: 'Jakarta', data, weight: 800 as const, style: 'normal' as const })),
    // Same families, extra glyphs: Yoruba tone marks and dotted letters (ẹ ọ ṣ). Listed last so the main fonts win for plain letters.
    font('montserrat-latin-ext-800-normal.woff').then((data) => ({ name: 'Montserrat', data, weight: 800 as const, style: 'normal' as const })),
    font('plus-jakarta-sans-latin-ext-700-normal.woff').then((data) => ({ name: 'Jakarta', data, weight: 700 as const, style: 'normal' as const })),
  ]);
  return fontsCache;
}

// ───────────── tiny element helper (Satori takes plain objects, so no JSX build step) ─────────────
type Style = Record<string, string | number>;
type El = { type: string; props: Record<string, unknown> };
const h = (type: string, style: Style, ...children: unknown[]): El => ({ type, props: { style: { display: 'flex', position: 'relative', ...style }, children: children.length === 1 ? children[0] : children } });
const t = (style: Style, text: string): El => h('div', style, text);
const uri = (buf: Buffer, mime: string) => `data:${mime};base64,${buf.toString('base64')}`;

/** The Naira sign, drawn as strokes so it matches any weight. `size` is the cap height in px. */
function naira(size: number, color: string): El {
  const w = Math.round(size * 0.86);
  const sw = Math.max(5, Math.round(size * 0.15));
  return {
    type: 'svg',
    props: {
      width: w, height: size, viewBox: '0 0 100 100', style: { display: 'flex' },
      children: [
        { type: 'path', props: { d: 'M22 90 V10 L78 90 V10', fill: 'none', stroke: color, 'stroke-width': sw * 100 / w * 1.0, 'stroke-linejoin': 'miter' } },
        { type: 'path', props: { d: 'M4 38 H96 M4 62 H96', fill: 'none', stroke: color, 'stroke-width': sw * 100 / w * 0.78 } },
      ],
    },
  };
}

const money = (n: number) => n.toLocaleString('en-NG');

/** Price as a row: drawn ₦ then the digits. */
function priceRow(amount: number, digitSize: number, color: string): El {
  return h('div', { alignItems: 'center', gap: Math.round(digitSize * 0.12) }, naira(Math.round(digitSize * 0.72), color), t({ fontFamily: 'Montserrat', fontWeight: 800, fontSize: digitSize, color, lineHeight: 1 }, money(amount)));
}

/** Break a product name into at most `maxLines` lines of about `width` characters. */
export function nameLines(text: string, width: number, maxLines: number): string[] {
  const words = text.trim().replace(/\s+/g, ' ').split(' ').filter(Boolean);
  const lines: string[] = []; let cur = '';
  for (let w of words) {
    if (w.length > width) w = w.slice(0, width - 1) + '…';
    if (!cur) cur = w; else if ((cur + ' ' + w).length <= width) cur += ' ' + w; else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) { const kept = lines.slice(0, maxLines); kept[maxLines - 1] = kept[maxLines - 1]!.replace(/…?$/, '…'); return kept; }
  return lines;
}

/** Shop name as shown on a poster: never a greeting or blank-ish junk ("Hi"). '' means "show nothing". */
const GREETING_NAME = /^(?:hi+|hey+|hello+|hola|howdy|yo|sup|test|testing|null|undefined|good (?:morning|afternoon|evening))[\s.!?,]*$/i;
export function posterShopName(name: string | null | undefined): string {
  const n = (name ?? '').replace(/\s+/g, ' ').trim();
  return !n || GREETING_NAME.test(n) || isUnnamed(n) ? '' : n.length > 30 ? n.slice(0, 29).trimEnd() + '…' : n;
}

export interface PosterInput {
  photo: Buffer; businessName: string | null; product: string; priceNgn: number | null;
  contact: string | null; logo?: Buffer | null; footer: boolean; palette?: number;
  /** AVAILABLE NOW (default), SALE, NEW ARRIVAL, BACK IN STOCK. Picks the template unless `template` is given. */
  tag?: string; template?: Template;
  /** Pick the colour theme from the photo (the owner did not name a colour). */
  autoTheme?: boolean;
  /** The owner's brand colour theme (Starter and Growth). Used instead of the photo-picked theme; a colour NAMED in the caption still wins (palette). */
  brand?: { bg: string; mid: string; accent: string; ink: string } | null;
}

/** SALE → flash; NEW ARRIVAL → new; everything else → price tag. */
export function pickTemplate(tag: string | undefined): Template {
  const t = (tag ?? '').toUpperCase();
  return t === 'SALE' ? 'flash' : t === 'NEW ARRIVAL' ? 'new' : 'price';
}

async function ffmpeg(args: string[]) { await run('ffmpeg', ['-y', '-loglevel', 'error', ...args], { timeout: 30_000 }); }

// ───────────── photo safeguards (all FFmpeg, ₦0) ─────────────

export interface LumaStats { yavg: number; ylow: number; yhigh: number }
export interface Correction { gamma: number; contrast: number; saturation: number }

/** How much to lift a dim or flat photo. A well-exposed photo is left alone (gamma 1). Pure. */
export function lumaCorrection(s: LumaStats): Correction {
  const target = 125;
  const y = Math.min(250, Math.max(8, s.yavg));
  const wellLit = y >= 105 && y <= 150;
  const gamma = wellLit ? 1 : Math.min(1.8, Math.max(0.85, Math.log(y / 255) / Math.log(target / 255)));
  const range = s.yhigh - s.ylow;
  const contrast = range < 120 ? 1.14 : range < 160 ? 1.07 : 1;
  const saturation = y < 100 ? 1.12 : 1.05;
  return { gamma: Math.round(gamma * 100) / 100, contrast, saturation };
}
const eqFilter = (c: Correction) => `eq=gamma=${c.gamma}:contrast=${c.contrast}:saturation=${c.saturation}`;

/** RGB (0-255) → hue 0-360 and saturation 0-1. Pure. */
export function hueSat(r: number, g: number, b: number): { hue: number; sat: number } {
  const mx = Math.max(r, g, b) / 255, mn = Math.min(r, g, b) / 255, d = mx - mn;
  if (d === 0) return { hue: 0, sat: 0 };
  const rr = r / 255, gg = g / 255, bb = b / 255;
  let h = mx === rr ? ((gg - bb) / d) % 6 : mx === gg ? (bb - rr) / d + 2 : (rr - gg) / d + 4;
  h = (h * 60 + 360) % 360;
  return { hue: h, sat: mx === 0 ? 0 : d / mx };
}
const THEME_HUES = [155, 220, 335];   // Green, Navy, Wine

/**
 * Which colour theme suits this photo: the one whose hue is FURTHEST from the photo's main colour, so a green product is not drawn on a green poster
 * and a yellow one is not on a yellow one. Greys, whites and blacks suit any theme, so they keep the default green. Pure.
 */
export function themeForColour(r: number, g: number, b: number): number {
  const { hue, sat } = hueSat(r, g, b);
  if (sat < 0.2) return 0;
  let best = 0, bestD = -1;
  THEME_HUES.forEach((th, i) => { const d = Math.min(Math.abs(hue - th), 360 - Math.abs(hue - th)); if (d > bestD) { bestD = d; best = i; } });
  return best;
}

async function averageColour(file: string): Promise<[number, number, number]> {
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-i', file, '-vf', 'scale=1:1:flags=area', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { timeout: 15_000, encoding: 'buffer', maxBuffer: 1024 });
  const buf = stdout as unknown as Buffer;
  return buf.length >= 3 ? [buf[0]!, buf[1]!, buf[2]!] : [128, 128, 128];
}

/** Tall photos are shown whole on a blurred copy of themselves (nothing is cut off); square and wide photos are cropped to fill, biased towards the top. Pure. */
export type Fit = 'cover' | 'blurfill';
export const chooseFit = (w: number, h: number): Fit => (w / h < 0.85 ? 'blurfill' : 'cover');

async function probe(file: string): Promise<{ w: number; h: number }> {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', file], { timeout: 15_000 });
  const [w, h] = stdout.trim().split('x').map(Number);
  if (!w || !h) throw new Error('could not read the photo size');
  return { w, h };
}

async function lumaOf(file: string): Promise<LumaStats> {
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-i', file, '-vf', 'signalstats,metadata=print:file=-', '-frames:v', '1', '-f', 'null', '-'], { timeout: 20_000 });
  const num = (k: string) => Number(new RegExp(`lavfi\\.signalstats\\.${k}=([0-9.]+)`).exec(stdout)?.[1] ?? NaN);
  const yavg = num('YAVG'), ylow = num('YLOW'), yhigh = num('YHIGH');
  return Number.isFinite(yavg) ? { yavg, ylow: Number.isFinite(ylow) ? ylow : 16, yhigh: Number.isFinite(yhigh) ? yhigh : 235 } : { yavg: 125, ylow: 16, yhigh: 235 };
}

/** Width and height of the photo as it will look once rotated upright. */
export async function photoSize(photo: Buffer): Promise<{ w: number; h: number }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'psize-'));
  try {
    const src = path.join(dir, 'in'), up = path.join(dir, 'up.jpg');
    await fs.writeFile(src, photo);
    await ffmpeg(['-i', src, '-vf', "scale='min(800,iw)':'min(800,ih)':force_original_aspect_ratio=decrease", '-frames:v', '1', '-q:v', '5', up]);
    return await probe(up);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}

/**
 * The owner's photo made ready: rotated upright, brightness and contrast lifted when it is dim or flat, then fitted to the frame
 * (tall photos blur-filled so nothing is cut off, others cropped with a slight top bias), plus a dark blurred copy for the backdrop. Never stretched.
 */
export async function preparePhoto(photo: Buffer, fw: number, fh: number, force?: Fit): Promise<{ hero: Buffer; blur: Buffer; fit: Fit; correction: Correction; rgb: [number, number, number] }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'poster-'));
  try {
    const src = path.join(dir, 'in'), up = path.join(dir, 'up.jpg'), hero = path.join(dir, 'hero.jpg'), blur = path.join(dir, 'blur.jpg');
    await fs.writeFile(src, photo);
    await ffmpeg(['-i', src, '-vf', "scale='min(1600,iw)':'min(1600,ih)':force_original_aspect_ratio=decrease", '-frames:v', '1', '-q:v', '2', up]);   // FFmpeg applies the phone's rotation here
    const { w, h } = await probe(up);
    const correction = lumaCorrection(await lumaOf(up));
    const rgb = await averageColour(up).catch((): [number, number, number] => [128, 128, 128]);
    const fit = force ?? chooseFit(w, h);
    const eq = eqFilter(correction);
    if (fit === 'cover') {
      await ffmpeg(['-i', up, '-vf', `scale=${fw}:${fh}:force_original_aspect_ratio=increase,crop=${fw}:${fh}:(iw-${fw})/2:(ih-${fh})*0.35,${eq}`, '-frames:v', '1', '-q:v', '3', hero]);
    } else {
      await ffmpeg(['-i', up, '-filter_complex',
        `[0:v]split[a][b];[a]scale=${fw}:${fh}:force_original_aspect_ratio=increase,crop=${fw}:${fh},boxblur=28:5,${eq},eq=brightness=-0.04[bg];[b]scale=${fw}:${fh}:force_original_aspect_ratio=decrease,${eq}[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2[out]`,
        '-map', '[out]', '-frames:v', '1', '-q:v', '3', hero]);
    }
    await ffmpeg(['-i', up, '-vf', `${eq},scale=${POSTER_W}:${POSTER_H}:force_original_aspect_ratio=increase,crop=${POSTER_W}:${POSTER_H},boxblur=40:6,eq=brightness=-0.18:saturation=1.1`, '-frames:v', '1', '-q:v', '5', blur]);
    return { hero: await fs.readFile(hero), blur: await fs.readFile(blur), fit, correction, rgb };
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}

// ───────────── shared pieces ─────────────
const logoOrBadge = (shop: string, logo: string | null, th: Theme, dark: boolean): El | null => {
  if (logo) return h('div', { background: '#fff', borderRadius: 30, padding: 14, boxShadow: '0 10px 30px rgba(0,0,0,0.25)' }, { type: 'img', props: { src: logo, width: 110, height: 110, style: { width: 110, height: 110, objectFit: 'contain' } } } as El);
  if (!shop) return null;
  const initial = shop.charAt(0).toUpperCase();
  return h('div', { alignItems: 'center', gap: 16, background: dark ? 'rgba(255,255,255,0.14)' : th.bg, borderRadius: 60, padding: '12px 30px 12px 14px' },
    h('div', { width: 64, height: 64, borderRadius: 32, background: th.accent, alignItems: 'center', justifyContent: 'center' }, t({ fontFamily: 'Montserrat', fontWeight: 800, fontSize: 36, color: th.ink }, initial)),
    t({ fontFamily: 'Jakarta', fontWeight: 800, fontSize: 32, color: '#fff', letterSpacing: 1 }, shop.toUpperCase()));
};

const orderBar = (contact: string | null, footer: boolean, dark: boolean): El =>
  h('div', { flexDirection: 'column', alignItems: 'center', gap: 14 },
    h('div', { alignItems: 'center', gap: 18, background: '#25D366', borderRadius: 60, padding: '20px 48px', boxShadow: '0 12px 28px rgba(0,0,0,0.28)' },
      h('div', { width: 44, height: 44, borderRadius: 22, background: '#fff', alignItems: 'center', justifyContent: 'center' }, t({ fontFamily: 'Montserrat', fontWeight: 800, fontSize: 26, color: '#25D366' }, 'W')),
      t({ fontFamily: 'Jakarta', fontWeight: 800, fontSize: 38, color: '#fff' }, contact ? `Order on WhatsApp  ${contact}` : 'Message me on WhatsApp to order')),
    footer ? t({ fontFamily: 'Jakarta', fontWeight: 500, fontSize: 24, color: dark ? 'rgba(255,255,255,0.6)' : 'rgba(0,0,0,0.45)' }, 'Made with Unbarmore') : t({ fontSize: 4 }, ' '));

const heroFrame = (src: string, w: number, h2: number, radius = 44): El =>
  h('div', { width: w, height: h2, borderRadius: radius, border: '10px solid #fff', boxShadow: '0 30px 60px rgba(0,0,0,0.45)', overflow: 'hidden', backgroundImage: `url(${src})`, backgroundSize: '100% 100%', backgroundPosition: 'center' });

const tagPill = (label: string, th: Theme): El =>
  h('div', { background: th.accent, borderRadius: 14, padding: '10px 30px' }, t({ fontFamily: 'Montserrat', fontWeight: 800, fontSize: 38, color: th.ink, letterSpacing: 3 }, label));

// ───────────── templates ─────────────
function tplNew(p: Ctx): El {
  const th = p.th;
  return h('div', { width: POSTER_W, height: POSTER_H, flexDirection: 'column', alignItems: 'center', position: 'relative', backgroundImage: `url(${p.blur})`, backgroundSize: '100% 100%' },
    h('div', { position: 'absolute', top: 0, left: 0, width: POSTER_W, height: POSTER_H, backgroundImage: `linear-gradient(180deg, ${th.bg}EE 0%, ${th.bg}99 38%, ${th.bg}F2 100%)` }),
    h('div', { width: POSTER_W, flexDirection: 'column', alignItems: 'center', paddingTop: 54, gap: 26 },
      p.top ?? h('div', { height: 10 }),
      tagPill(p.tag, th)),
    h('div', { marginTop: 22, position: 'relative', width: 880, justifyContent: 'center' },
      heroFrame(p.hero, p.fw, p.fh, 54),
      p.price !== null ? h('div', { position: 'absolute', right: 0, bottom: -52, transform: 'rotate(-7deg)', background: th.accent, borderRadius: 26, padding: '16px 34px', boxShadow: '0 16px 34px rgba(0,0,0,0.4)', border: `6px solid ${th.ink}` }, priceRow(p.price, 78, th.ink)) : h('div', {})),
    h('div', { width: 940, marginTop: 92, flexDirection: 'column', alignItems: 'center' },
      ...p.lines.map((l) => t({ fontFamily: 'Montserrat', fontWeight: 800, fontSize: p.nameSize, color: '#fff', textAlign: 'center', lineHeight: 1.08, textShadow: '0 4px 18px rgba(0,0,0,0.5)' }, l))),
    h('div', { position: 'absolute', bottom: 44, left: 0, width: POSTER_W, justifyContent: 'center' }, orderBar(p.contact, p.footer, true)));
}

function tplFlash(p: Ctx): El {
  const th = p.th;
  return h('div', { width: POSTER_W, height: POSTER_H, flexDirection: 'column', alignItems: 'center', position: 'relative', backgroundImage: `linear-gradient(160deg, ${th.mid} 0%, ${th.bg} 70%)` },
    h('div', { position: 'absolute', top: -120, right: -160, width: 560, height: 560, borderRadius: 280, background: th.accent, opacity: 0.16 }),
    h('div', { position: 'absolute', bottom: 160, left: -200, width: 520, height: 520, borderRadius: 260, background: '#fff', opacity: 0.07 }),
    h('div', { width: POSTER_W, flexDirection: 'column', alignItems: 'center', paddingTop: 48, gap: 6 },
      p.top ?? h('div', { height: 10 }),
      t({ fontFamily: 'Montserrat', fontWeight: 800, fontSize: 150, color: '#fff', letterSpacing: -3, lineHeight: 1, marginTop: 14 }, p.tag === 'SALE' ? 'FLASH SALE' : p.tag),
      h('div', { width: 360, height: 12, background: th.accent, borderRadius: 6, marginTop: 4 })),
    h('div', { marginTop: 40, position: 'relative', width: 880, justifyContent: 'center' },
      heroFrame(p.hero, p.fw, p.fh, 40),
      p.price !== null ? h('div', { position: 'absolute', right: -6, top: -46, width: 270, height: 270, borderRadius: 135, background: th.accent, transform: 'rotate(10deg)', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', boxShadow: '0 16px 34px rgba(0,0,0,0.4)', border: `8px solid #fff` },
        t({ fontFamily: 'Jakarta', fontWeight: 800, fontSize: 30, color: th.ink, letterSpacing: 2 }, 'ONLY'), priceRow(p.price, 64, th.ink)) : h('div', {})),
    h('div', { width: 940, marginTop: 36, flexDirection: 'column', alignItems: 'center' },
      ...p.lines.map((l) => t({ fontFamily: 'Montserrat', fontWeight: 800, fontSize: p.nameSize, color: '#fff', textAlign: 'center', lineHeight: 1.08 }, l))),
    h('div', { position: 'absolute', bottom: 44, left: 0, width: POSTER_W, justifyContent: 'center' }, orderBar(p.contact, p.footer, true)));
}

function tplPrice(p: Ctx): El {
  const th = p.th;
  return h('div', { width: POSTER_W, height: POSTER_H, flexDirection: 'column', alignItems: 'center', position: 'relative', backgroundImage: 'linear-gradient(180deg, #FFF8EC 0%, #F3E7D3 100%)' },
    h('div', { position: 'absolute', top: 0, left: 0, width: POSTER_W, height: 430, backgroundImage: `linear-gradient(160deg, ${th.mid} 0%, ${th.bg} 100%)`, borderBottomLeftRadius: 140, borderBottomRightRadius: 140 }),
    h('div', { width: POSTER_W, flexDirection: 'column', alignItems: 'center', paddingTop: 54, gap: 22 }, p.top ?? h('div', { height: 10 }), tagPill(p.tag, th)),
    h('div', { marginTop: 30, position: 'relative', width: 880, justifyContent: 'center' },
      heroFrame(p.hero, p.fw, p.fh, 50),
      p.price !== null ? h('div', { position: 'absolute', left: 6, bottom: -58, transform: 'rotate(-8deg)', alignItems: 'center' },
        h('div', { width: 34, height: 34, borderRadius: 17, background: '#fff', border: `6px solid ${th.ink}`, marginRight: -18, zIndex: 2 }),
        h('div', { background: th.bg, borderRadius: 24, padding: '16px 40px 16px 44px', boxShadow: '0 16px 34px rgba(0,0,0,0.35)', border: `6px solid ${th.accent}` }, priceRow(p.price, 80, '#fff'))) : h('div', {})),
    h('div', { width: 940, marginTop: 96, flexDirection: 'column', alignItems: 'center' },
      ...p.lines.map((l) => t({ fontFamily: 'Montserrat', fontWeight: 800, fontSize: p.nameSize, color: th.bg, textAlign: 'center', lineHeight: 1.08 }, l))),
    h('div', { position: 'absolute', bottom: 44, left: 0, width: POSTER_W, justifyContent: 'center' }, orderBar(p.contact, p.footer, false)));
}

/** Hero photo frame size per template. */
const FRAME: Record<Template, [number, number]> = { new: [800, 640], flash: [760, 560], price: [780, 620] };

/** Tall photos (phone portrait): a tall photo frame on the left, the name and price beside it, so the bottle or bag fills the picture instead of sitting in a thin strip. */
const TALL_FRAME: [number, number] = [520, 840];
function tplTall(p: Ctx, template: Template): El {
  const th = p.th;
  const light = template === 'price';
  const ink = light ? th.bg : '#fff';
  const longest = Math.max(...p.tallLines.map((l) => l.length), 1);
  const nameSize = longest <= 7 ? 82 : longest <= 10 ? 62 : 52;
  const priceDigits = p.price !== null ? money(p.price).length : 0;
  const priceSize = priceDigits <= 5 ? 74 : priceDigits <= 7 ? 62 : 52;
  const root: Style = { width: POSTER_W, height: POSTER_H, flexDirection: 'column', alignItems: 'center' };
  const layers: El[] = [];
  if (template === 'new') {
    Object.assign(root, { backgroundImage: `url(${p.blur})`, backgroundSize: '100% 100%' });
    layers.push(h('div', { position: 'absolute', top: 0, left: 0, width: POSTER_W, height: POSTER_H, backgroundImage: `linear-gradient(180deg, ${th.bg}EE 0%, ${th.bg}99 38%, ${th.bg}F2 100%)` }));
  } else if (template === 'flash') {
    Object.assign(root, { backgroundImage: `linear-gradient(160deg, ${th.mid} 0%, ${th.bg} 70%)` });
    layers.push(h('div', { position: 'absolute', top: -120, right: -160, width: 560, height: 560, borderRadius: 280, background: th.accent, opacity: 0.16 }),
      h('div', { position: 'absolute', bottom: 160, left: -200, width: 520, height: 520, borderRadius: 260, background: '#fff', opacity: 0.07 }));
  } else {
    Object.assign(root, { backgroundImage: 'linear-gradient(180deg, #FFF8EC 0%, #F3E7D3 100%)' });
    layers.push(h('div', { position: 'absolute', top: 0, left: 0, width: POSTER_W, height: 330, backgroundImage: `linear-gradient(160deg, ${th.mid} 0%, ${th.bg} 100%)`, borderBottomLeftRadius: 120, borderBottomRightRadius: 120 }));
  }
  const header = h('div', { width: POSTER_W, flexDirection: 'column', alignItems: 'center', paddingTop: 44, gap: 18 },
    p.top ?? h('div', { height: 8 }),
    template === 'flash' ? t({ fontFamily: 'Montserrat', fontWeight: 800, fontSize: 104, color: '#fff', letterSpacing: -2, lineHeight: 1 }, p.tag === 'SALE' ? 'FLASH SALE' : p.tag) : tagPill(p.tag, th));
  const badge = p.price !== null
    ? h('div', { transform: 'rotate(-6deg)', background: template === 'price' ? th.bg : th.accent, borderRadius: 26, padding: '14px 30px', boxShadow: '0 16px 34px rgba(0,0,0,0.35)', border: `6px solid ${template === 'price' ? th.accent : th.ink}`, marginTop: 10 },
        priceRow(p.price, priceSize, template === 'price' ? '#fff' : th.ink))
    : h('div', {});
  const side = h('div', { width: 400, flexDirection: 'column', alignItems: 'flex-start', gap: 26, justifyContent: 'center' },
    h('div', { flexDirection: 'column' }, ...p.tallLines.map((l) => t({ fontFamily: 'Montserrat', fontWeight: 800, fontSize: nameSize, color: ink, lineHeight: 1.08, textShadow: light ? 'none' : '0 4px 18px rgba(0,0,0,0.5)' }, l))),
    badge);
  return h('div', root, ...layers, header,
    h('div', { width: 960, marginTop: 30, alignItems: 'center', justifyContent: 'space-between' }, heroFrame(p.hero, p.fw, p.fh, 48), side),
    h('div', { position: 'absolute', bottom: 44, left: 0, width: POSTER_W, justifyContent: 'center' }, orderBar(p.contact, p.footer, !light)));
}

interface Ctx { tallLines: string[]; tall: boolean;  fw: number; fh: number; th: Theme; hero: string; blur: string; top: El | null; tag: string; price: number | null; lines: string[]; nameSize: number; contact: string | null; footer: boolean }

/** Render one poster. Throws if the photo is not an image (the caller tells the owner). */
export function renderPoster(i: PosterInput): Promise<Buffer> { return renderGate(() => drawPoster(i)); }

async function drawPoster(i: PosterInput): Promise<Buffer> {
  const template = i.template ?? pickTemplate(i.tag);
  const { w: pw, h: ph } = await photoSize(i.photo);
  const tall = chooseFit(pw, ph) === 'blurfill';                 // phone-portrait photos get the side-by-side layout
  const [fw, fh] = tall ? TALL_FRAME : FRAME[template];
  const { hero, blur, rgb } = await preparePhoto(i.photo, fw, fh, 'cover');
  const th: Theme = i.brand ? { name: 'Brand', ...i.brand } : THEMES[(i.autoTheme ? themeForColour(...rgb) : (i.palette ?? 0)) % THEMES.length]!;
  const shop = posterShopName(i.businessName);
  const tag = (i.tag ?? (template === 'new' ? 'NEW ARRIVAL' : template === 'flash' ? 'SALE' : 'AVAILABLE NOW')).toUpperCase();
  const lines = nameLines(i.product, template === 'flash' ? 18 : 17, 2);
  const longest = Math.max(...lines.map((l) => l.length), 1);
  const nameSize = lines.length === 1 ? (longest <= 11 ? 104 : longest <= 15 ? 88 : 76) : 70;
  const logo = i.logo ? uri(i.logo, 'image/png') : null;
  const ctx: Ctx = {
    fw, fh, th, hero: uri(hero, 'image/jpeg'), blur: uri(blur, 'image/jpeg'),
    top: logoOrBadge(shop, logo, th, template !== 'price'), tag, price: i.priceNgn && i.priceNgn > 0 ? Math.round(i.priceNgn) : null,
    lines, nameSize, contact: i.contact, footer: i.footer, tall, tallLines: nameLines(i.product, 10, 4),
  };
  const tree = tall ? tplTall(ctx, template) : template === 'new' ? tplNew(ctx) : template === 'flash' ? tplFlash(ctx) : tplPrice(ctx);
  const svg = await satori(tree as never, { width: POSTER_W, height: POSTER_H, fonts: await loadFonts() });
  const png = new Resvg(svg, { fitTo: { mode: 'width', value: POSTER_W } }).render().asPng();
  if (png.length < 5000) throw new Error('poster render produced an empty image');
  return Buffer.from(png);
}

/** Any picture to exactly 1080×1350: scaled to cover and centre-cropped, never stretched. Used for AI posters, which are delivered as drawn. */
export async function fitPoster(img: Buffer): Promise<Buffer> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fit-'));
  try {
    const src = path.join(dir, 'in'), out = path.join(dir, 'out.png');
    await fs.writeFile(src, img);
    await ffmpeg(['-i', src, '-vf', `scale=${POSTER_W}:${POSTER_H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${POSTER_W}:${POSTER_H}`, '-frames:v', '1', out]);
    return await fs.readFile(out);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
