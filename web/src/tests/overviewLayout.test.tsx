/** Home answers "how is today going?" first, puts the everyday actions one tap away, shows the last entries, and keeps inviting other shops for the end. */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.JWT_SECRET = 'x'.repeat(40); process.env.SUPABASE_URL = 'http://x.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'x'; });
vi.mock('server-only', () => ({}));
const st = vi.hoisted(() => ({ today: {} as Record<string, string>, customers: [] as unknown[], transactions: [] as unknown[], readOnly: false }));
vi.mock('@/lib/auth', () => ({ requireSession: async () => ({ readOnly: st.readOnly, business: { id: 'b1', name: 'AsoEwa Fabrics', created_at: '2026-01-01T00:00:00Z', referral_code: 'UNBAR-ASO1', referral_wallet_ngn: 0, videos_used_this_month: 0, subscription_tier: 'starter_5k' } }) }));
vi.mock('@/lib/whatsapp', () => ({ botNumber: () => '2348000000000' }));
vi.mock('@/lib/referredShops', () => ({ loadReferralCard: async () => ({ brought: 1, paid: 1, earned: 3000 }) }));
vi.mock('@/lib/progress', () => ({ onboardingSteps: async () => [] }));
vi.mock('next/navigation', () => ({ usePathname: () => '/dashboard', redirect: () => { throw new Error('redirect'); } }));
vi.mock('@/lib/supabase', () => {
  const q = (t: string): any => new Proxy({}, { get: (_x, p: string) => (p === 'then' ? (res: any) => res({ data: t === 'customers' ? st.customers : t === 'transactions' ? st.transactions : [], error: null }) : () => q(t)) });
  return { db: { from: (t: string) => q(t), rpc: async () => ({ data: [st.today], error: null }) } };
});

import Home from '@/app/(app)/dashboard/page';
import { friendlyDay } from '@/lib/format';

const render = async () => renderToStaticMarkup(await Home());
const row = (o: Record<string, number>) => Object.fromEntries(Object.entries({ revenue_ngn: 0, cash_in_ngn: 0, tx_count: 0, cogs_ngn: 0, expenses_ngn: 0, restock_ngn: 0, unpriced_revenue_ngn: 0, ...o }).map(([k, v]) => [k, String(v)]));
const now = new Date().toISOString();
beforeEach(() => {
  st.readOnly = false;
  st.today = row({ revenue_ngn: 185000, cash_in_ngn: 185000, tx_count: 4, cogs_ngn: 100000, expenses_ngn: 18000 });
  st.customers = [{ outstanding_debt_ngn: '30000' }, { outstanding_debt_ngn: '15000' }];
  st.transactions = [{ id: 't1', tx_type: 'sale', description: 'Bulk rice (2 bags)', total_amount_ngn: '140000', transaction_date: now }, { id: 't2', tx_type: 'expense', description: 'Delivery bike', total_amount_ngn: '4500', transaction_date: now }];
});

describe('the Today card', () => {
  it("today's sales big, then profit and money out; every amount can be hidden by the eye", async () => {
    const h = await render(); const card = h.slice(h.indexOf('aria-label="Today"'), h.indexOf('aria-label="Quick actions"'));
    expect(card).toContain('Today&#x27;s sales'); expect(card).toContain('₦185,000'); expect(card).toMatch(/Profit (so far )?today/); expect(card).toContain('Money out'); expect(card).toContain('₦18,000');
    expect(card).toContain('aria-label="Hide amounts"'); expect((card.match(/class="amt-show"/g) ?? []).length).toBe((card.match(/class="amt-hide"/g) ?? []).length);
    expect(card).not.toContain('received');                                                   // everything was paid: no second figure
  });
  it('when not all was paid, it also says how much came in', async () => {
    st.today = row({ revenue_ngn: 185000, cash_in_ngn: 120000, tx_count: 4, cogs_ngn: 100000, expenses_ngn: 18000 }); expect(await render()).toContain('received');
  });
  it('never a guessed profit: with no cost prices it says "Not yet" and what to do', async () => {
    st.today = row({ revenue_ngn: 66500, cash_in_ngn: 66500, tx_count: 4, unpriced_revenue_ngn: 66500 }); const h = await render();
    expect(h).toContain('Not yet'); expect(h).toMatch(/Add what your goods cost|Set up your cost prices/);
  });
  it('the owed strip shows the total and opens Who owes me; no strip when nobody owes', async () => {
    let h = await render(); expect(h).toContain('href="/ledger?tab=debtors"'); expect(h).toContain('₦45,000'); expect(h).toContain('Customers owing you'); expect(h).toContain('See everyone who owes you');
    st.customers = []; h = await render(); expect(h).not.toContain('Customers owing you');
  });
  it('a day with nothing recorded says so and points to the + button', async () => { st.today = row({}); const h = await render(); expect(h).toContain('Nothing logged yet today. Sold something? A quick voice note is enough.'); expect(h).not.toContain('Money out'); });
});

