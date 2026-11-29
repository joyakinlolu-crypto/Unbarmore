import { describe, expect, it } from 'vitest';
import { parseGrantPlan, trialExpiry } from '../lib/grantPlan.js';

describe('grant plan', () => {
  it('parses phone, plan and days', () => {
    expect(parseGrantPlan('GRANT PLAN 08031234567 growth 7')).toEqual({ phone: '2348031234567', tier: 'growth_15k', days: 7 });
    expect(parseGrantPlan('grant trial +234 803 123 4567 starter 14')?.tier).toBe('starter_5k');
    expect(parseGrantPlan('grant plan 08031234567 growth 0')).toBeNull();
    expect(parseGrantPlan('grant plan 08031234567 gold 7')).toBeNull();
  });
  it('drops back after exactly N days once the 3-day grace is counted', () => {
    const now = Date.UTC(2026, 10, 30);
    expect(Date.parse(trialExpiry(7, now)) + 3 * 86_400_000).toBe(now + 7 * 86_400_000);
    expect(Date.parse(trialExpiry(2, now))).toBe(now);
  });
});
