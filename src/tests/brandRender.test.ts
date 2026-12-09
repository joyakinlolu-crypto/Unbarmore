/** The colour really reaches the documents: render a receipt, an invoice and a template flyer, and count the pixels of the colour. */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Resvg } from '@resvg/resvg-js';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});
import { quotePdf, receiptPdf } from '../services/pdfGenerator.js';
import { renderFlyer } from '../services/flyer.js';
import { BRAND_COLOURS, colourByKey, tint } from '../lib/brandColour.js';

const has = (cmd: string) => spawnSync(cmd, ['-version'], { stdio: 'ignore' }).status === 0 || spawnSync(cmd, ['-v'], { stdio: 'ignore' }).status === 0;
const haveTools = has('pdftoppm') && has('ffmpeg');
const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
const near = (px: [number, number, number], t: [number, number, number], tol = 10) => Math.abs(px[0] - t[0]) <= tol && Math.abs(px[1] - t[1]) <= tol && Math.abs(px[2] - t[2]) <= tol;

/** Count the pixels of an RGB buffer within `tol` of a colour. */
function countNear(buf: Buffer, hex: string, tol = 10): number {
  const t = rgb(hex); let n = 0;
  for (let i = 0; i + 2 < buf.length; i += 3) if (near([buf[i]!, buf[i + 1]!, buf[i + 2]!], t, tol)) n++;
  return n;
}
/** PDF page 1 → raw RGB at 72 dpi (PPM, header stripped). */
function pdfPixels(pdf: Buffer): Buffer {
  const dir = mkdtempSync(path.join(tmpdir(), 'brand-')); const f = path.join(dir, 'd.pdf'); writeFileSync(f, pdf);
  execFileSync('pdftoppm', ['-r', '72', '-singlefile', f, path.join(dir, 'out')]);   // PPM is the default format
  const ppm = readFileSync(path.join(dir, 'out.ppm'));
  let off = 0, fields = 0; while (fields < 4) { while (ppm[off] !== 0x0a && ppm[off] !== 0x20) off++; fields++; off++; }   // "P6 width height 255"
  return ppm.subarray(off);
}
function pngPixels(png: Buffer): Buffer {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { input: png, maxBuffer: 80_000_000 });
  return r.stdout;
}

const receipt = (brand?: string | null) => receiptPdf({
  businessName: 'Bareeju Farms', rcNumber: null, receiptNumber: 'RCP-1', dateWat: '8 Dec 2026', customerName: 'Mama Tunde', lines: [{ description: '2 × Honey', quantity: 2, unitPrice: 4500, amount: 9000 }],
  amountPaid: 9000, paymentMethod: 'cash', brand,
});
const invoice = (brand?: string | null) => quotePdf({
  businessName: 'Bareeju Farms', rcNumber: null, quoteLabel: 'INV-1', dateWat: '8 Dec 2026', customerName: 'Mama Tunde', lines: [{ item: 'Lace', qty: 2, unit: 50000, amount: 100000 }],
  deliveryFee: 0, total: 100000, payDetails: 'Bareeju Farms · Example Bank · 0123456789', planLines: ['Deposit: ₦50,000 on issue'], brand,
});

describe.skipIf(!haveTools)('the colour reaches the documents', () => {
  const GREEN = '#0E7A4F';
  it('a receipt without a brand colour is green (unchanged); with royal blue the logo box and title are blue, and the green is gone', async () => {
    const plain = pdfPixels(await receipt(null)), blue = pdfPixels(await receipt(colourByKey('royal_blue')!.primary));
    expect(countNear(plain, GREEN)).toBeGreaterThan(800);
    expect(countNear(blue, '#1D4ED8')).toBeGreaterThan(800);
    expect(countNear(blue, GREEN)).toBeLessThan(countNear(plain, GREEN) / 4);       // only the Unbarmore footer link stays green
  });
  it('every one of the nine colours shows up on a receipt', async () => {
    for (const c of BRAND_COLOURS) expect(countNear(pdfPixels(await receipt(c.primary)), c.primary), c.name).toBeGreaterThan(500);
  });
  it('an invoice carries the colour in the logo box, title, payment plan heading and the tinted "Pay to" box', async () => {
    const navy = colourByKey('navy')!.primary;
    const px = pdfPixels(await invoice(navy));
    expect(countNear(px, navy)).toBeGreaterThan(800);
    expect(countNear(px, tint(navy), 6)).toBeGreaterThan(1000);                      // the Pay-to panel
    const plain = pdfPixels(await invoice(null));
    expect(countNear(plain, '#ECFDF3', 6)).toBeGreaterThan(1000);                     // default panel unchanged
    expect(countNear(plain, tint(navy), 6)).toBeLessThan(countNear(px, tint(navy), 6) / 4);   // the default invoice has no navy panel (a few anti-aliased pixels aside)
  });
  it('a template flyer uses the brand theme: its highlight colour is on the poster; the default flyer does not have it', async () => {
    const photo = Buffer.from(new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1200"><rect width="1200" height="1200" fill="#d8d0c0"/><rect x="380" y="300" width="440" height="700" rx="60" fill="#f5e6c8"/></svg>').render().asPng());
    const base = { photo, businessName: 'Bareeju Farms', product: 'Pure Honey 500ml', priceNgn: 4500, contact: '0810 000 0000', footer: false, tag: 'NEW ARRIVAL' };
    const royal = colourByKey('royal_blue')!;
    const branded = pngPixels(await renderFlyer({ ...base, brand: { bg: royal.bg, mid: royal.mid, accent: royal.accent, ink: royal.ink } }));
    const def = pngPixels(await renderFlyer({ ...base, palette: 0 }));
    expect(countNear(branded, royal.accent, 8)).toBeGreaterThan(3000);              // price tag and label pill
    expect(countNear(def, royal.accent, 8)).toBeLessThan(300);
    expect(countNear(branded, '#FFD23F', 8)).toBeLessThan(300);                     // the default green theme's yellow is not there
  }, 60_000);
});
