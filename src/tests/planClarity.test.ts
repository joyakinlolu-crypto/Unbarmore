import { describe, expect, it } from 'vitest';
import { PLANS } from '../config/plans.js';
import { isPaidTier, planCard } from '../lib/planCard.js';
import { videoWatermark } from '../lib/watermark.js';

const biz = (tier: string, cycle: 'monthly' | 'annual') => ({ subscription_tier: tier, billing_cycle: cycle, subscription_expires_at: '2027-12-06T10:00:00Z' });

describe('the plan card that proves a plan changed', () => {
  it('Starter yearly: says Starter · Yearly, the end date, 8 videos every month, no watermark', () => {
    const t = planCard(biz('starter_5k', 'annual'), true).join('\n');
    expect(t).toContain("You're on Starter");
    expect(t).toContain('Starter · Yearly');
    expect(t).toContain('Active until *6 Dec 2027*');
    expect(t).toContain('8 HD videos every month');
    expect(t).toContain('No watermark');
    expect(t).toContain('MY PLAN');
  });
  it('Growth monthly: says Monthly and 30 videos', () => {
    const t = planCard(biz('growth_15k', 'monthly')).join('\n');
    expect(t).toContain('Growth · Monthly');
    expect(t).toContain('30 HD videos every month');
    expect(t).toContain('10 staff numbers');
  });
  it('a free or trial shop gets no card', () => {
    expect(planCard(biz('trial', 'monthly'))).toEqual([]);
    expect(isPaidTier('free_limited')).toBe(false);
  });
});

describe('watermark: paid plans are clean, free is marked, a bought credit video is lightly marked', () => {
  it('Starter and Growth videos have no watermark', () => {
    expect(PLANS.starter_5k.watermark).toBe('subtle');   // still marks receipts and flyers with the small invitation
    expect(videoWatermark({ include_watermark: true }, 'starter_5k')).toBe('none');
    expect(videoWatermark({ include_watermark: false }, 'starter_5k')).toBe('none');
    expect(videoWatermark({ include_watermark: false }, 'growth_15k')).toBe('none');
  });
  it('free trial video keeps the full mark; a bought test-pack video is clean', () => {
    expect(videoWatermark({ include_watermark: true }, 'trial')).toBe('full');
    expect(videoWatermark({ credit_funded: true, include_watermark: true }, 'free_limited')).toBe('none');
    expect(videoWatermark({ credit_funded: true, include_watermark: false }, 'trial')).toBe('none');
  });
});
