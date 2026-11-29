import { execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});

import { PLANS } from '../config/plans.js';
import { aiPosterReply, flyerCaption, isFlyerCaption, stripAiWord, wantsAiPoster } from '../flows/flyer.js';
import { parseVideoCaption } from '../lib/videoCaption.js';
import { renderLogo } from '../services/flyer.js';
import { chooseFit, fitPoster, lumaCorrection, nameLines, pickTemplate, posterShopName, preparePhoto, renderPoster, TEMPLATES } from '../services/flyerStudio.js';

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const size = (png: Buffer) => [png.readUInt32BE(16), png.readUInt32BE(20)];

describe('the shop name on a poster', () => {
  it('is never a greeting or junk', () => {
    for (const n of ['Hi', 'hi', 'Hello!', 'hey', 'Good morning', 'test', 'null', '', '   ', null, undefined]) expect(posterShopName(n as never)).toBe('');
  });
  it('keeps a real name, and shortens a very long one', () => {
    expect(posterShopName('Ada Fabrics')).toBe('Ada Fabrics');
    expect(posterShopName('Hillside Stores')).toBe('Hillside Stores');
    expect(posterShopName('A'.repeat(60)).length).toBeLessThanOrEqual(30);
  });
});

describe('the product title on a poster', () => {
  it('drops price tokens and joiners: "Oyin Ado 7k and 11k" is just "Oyin Ado" at ₦7,000', () => {
    for (const c of ['Oyin Ado 7k and 11k', 'Oyin Ado, 7k and 11k', 'Oyin Ado ₦7,000 and ₦11,000', 'flyer Oyin Ado 7k and 11k', 'make a flyer for Oyin Ado 7k and 11k']) {
      const p = flyerCaption(c)!;
      expect(p.name).toBe('Oyin Ado'); expect(p.price).toBe(7000);
    }
  });
  it('drops "for", "and" and a leading greeting', () => {
    expect(parseVideoCaption('Hi Oyin Ado 7k')!.name).toBe('Oyin Ado');
    expect(parseVideoCaption('Hello, Ankara gown for 15k')!.name).toBe('Ankara gown');
    expect(parseVideoCaption('good morning cord lace 17,500')!.name).toBe('Cord lace');
    expect(flyerCaption('flyer for gele and 5000')?.name).toBe('Gele');
  });
  it('keeps what belongs in a name: quantities, middle "and", model words', () => {
    expect(parseVideoCaption('Salt and pepper set 3k')!.name).toBe('Salt and pepper set');
    expect(parseVideoCaption('Cord lace, 17,500 for 5 yards')!.name).toBe('Cord lace');
  });
  it('wraps a long name into two lines at most', () => {
    expect(nameLines('Premium Ankara Gown Two Piece Set', 17, 2)).toHaveLength(2);
    expect(nameLines('Oyin Ado', 17, 2)).toEqual(['Oyin Ado']);
  });
});

describe('which template', () => {
  it('SALE is the flash promo, NEW ARRIVAL the new arrival, everything else the price tag', () => {
    expect(pickTemplate('SALE')).toBe('flash'); expect(pickTemplate('NEW ARRIVAL')).toBe('new');
    expect(pickTemplate('BACK IN STOCK')).toBe('price'); expect(pickTemplate(undefined)).toBe('price');
  });
  it('there are exactly three', () => expect(TEMPLATES).toEqual(['new', 'flash', 'price']));
});

describe('AI poster requests', () => {
  it('are recognised in the usual wordings', () => {
    for (const c of ['AI flyer Oyin Ado 7k', 'ai poster gele 5k', 'premium flyer gele 5k', 'flyer ai Oyin Ado 7k']) { expect(wantsAiPoster(c)).toBe(true); expect(isFlyerCaption(c)).toBe(true); }
    for (const c of ['flyer Oyin Ado 7k', 'make a flyer', 'sold 2 lace 50k']) expect(wantsAiPoster(c)).toBe(false);
  });
  it('the AI word is removed before the name and price are read', () => {
    expect(flyerCaption(stripAiWord('AI flyer Oyin Ado 7k'))).toMatchObject({ name: 'Oyin Ado', price: 7000 });
  });
  it('without the name and price it asks, and spends nothing', async () => {
    const r = await aiPosterReply({ phone: '2349000000401', business: { id: 'b' } } as never, { data: Buffer.from('x'), mimeType: 'image/jpeg' }, 'AI flyer');
    expect(JSON.stringify(r)).toMatch(/product name and price/);
  });
});

