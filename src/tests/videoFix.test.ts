import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x', REDIS_URL: 'redis://localhost:6379' }); });
import { parseFix } from '../lib/videoFix.js';

describe('parseFix', () => {
  it.each([
    ['FIX VIDEO Premium Honey 500ml', 'Premium Honey 500ml', null],
    ['fix the video: Premium Honey, pure honey from Ado', 'Premium Honey', 'pure honey from Ado'],
    ['Premium Honey 500ml, pure honey', 'Premium Honey 500ml', 'pure honey'],
    ['It is Premium Honey not skin care', 'Premium Honey', null],
    ["it's Premium Honey, not skincare", 'Premium Honey', null],
    ['No, this is Premium Honey', 'Premium Honey', null],
    ['call it Ankara Gown', 'Ankara Gown', null],
  ])('"%s" → %s', (t, name, about) => expect(parseFix(t)).toEqual({ name, about }));
  it.each(['', 'Hi', 'hello', 'ok', '5000', 'sold 2 lace 50k', 'x', 'a'.repeat(80), '12345 6'])('"%s" is not a usable name', (t) => expect(parseFix(t)).toBeNull());
  it('with requireIsPhrase, plain words are not a fix but "it is …" is', () => {
    expect(parseFix('Premium Honey', { requireIsPhrase: true })).toBeNull();
    expect(parseFix('it is Premium Honey', { requireIsPhrase: true })).toEqual({ name: 'Premium Honey', about: null });
  });
});
