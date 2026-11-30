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

import { parseAddStaffFor } from '../lib/grantPlan.js';
describe('admin add staff', () => {
  it('parses owner, staff and name', () => {
    expect(parseAddStaffFor('ADD STAFF FOR 07056751817 07085191759 Bareeju Office')).toEqual({ owner: '2347056751817', staff: '2347085191759', name: 'Bareeju Office' });
    expect(parseAddStaffFor('ADD STAFF 07085191759 Ngozi')).toBeNull();
  });
});
