/** First Sunday of the month: last month's best customers, by money actually paid, in the Sunday report, pointing to THANK. */
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000',
    WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x', REDIS_URL: 'redis://localhost:6379',
  });
});
const { isFirstSundayOfMonth, lastMonth, rankTopCustomers, topCustomersLines } = await import('../flows/topCustomers.js');

describe('which month, and when', () => {
  it('last month in Lagos time, named; the first Sunday is days 1 to 7', () => {
    const jan3 = Date.parse('2027-01-03T17:00:00Z');                 // Sunday 3 Jan 2027, 6 PM in Lagos
    expect(lastMonth(jan3)).toEqual({ from: '2026-11-30T23:00:00.000Z', to: '2026-12-31T23:00:00.000Z', label: 'December' });
    expect(isFirstSundayOfMonth(jan3)).toBe(true); expect(isFirstSundayOfMonth(Date.parse('2027-01-10T17:00:00Z'))).toBe(false);
    expect(lastMonth(Date.parse('2026-12-31T23:30:00Z')).label).toBe('December');   // already 1 Jan in Lagos
  });
});

describe('who is best: money actually paid, named customers only', () => {
  const t = (customer_id: string | null, name: string | null, tx_type: string, paid: number, total: number, day: string) => ({ customer_id, name, tx_type, amount_paid_ngn: paid, total_amount_ngn: total, transaction_date: `${day}T10:00:00Z` });
  it('cash paid and old debts paid back count; what is still owed does not; visits are days they bought; top 3', () => {
    const top = rankTopCustomers([
      t('a', 'Mrs Ade', 'sale', 50000, 50000, '2026-12-02'), t('a', 'Mrs Ade', 'sale', 20000, 20000, '2026-12-09'), t('a', 'Mrs Ade', 'sale', 10000, 10000, '2026-12-09'),
      t('b', 'Kemi', 'sale', 0, 90000, '2026-12-05'), t('b', 'Kemi', 'debt_repayment', 0, 30000, '2026-12-20'),
      t('c', 'Bayo', 'sale', 40000, 40000, '2026-12-03'),
      t('d', 'Tola', 'sale', 5000, 5000, '2026-12-04'),
      t('e', 'Chidi', 'sale', 1000, 1000, '2026-12-04'),
      t('x', 'someone', 'sale', 99000, 99000, '2026-12-04'), t(null, null, 'sale', 99000, 99000, '2026-12-04'),
    ]);
    expect(top).toEqual([{ name: 'Mrs Ade', paid: 80000, visits: 2 }, { name: 'Bayo', paid: 40000, visits: 1 }, { name: 'Kemi', paid: 30000, visits: 1 }]);
  });
  it('the lines say who, how much and how often, the gift idea, and THANK', () => {
    const l = topCustomersLines('December', [{ name: 'Mrs Ade', paid: 80000, visits: 2 }, { name: 'Bayo', paid: 40000, visits: 1 }]);
    expect(l).toEqual([
      '🏆 *Your best customers in December:*',
      '🥇 Mrs Ade: ₦80,000 paid, bought on 2 days',
      '🥈 Bayo: ₦40,000 paid',
      'A thank-you keeps them coming back. For your top one, a small gift or something off their next order goes a long way.',
      'Send *THANK* and I will write a thank-you message for each of them.',
    ]);
    expect(topCustomersLines('December', [])).toEqual([]);
  });
});
