import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ngn } from '../lib/money.js';

/**
 * Free marketing images, drawn with FFmpeg (already installed for videos) and the bundled DejaVu font: no AI, no cost per image.
 *  - renderFlyer: see flyerStudio.ts (3 agency-style poster templates, 1080×1350)
 *  - renderLogo: a clean initials logo for people who don't have one
 */
const run = promisify(execFile);
const FONT = path.resolve('assets/fonts/DejaVuSans-Bold.ttf');

export const PALETTES = [
  { name: 'Green', bg: '0x0B3D2E', accent: '0xFFD23F', ink: '0x0B1F17' },
  { name: 'Navy', bg: '0x14213D', accent: '0xFCA311', ink: '0x14213D' },
  { name: 'Wine', bg: '0x6D1A36', accent: '0xF4D35E', ink: '0x3B0A1C' },
] as const;

/** Break a name into at most `maxLines` lines of about `width` characters, never cutting inside a word unless one word is too long. */
export function wrapText(text: string, width: number, maxLines: number): string[] {
  const words = text.trim().replace(/\s+/g, ' ').split(' ').filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (let w of words) {
    if (w.length > width) w = w.slice(0, width - 1) + '…';
    if (!cur) cur = w;
    else if ((cur + ' ' + w).length <= width) cur += ' ' + w;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) { const kept = lines.slice(0, maxLines); kept[maxLines - 1] = kept[maxLines - 1]!.replace(/…?$/, '…'); return kept; }
  return lines;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

/** The poster itself lives in flyerStudio.ts (Satori). Kept under the old name for callers. */
export { renderPoster as renderFlyer, type PosterInput as FlyerInput } from './flyerStudio.js';

/** 512×512 initials logo. Works as a receipt/quote logo and as a WhatsApp profile picture. */
export async function renderLogo(initials: string, palette = 0): Promise<Buffer> {
  const pal = PALETTES[palette % PALETTES.length]!;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'logo-'));
  try {
    const tf = path.join(dir, 'i.txt');
    await fs.writeFile(tf, initials.slice(0, 3).toUpperCase());
    const out = path.join(dir, 'out.png');
    const vf = `drawbox=x=0:y=432:w=512:h=80:color=${pal.accent}:t=fill,drawtext=fontfile=${FONT}:textfile=${tf}:fontsize=${initials.length > 2 ? 190 : 230}:fontcolor=white:x=(w-text_w)/2:y=(432-text_h)/2`;
    await run('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${pal.bg}:s=512x512:d=1`, '-vf', vf, '-frames:v', '1', out], { timeout: 20_000 });
    return await fs.readFile(out);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}