describe('quick actions and recent activity', () => {
  it('eight tiles: sale and expense open the form on that kind; Close the day is the WhatsApp CLOSE', async () => {
    const h = await render(); const grid = h.slice(h.indexOf('aria-label="Quick actions"'), h.indexOf('aria-label="Recent activity"'));
    for (const [label, href] of [['New sale', '/entry?type=sale'], ['Expense', '/entry?type=expense'], ['Invoices', '/invoices'], ['Who owes me', '/ledger?tab=debtors'], ['Customers', '/ledger?tab=customers'], ['Stock', '/stock'], ['Ask advisor', '/advisor']])
      { expect(grid, label).toContain(`href="${href}"`); expect(grid, label).toContain(label); }
    expect(grid).toContain('Close the day'); expect(grid).toContain('wa.me/2348000000000?text=CLOSE');
  });
  it("the admin's read-only view has no recording tiles", async () => { st.readOnly = true; const h = await render(); expect(h).not.toContain('/entry?type=sale'); expect(h).toContain('href="/invoices"'); });
  it('never more than the five newest entries', async () => {
    st.transactions = Array.from({ length: 9 }, (_, i) => ({ id: `t${i}`, tx_type: 'sale', description: `Item ${i}`, total_amount_ngn: '1000', transaction_date: now }));
    const h = await render(); expect((h.match(/Item \d/g) ?? []).length).toBe(5);
  });
  it('the referral is a small banner at the end, with the referral card\'s own words, that shares on WhatsApp and opens the Refer page', async () => {
    const h = await render(); const r = h.slice(h.indexOf('aria-label="Refer and earn"')); expect(r).toContain('Earn cash: bring a shop owner'); expect(r).toMatch(/You have brought <b>1 shop<\/b>: <b>1<\/b> paid\. Earned so far: <b>₦3,000<\/b>\./); expect(r).toContain('Share on WhatsApp'); expect(r).toContain('See who joined'); expect(r).toContain('href="/referrals"'); expect(r).toContain('wa.me/?text=');
  });
  it('the last entries: sales plus, expenses minus, with a friendly day and a link to the whole ledger', async () => {
    const h = await render(); const list = h.slice(h.indexOf('aria-label="Recent activity"'));
    expect(list).toContain('Bulk rice (2 bags)'); expect(list).toContain('Sale · Today'); expect(list).toMatch(/\+<span class="amt-show">₦140,000/); expect(list).toMatch(/−<span class="amt-show">₦4,500/); expect(list).toContain('href="/ledger"');
    st.transactions = []; expect(await render()).toContain('Your entries will show here');
  });
});

describe('order on the page', () => {
  it('Today first, then quick actions, then recent activity, then This month, and the referral card last', async () => {
    const h = await render(); const at = (x: string) => h.indexOf(x);
    expect(at('aria-label="Today"')).toBeLessThan(at('aria-label="Quick actions"')); expect(at('aria-label="Quick actions"')).toBeLessThan(at('aria-label="Recent activity"'));
    expect(at('aria-label="Recent activity"')).toBeLessThan(at('href="/month"')); expect(at('href="/month"')).toBeLessThan(at('Earn cash'));
  });
});

describe('dates as people say them', () => {
  const NOW = new Date('2026-12-24T10:00:00Z');
  it('Today, Yesterday, then the weekday and date; the year only when it is a different year', () => {
    expect(friendlyDay('2026-12-24T08:00:00Z', NOW)).toBe('Today'); expect(friendlyDay('2026-12-23T23:30:00Z', NOW)).toBe('Today');
    expect(friendlyDay('2026-12-23T12:00:00Z', NOW)).toBe('Yesterday'); expect(friendlyDay('2026-12-22T12:00:00Z', NOW)).toBe('Tue 22 Dec'); expect(friendlyDay('2025-12-22T12:00:00Z', NOW)).toBe('Mon 22 Dec 2025');
  });
});
