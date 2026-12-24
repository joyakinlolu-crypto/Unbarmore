import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
  return { upsert: undefined as unknown as ReturnType<typeof import('vitest').vi.fn>, result: { error: null } as { error: { code?: string; message: string } | null } | 'throw' };
});
vi.mock('../db/supabase.js', async (orig) => {
  const real = await orig<typeof import('../db/supabase.js')>();
  h.upsert = vi.fn(async () => { if (h.result === 'throw') throw new Error('network'); return h.result; });
  return { ...real, db: { from: (t: string) => (t === 'limit_hits' ? { upsert: h.upsert } : real.db.from(t)) } };
});
import { isPromptMetric, PROMPT_PREFIX, recordLimitHit, recordPrompt } from '../lib/limitHits.js';
import { videoLimitReply } from '../flows/videoCredits.js';
import { quotaReply } from '../flows/ledger.js';

beforeEach(() => { h.upsert.mockClear(); h.result = { error: null }; vi.spyOn(console, 'error').mockImplementation(() => undefined); });
const actor = (tier: string) => ({ phone: '2348000000001', isStaff: false, business: { id: 'b1', subscription_tier: tier, video_credits: 0 } }) as never;
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('recording a limit hit is measurement only', () => {
  it('writes one row per shop, limit and day (duplicates ignored by the database)', async () => {
    await recordLimitHit({ id: 'b1', subscription_tier: 'trial' }, 'videos_used_this_month');
    expect(h.upsert).toHaveBeenCalledWith(expect.objectContaining({ business_id: 'b1', metric: 'videos_used_this_month', tier: 'trial' }), { onConflict: 'business_id,metric,day', ignoreDuplicates: true });
  });
  it('never throws: not when the table is missing, not on a database error, not when the network fails', async () => {
    h.result = { error: { code: '42P01', message: 'relation "limit_hits" does not exist' } };
    await expect(recordLimitHit({ id: 'b1', subscription_tier: 'trial' }, 'flyers')).resolves.toBeUndefined();
    h.result = { error: { message: 'boom' } };
    await expect(recordLimitHit({ id: 'b1', subscription_tier: 'trial' }, 'flyers')).resolves.toBeUndefined();
    h.result = 'throw';
    await expect(recordLimitHit({ id: 'b1', subscription_tier: 'trial' }, 'flyers')).resolves.toBeUndefined();
  });
  it('a missing table is silent (no error log); a real error is logged once', async () => {
    h.result = { error: { code: '42P01', message: 'relation "limit_hits" does not exist' } };
    await recordLimitHit({ id: 'b1', subscription_tier: 'trial' }, 'x'); expect(console.error).not.toHaveBeenCalled();
    h.result = { error: { message: 'boom' } };
    await recordLimitHit({ id: 'b1', subscription_tier: 'trial' }, 'x'); expect(console.error).toHaveBeenCalledTimes(1);
  });
});

describe('the real limit points record a hit and change nothing else', () => {
  it('a plan limit message (quotaReply) records its metric, and the reply is the same as before', async () => {
    const text = JSON.stringify(quotaReply(actor('trial'), 'ocr_scans_used_this_month').toPayload());
    await flush();
    expect(h.upsert).toHaveBeenCalledWith(expect.objectContaining({ metric: 'ocr_scans_used_this_month', tier: 'trial' }), expect.anything());
    expect(text).toContain('Upgrade for more');
  });
  it('the video limit records the allowance or the daily cap; asking to BUY videos is not a limit hit', async () => {
    videoLimitReply(actor('trial'), 'allowance'); videoLimitReply(actor('trial'), 'daily'); videoLimitReply(actor('trial'), 'ask');
    await flush();
    const metrics = h.upsert.mock.calls.map((c) => (c[0] as { metric: string }).metric);
    expect(metrics).toEqual(['videos_used_this_month', 'videos_per_day']);
  });
  it('the reply still goes out when recording fails', async () => {
    h.result = 'throw';
    expect(() => JSON.stringify(videoLimitReply(actor('trial'), 'allowance').toPayload())).not.toThrow();
  });
});

describe('recording a plan prompt (an offer that was not a limit)', () => {
  it('is saved in the same table under a "prompt:" name, once per shop, prompt and day', async () => {
    await recordPrompt({ id: 'b1', subscription_tier: 'free_limited' }, 'debts');
    expect(h.upsert).toHaveBeenCalledWith(expect.objectContaining({ business_id: 'b1', metric: 'prompt:debts', tier: 'free_limited' }), { onConflict: 'business_id,metric,day', ignoreDuplicates: true });
    expect(PROMPT_PREFIX).toBe('prompt:'); expect(isPromptMetric('prompt:debts')).toBe(true); expect(isPromptMetric('videos_used_this_month')).toBe(false); expect(isPromptMetric('flyers')).toBe(false);
  });
  it('never throws, like every other measurement', async () => {
    h.result = 'throw'; await expect(recordPrompt({ id: 'b1', subscription_tier: 'trial' }, 'trial_ending')).resolves.toBeUndefined();
    h.result = { error: { message: 'boom' } }; await expect(recordPrompt({ id: 'b1', subscription_tier: 'trial' }, 'x')).resolves.toBeUndefined();
  });
});