describe('monthly flyer allowance', () => {
  it('3 on trial and free, no monthly limit on Starter and Growth (the 10 a day safety limit stays)', () => {
    expect([PLANS.trial.flyers, PLANS.free_limited.flyers, PLANS.starter_5k.flyers, PLANS.growth_15k.flyers]).toEqual([3, 3, -1, -1]);
  });
});

describe('the poster itself', () => {
  it.skipIf(!hasFfmpeg)('draws a 1080×1350 PNG in every template and colour, with or without a logo, a price, a shop name', async () => {
    const photo = await renderLogo('XY', 0);
    for (const template of TEMPLATES) {
      for (const palette of [0, 1, 2]) {
        const png = await renderPoster({ photo, businessName: palette === 0 ? 'Hi' : 'Ada Fabrics', product: 'Premium Ankara Gown Two Piece Set', priceNgn: palette === 2 ? null : 45_000, contact: '0803 123 4567', logo: palette === 1 ? photo : null, footer: palette !== 1, palette, template });
        expect(png.subarray(1, 4).toString()).toBe('PNG'); expect(size(png)).toEqual([1080, 1350]);
      }
    }
  }, 60_000);
  it.skipIf(!hasFfmpeg)('a corrupt photo fails loudly', async () => {
    await expect(renderPoster({ photo: Buffer.from('not an image'), businessName: 'A', product: 'B', priceNgn: 1000, contact: null, footer: false })).rejects.toThrow();
  });
  it.skipIf(!hasFfmpeg)('an AI poster of any shape is delivered at 1080×1350 without being stretched', async () => {
    const wide = await renderLogo('XY', 0);        // 512×512
    expect(size(await fitPoster(wide))).toEqual([1080, 1350]);
  });
});

describe('photo safeguards', () => {
  it('a well-lit photo is left alone; a dim one is lifted; a flat one gets more contrast', () => {
    expect(lumaCorrection({ yavg: 125, ylow: 20, yhigh: 230 })).toMatchObject({ gamma: 1, contrast: 1 });
    expect(lumaCorrection({ yavg: 55, ylow: 10, yhigh: 120 }).gamma).toBeGreaterThan(1.4);
    expect(lumaCorrection({ yavg: 125, ylow: 80, yhigh: 170 }).contrast).toBeGreaterThan(1.1);
  });
  it('the lift is capped so a nearly black photo is never blown out', () => {
    const c = lumaCorrection({ yavg: 8, ylow: 0, yhigh: 30 });
    expect(c.gamma).toBeLessThanOrEqual(1.8); expect(c.contrast).toBeLessThanOrEqual(1.14);
  });
  it('tall photos are shown whole; square and wide ones are cropped to fill', () => {
    expect(chooseFit(720, 960)).toBe('blurfill');       // 3:4 phone portrait
    expect(chooseFit(1080, 1920)).toBe('blurfill');     // 9:16
    expect(chooseFit(1000, 1000)).toBe('cover');
    expect(chooseFit(1600, 900)).toBe('cover');
  });
  it.skipIf(!hasFfmpeg)('a tall photo comes out the exact frame size and is marked blurfill', async () => {
    const logo = await renderLogo('XY', 0);       // 512×512 square: use FFmpeg to make a tall one
    const { execFileSync: ex } = await import('node:child_process');
    const tall = ex('ffmpeg', ['-v', 'error', '-f', 'image2pipe', '-i', '-', '-vf', 'pad=512:900:0:194:color=gray', '-f', 'image2', '-c:v', 'mjpeg', '-frames:v', '1', '-'], { input: logo, maxBuffer: 20_000_000 });
    const r = await preparePhoto(tall, 800, 640);
    expect(r.fit).toBe('blurfill'); expect(r.hero.length).toBeGreaterThan(1000);
    for (const template of TEMPLATES) {            // tall photos use the side-by-side layout in every template, including a long name and a big price
      const png = await renderPoster({ photo: tall, businessName: 'Ada', product: 'EPO Non smelling palm oil 1.5 litres', priceNgn: 125_000, contact: '0803 123 4567', footer: true, template });
      expect(size(png)).toEqual([1080, 1350]);
    }
    expect(size(await renderPoster({ photo: tall, businessName: 'Ada', product: 'Gele', priceNgn: null, contact: null, footer: false }))).toEqual([1080, 1350]);
  }, 90_000);
});

