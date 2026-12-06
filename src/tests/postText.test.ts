import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});

import { postText } from '../lib/videoPost.js';
import { REAL_PHOTOS_COMMAND } from '../lib/videoFix.js';

describe('the words to post with the video', () => {
  const base = { hook: 'Your soup deserves real palm oil.', productName: 'Premium Palm Oil', priceNgn: 4000, delivery: 'Delivery in Lagos same day', shopPhone: '0810 713 6951', shopName: 'Ada Store' };
  it('has the hook, the name and price in digits, delivery and how to order, and no instructions', () => {
    const t = postText(base);
    expect(t).toBe('🔥 Your soup deserves real palm oil!\n*Premium Palm Oil* — ₦4,000\n🚚 Delivery in Lagos same day\n📲 Order on WhatsApp: 0810 713 6951');
    expect(t).not.toMatch(/Fix|button|Tap|reply/i);
  });
  it('works with nothing but a name: no price, no hook, no number', () => {
    expect(postText({ hook: null, productName: 'Lace', priceNgn: null, delivery: null, shopPhone: null, shopName: 'Ada Store' })).toBe('*Lace*\n📲 Message Ada Store on WhatsApp to order');
  });
  it('stays under the caption limit', () => {
    expect(postText({ ...base, delivery: 'x'.repeat(2000) }).length).toBeLessThanOrEqual(900);
  });
});

describe('"real photos" command', () => {
  it.each(['REAL PHOTOS', 'real photo', 'use my photos', 'Use my real photos', 'original photos', 'no ai'])('%s', (t) => expect(REAL_PHOTOS_COMMAND.test(t)).toBe(true));
  it.each(['real quick sale', 'my photos are blurry please fix', 'sold 2 photos'])('%s is not the command', (t) => expect(REAL_PHOTOS_COMMAND.test(t)).toBe(false));
});
