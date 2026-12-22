/** LOST CUSTOMERS: the whole list of customers who stopped buying, with how many days, and who may see it. */
import { describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
import { lapsed, lapsedText, LAPSED_AFTER_DAYS, type ClientStat } from '../flows/clients.js';

const day = 86_400_000;
const c = (name: string, daysAgo: number | null, spent: number, phone: string | null = null): ClientStat => ({ id: name, name, phone, spent, paid: spent, owes: 0, lastBuy: daysAgo === null ? null : new Date(Date.now() - daysAgo * day - 3_600_000).toISOString(), createdAt: '2026-01-01T00:00:00Z' });

describe('who counts as lost', () => {
  it('30 days or more since the last sale, and only people who bought at least once', () => {
    const l = lapsed([c('Today', 0, 10), c('Twenty-nine', 29, 10), c('Thirty', 30, 10), c('Ninety', 90, 10), c('Never bought', null, 0)]).map((x) => x.name);
    expect(l.sort()).toEqual(['Ninety', 'Thirty']); expect(LAPSED_AFTER_DAYS).toBe(30);
  });
});

describe('the list', () => {
  const stats = [c('Femi Ade', 40, 120_000, '2348031234567'), c('Kalu', 95, 300_000), c('Mama Tunde', 31, 45_000, '2348039999999'), c('Recent Buyer', 3, 900_000)];
  const t = lapsedText(stats);
  it('says how many, and what they paid before', () => { expect(t).toContain('*3 customers have not bought for 30 days or more*'); expect(t).toContain('They paid you ₦465,000 before.'); });
  it('each line has the days, the amount, and 📞 only when a number is saved; biggest payers first', () => {
    const lines = t.split('\n').filter((l) => /^\d+\./.test(l));
    expect(lines).toEqual(['1. Kalu: 95 days · paid ₦300,000', '2. Femi Ade: 40 days · paid ₦120,000 📞', '3. Mama Tunde: 31 days · paid ₦45,000 📞']);
  });
  it('a customer who bought recently is not on it, and it points to BRING BACK', () => { expect(t).not.toContain('Recent Buyer'); expect(t).toContain('Say *BRING BACK*'); });
  it('one customer reads naturally', () => { expect(lapsedText([c('Kalu', 40, 5000)])).toContain('*1 customer has not bought for 30 days or more*'); });
  it('nobody lost: good news, not an empty list', () => { expect(lapsedText([c('Femi', 2, 1000)])).toContain('Nobody has gone quiet'); expect(lapsedText([])).toContain('Nobody has gone quiet'); });
  it('a long list is cut at 25 and says how many more; the message stays well inside WhatsApp\'s limit', () => {
    const many = Array.from({ length: 60 }, (_, i) => c(`Customer number ${i + 1} with a long name`, 31 + i, 1_000_000 - i * 1000, '2348031234567'));
    const m = lapsedText(many);
    expect(m.split('\n').filter((l) => /^\d+\./.test(l))).toHaveLength(25); expect(m).toContain('…and 35 more.'); expect(m.length).toBeLessThan(3000);
  });
});