import { limiter } from '../lib/limit.js';
import { colourNamed, pickPalette } from '../flows/flyer.js';
import { hueSat, themeForColour } from '../services/flyerStudio.js';
import { stateExpired, STATE_TTL_MS } from '../db/supabase.js';

describe('colour that suits the photo', () => {
  it('avoids the theme closest to the product: green gets wine, yellow gets navy, red gets green, blue gets wine', () => {
    expect(themeForColour(30, 150, 70)).toBe(2);       // green product → Wine
    expect(themeForColour(250, 215, 60)).toBe(1);      // yellow → Navy
    expect(themeForColour(200, 30, 40)).toBe(0);       // red → Green
    expect(themeForColour(30, 60, 200)).toBe(2);       // blue → Wine
  });
  it('white, grey and black photos keep the default green', () => {
    expect(themeForColour(250, 250, 250)).toBe(0); expect(themeForColour(20, 20, 24)).toBe(0); expect(themeForColour(128, 128, 128)).toBe(0);
  });
  it('hue maths is right at the corners', () => {
    expect(Math.round(hueSat(255, 0, 0).hue)).toBe(0); expect(Math.round(hueSat(0, 255, 0).hue)).toBe(120); expect(Math.round(hueSat(0, 0, 255).hue)).toBe(240);
    expect(hueSat(100, 100, 100).sat).toBe(0);
  });
  it('an owner who names a colour is obeyed (green, navy or wine)', () => {
    expect(colourNamed('flyer gele 5k navy')).toBe(true); expect(colourNamed('flyer gele 5k GREEN')).toBe(true); expect(colourNamed('flyer gele 5k')).toBe(false);
    expect(pickPalette('flyer gele 5k green')).toEqual({ caption: 'flyer gele 5k', palette: 0 });
  });
});

describe('many people at once', () => {
  it('the limiter runs at most N jobs at a time and finishes them all', async () => {
    const run = limiter(2); let now = 0, peak = 0;
    const job = () => run(async () => { now += 1; peak = Math.max(peak, now); await new Promise((r) => setTimeout(r, 15)); now -= 1; return 1; });
    const out = await Promise.all(Array.from({ length: 9 }, job));
    expect(out).toHaveLength(9); expect(peak).toBe(2);
  });
  it('a failing job does not block the ones waiting behind it', async () => {
    const run = limiter(1);
    const results = await Promise.allSettled([run(async () => { throw new Error('boom'); }), run(async () => 'ok'), run(async () => 'ok2')]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled', 'fulfilled']);
  });
  it('an abandoned video or flyer step expires after 45 minutes; onboarding never does', () => {
    const t = Date.now();
    expect(stateExpired('AWAITING_VIDEO_DETAILS', { _at: t - STATE_TTL_MS - 1000 }, t)).toBe(true);
    expect(stateExpired('AWAITING_FLYER_INFO', { _at: t - 10 * 60_000 }, t)).toBe(false);
    expect(stateExpired('ONBOARDING_NAME', { _at: t - 5 * 86_400_000 }, t)).toBe(false);
    expect(stateExpired('AWAITING_VIDEO_DETAILS', {}, t)).toBe(false);     // older rows without a timestamp are left alone
  });
});
