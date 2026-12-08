import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});
import { postText, promoLine } from '../lib/videoPost.js';
import { videoWatermark } from '../lib/watermark.js';

const base = { hook: 'New stock', productName: 'Lace', priceNgn: 50_000, delivery: null, shopPhone: '0803 123 4567', shopName: 'Tunde Fabrics' };

describe('a free owner\'s video caption carries a tappable, credited invitation', () => {
  it('adds a wa.me link with the owner\'s referral code already typed', () => {
    const t = postText({ ...base, promo: { botNumber: '2348000000000', referralCode: 'UNBAR-7K2X' } });
    expect(t).toContain('https://wa.me/2348000000000?text=Hi%20Unbarmore%20UNBAR-7K2X');
    expect(t).toContain('Make yours free');
    expect(t.indexOf('Order on WhatsApp')).toBeLessThan(t.indexOf('Made with Unbarmore'));   // the owner's order line comes first
  });
  it('adds nothing when there is no promo (paid and bought-credit videos stay clean)', () => {
    expect(postText({ ...base, promo: null })).not.toMatch(/Unbarmore|wa\.me/);
    expect(postText(base)).not.toMatch(/Unbarmore|wa\.me/);
  });
  it('the line itself is one short line', () => { expect(promoLine({ botNumber: '234', referralCode: 'X-1' }).split('\n')).toHaveLength(1); });
  it('only watermarked videos get it: Starter, Growth and bought credits are clean', () => {
    expect(videoWatermark({ include_watermark: true }, 'free_limited')).toBe('full');
    expect(videoWatermark({ include_watermark: true }, 'starter_5k')).toBe('none');
    expect(videoWatermark({ include_watermark: true, credit_funded: true }, 'free_limited')).toBe('none');
  });
});
