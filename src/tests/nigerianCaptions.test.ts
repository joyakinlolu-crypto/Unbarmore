import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});
import { parseVideoCaption } from '../lib/videoCaption.js';
import { flyerCaption } from '../flows/flyer.js';

/** How people really type a name and a price on a flyer or a video: naira as #, a slash after the price, "per lit", "2 million". */
describe('name and price the way Nigerians write them', () => {
  const both = (s: string) => ({ v: parseVideoCaption(s), f: flyerCaption(`flyer ${s}`) });
  for (const [typed, name, price] of [
    ['Honey #4500', 'Honey', 4500], ['Honey #4,500', 'Honey', 4500], ['Honey N4,500', 'Honey', 4500], ['Honey ₦4,500', 'Honey', 4500], ['Honey 4500 naira', 'Honey', 4500],
    ['Honey 4,500/-', 'Honey', 4500], ['Honey 4k per lit', 'Honey', 4000], ['Honey 4000 per litre', 'Honey', 4000], ['Premium Non smelly palm oil 4k per lit', 'Premium Non smelly palm oil', 4000],
    ['Honey 4 thousand', 'Honey', 4000], ['Land 2 million', 'Land', 2_000_000], ['Honey 1.2m', 'Honey', 1_200_000], ['Rice 50k per bag', 'Rice', 50_000], ['Eggs 4k per crate', 'Eggs', 4000],
    ['Honey 4K', 'Honey', 4000], ['Honey 4 k', 'Honey', 4000], ['Ankara 3 yards 15k', 'Ankara', 15_000],
  ] as [string, string, number][]) {
    it(`"${typed}" → ${name}, ₦${price.toLocaleString('en-NG')}`, () => {
      const { v, f } = both(typed);
      expect(v).toMatchObject({ name, price }); expect(f).toMatchObject({ name, price });
    });
  }
  it('no stray "#", "/" or unit word is left in the product name on the flyer', () => {
    for (const s of ['Honey #4500', 'Honey 4,500/-', 'Palm oil 4k per lit', 'Rice 50k per bag']) expect(flyerCaption(`flyer ${s}`)!.name).not.toMatch(/[#/\\*]|\b(?:lit|litre|bag|crate)\b/i);
  });
  it('a price written only in words is still not guessed (it asks instead)', () => { expect(parseVideoCaption('Honey four thousand')).toBeNull(); });
});
