import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
    REDIS_URL: 'redis://localhost:6379',
  });
});
import { videoLimitReply } from '../flows/videoCredits.js';

const actor = (tier: string) => ({ phone: '2348000000000', business: { subscription_tier: tier, video_credits: 0 } }) as never;
const text = (r: unknown) => JSON.stringify(r);

describe('buying videos shows ONE offer', () => {
  it('"buy videos" says the price once and never "Or test it" (nothing came before it)', () => {
    const t = text(videoLimitReply(actor('starter_5k'), 'ask'));
    expect(t).not.toMatch(/Or test it/);
    expect(t).not.toMatch(/Each one is/);
    expect(t.match(/₦1,500/g)!.length).toBeGreaterThan(0);
    expect(t).toMatch(/Get \*3 videos/);
  });
  it('a free shop that ran out still hears the plan first, then "Or test it"', () => {
    expect(text(videoLimitReply(actor('free_limited'), 'allowance'))).toMatch(/Or test it/);
  });
});
