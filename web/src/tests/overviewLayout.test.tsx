/** The Overview answers "how did I do today?" first: two big numbers, the detail one tap away, and inviting other shops only after her own money. */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.JWT_SECRET = 'x'.repeat(40); process.env.SUPABASE_URL = 'http://x.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'x'; });
vi.mock('server-only', () => ({}));
const st = vi.hoisted(() => ({ today: {} as Record<string, string>, month: {} as Record<string, string> }));
vi.mock('@/lib/auth', () => ({ requireSession: async () => ({ business: { id: 'b1', name: 'AsoEwa Fabrics', created_at: '2026-01-01T00:00:00Z', referral_code: 'UNBAR-ASO1', referral_wallet_ngn: 0, total_value_recovered_ngn: 0, videos_used_this_month: 0, subscription_tier: 'starter_5k' } }) }));
vi.mock('@/lib/whatsapp', () => ({ botNumber: () => '2348000000000' }));
vi.mock('@/lib/referredShops', () => ({ loadReferralCard: async () => ({ brought: 1, paid: 1, earned: 3000 }) }));
vi.mock('@/lib/progress', () => ({ onboardingSteps: async () => [] }));
vi.mock('@/lib/supabase', () => {
  let calls = 0;
  const q = (t: string): any => new Proxy({}, { get: (_x, p: string) => (p === 'then' ? (res: any) => res({ data: t === 'customers' ? [] : [], error: null }) : () => q(t)) });
  return { db: { from: (t: string) => q(t), rpc: async (name: string, args: { p_from?: string }) => {
    if (name !== 'ledger_summary') return { data: [], error: null };
    calls++;
    const from = String(args.p_from ?? '');
    return { data: [from.startsWith('2000') ? {} : (Date.now() - Date.parse(from) < 26 * 3600_000 ? st.today : st.month)], error: null };
  } } };
});

import Dashboard from '@/app/(app)/dashboard/page';
import { friendlyDay } from '@/lib/format';

const render = async () => renderToStaticMarkup(await Dashboard({ searchParams: Promise.resolve({}) }));
const row = (o: Record<string, number>) => Object.fromEntries(Object.entries({ revenue_ngn: 0, cash_in_ngn: 0, tx_count: 0, cogs_ngn: 0, running_ngn: 0, stock_bought_ngn: 0, unpriced_revenue_ngn: 0, ...o }).map(([k, v]) => [k, String(v)]));
beforeEach(() => { st.today = row({ revenue_ngn: 66500, cash_in_ngn: 66500, tx_count: 4, cogs_ngn: 40000, running_ngn: 22200 }); st.month = row({ revenue_ngn: 400000, cash_in_ngn: 380000, tx_count: 40 }); });

describe('the Today card', () => {
  it('two big numbers: what came in today and today\'s profit; money out and the "not your bank balance" note are one tap away', async () => {
    const h = await render();
    expect(h).toContain('Received today'); expect(h).toContain('₦66,500'); expect(h).toMatch(/Profit (so far )?today/);
    const fold = h.slice(h.indexOf('<details'), h.indexOf('</details>')); expect(fold).toContain('<summary'); expect(fold).toContain('More for today'); expect(fold).toContain('Money out'); expect(fold).toContain('not your bank or cash balance');
    const more = h.slice(h.indexOf('More for today')); expect(more).toContain('Money out'); expect(more).toContain('Money in minus money out'); expect(more).toContain('This is not your bank or cash balance.');
    expect(h.slice(0, h.indexOf('More for today'))).not.toContain('Money in minus money out');
  });
  it('never shows a guessed profit: with no cost prices the big number says "Not yet" and what to do', async () => {
    st.today = row({ revenue_ngn: 66500, cash_in_ngn: 66500, tx_count: 4, unpriced_revenue_ngn: 66500 });
    const h = await render(); const big = h.slice(h.indexOf('Received today'), h.indexOf('More for today'));
    expect(big).toContain('Not yet'); expect(big).toMatch(/Add what your goods cost|Set up your cost prices/);
  });
  it('on a day with nothing recorded it says so, with no numbers', async () => {
    st.today = row({}); const h = await render(); expect(h).toContain('Nothing logged yet today'); expect(h).not.toContain('Received today');
  });
});

describe('her own money comes first', () => {
  it('the Today card is above the "bring a shop owner" card, which is now at the end', async () => {
    const h = await render(); const today = h.indexOf('aria-label="Today"'), refer = h.indexOf('Earn cash');
    expect(today).toBeGreaterThan(-1); expect(refer).toBeGreaterThan(-1); expect(today).toBeLessThan(refer);
    expect(h.indexOf('Month to date')).toBeGreaterThan(refer);
  });
});

describe('dates as people say them', () => {
  const NOW = new Date('2026-12-24T10:00:00Z');                                      // 11:00 in Lagos
  it('Today, Yesterday, then the weekday and date; the year only when it is a different year', () => {
    expect(friendlyDay('2026-12-24T08:00:00Z', NOW)).toBe('Today');
    expect(friendlyDay('2026-12-23T23:30:00Z', NOW)).toBe('Today');                 // 23:30 UTC on the 23rd is already 00:30 on the 24th in Lagos
    expect(friendlyDay('2026-12-23T12:00:00Z', NOW)).toBe('Yesterday');
    expect(friendlyDay('2026-12-22T12:00:00Z', NOW)).toBe('Tue 22 Dec');
    expect(friendlyDay('2025-12-22T12:00:00Z', NOW)).toBe('Mon 22 Dec 2025');
  });
});
