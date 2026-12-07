import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PLANS, PRICES_NGN, VIDEO_CREDIT_PACKS, TRIAL_DAYS } from '../config/plans.js';

describe('the website landing page quotes the same prices as the bot', () => {
  const src = readFileSync('web/src/lib/pricing.ts', 'utf8');
  const num = (s: string) => Number(s.replace(/_/g, ''));
  it('Starter, Growth, videos a month, the one-video price and the trial length', () => {
    expect(num(/starter: \{ monthly: ([\d_]+), annual: ([\d_]+), videos: (\d+)/.exec(src)![1]!)).toBe(PRICES_NGN.starter_5k.monthly);
    expect(num(/starter: \{ monthly: ([\d_]+), annual: ([\d_]+), videos: (\d+)/.exec(src)![2]!)).toBe(PRICES_NGN.starter_5k.annual);
    expect(num(/starter: \{ monthly: ([\d_]+), annual: ([\d_]+), videos: (\d+)/.exec(src)![3]!)).toBe(PLANS.starter_5k.videos_used_this_month);
    expect(num(/growth: \{ monthly: ([\d_]+), annual: ([\d_]+), videos: (\d+)/.exec(src)![1]!)).toBe(PRICES_NGN.growth_15k.monthly);
    expect(num(/growth: \{ monthly: ([\d_]+), annual: ([\d_]+), videos: (\d+)/.exec(src)![2]!)).toBe(PRICES_NGN.growth_15k.annual);
    expect(num(/growth: \{ monthly: ([\d_]+), annual: ([\d_]+), videos: (\d+)/.exec(src)![3]!)).toBe(PLANS.growth_15k.videos_used_this_month);
    expect(num(/tryVideo: ([\d_]+)/.exec(src)![1]!)).toBe(VIDEO_CREDIT_PACKS.BUYV1.ngn);
    expect(num(/tryVideo3: ([\d_]+)/.exec(src)![1]!)).toBe(VIDEO_CREDIT_PACKS.BUYV3.ngn);
    expect(num(/trialDays: (\d+)/.exec(src)![1]!)).toBe(TRIAL_DAYS);
  });
});
