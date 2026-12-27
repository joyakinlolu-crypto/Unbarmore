/** Milestone rewards: earned from real records with anti-faking rules, one per shop a month, each once ever, approved by the founder. */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const h = vi.hoisted(() => ({ admin: true, shop: { id: '11111111-1111-4111-8111-111111111111', name: 'Ada Fabrics' } as Record<string, unknown> | null, calls: [] as { path: string; body: unknown }[], bot: { status: 200, json: { ok: true, given: '2 free videos', note: 'sent' } as unknown }, audits: [] as unknown[][] }));
vi.mock('@/lib/admin', () => ({ requireAdmin: async () => { if (!h.admin) throw new Error('REDIRECT:/admin/login'); }, audit: async (...a: unknown[]) => { h.audits.push(a); }, endAdminSession: async () => undefined, endViewAs: async () => undefined, startViewAs: async () => undefined }));
vi.mock('@/lib/supabase', () => ({ db: { from: () => { const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: h.shop, error: null }) }; return q; } } }));
vi.mock('@/lib/botApi', () => ({ callBot: async (path: string, body: unknown) => { h.calls.push({ path, body }); return h.bot; } }));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('next/navigation', () => ({ redirect: (to: string) => { throw new Error(`REDIRECT:${to}`); } }));

import { habitWeekDays, loyalThreeMonths, moneyCollected, rewardsDue, type RewardFacts } from '@/lib/rewards';
import { giveReward } from '@/app/admin/(console)/actions';
import GiveReward from '@/components/GiveReward';

const ID = '11111111-1111-4111-8111-111111111111';
const NOW = Date.parse('2026-12-26T12:00:00Z');
const d = (days: number, h = 10) => new Date(NOW - days * 86_400_000 + (h - 12) * 3_600_000).toISOString();
beforeEach(() => { h.admin = true; h.shop = { id: ID, name: 'Ada Fabrics' }; h.calls = []; h.audits = []; h.bot = { status: 200, json: { ok: true, given: '2 free videos', note: 'sent' } }; });

describe('habit week: 5 of the first 7 days, with at least 2 entries a day', () => {
  it('counts days with 2+ entries inside the first 7 days only', () => {
    const joined = d(10, 6);
    const two = (n: number) => [d(10 - n, 9), d(10 - n, 15)];
    expect(habitWeekDays(joined, [...two(0), ...two(1), ...two(2), ...two(3), ...two(4)])).toBe(5);
    expect(habitWeekDays(joined, [...two(0), ...two(1), ...two(2), ...two(3), d(6, 9)])).toBe(4);        // one entry is not a day
    expect(habitWeekDays(joined, [...two(0), ...two(1), ...two(2), ...two(3), ...two(8)])).toBe(4);       // day 9 is after the first week
  });
});

describe('money win: old debts only', () => {
  it('a repayment 3+ days after the customer was recorded counts; one typed and "paid" straight away does not', () => {
    expect(moneyCollected([{ amount: 40000, at: d(1), customerCreatedAt: d(10) }, { amount: 20000, at: d(1), customerCreatedAt: d(1) }, { amount: 15000, at: d(2), customerCreatedAt: d(6) }])).toBe(55000);
    expect(moneyCollected([{ amount: 90000, at: d(1), customerCreatedAt: null }])).toBe(0);
  });
});

describe('loyal: 3 monthly payments in a row, the latest recent', () => {
  it('counts plan payments only (not Boost, not a yearly plan), each within 40 days of the last', () => {
    expect(loyalThreeMonths([{ amount: 10000, at: d(5) }, { amount: 10000, at: d(35) }, { amount: 10000, at: d(65) }], NOW)).toBe(true);
    expect(loyalThreeMonths([{ amount: 10000, at: d(5) }, { amount: 10000, at: d(35) }, { amount: 1000, at: d(40) }], NOW)).toBe(false);
    expect(loyalThreeMonths([{ amount: 10000, at: d(5) }, { amount: 10000, at: d(60) }, { amount: 10000, at: d(90) }], NOW)).toBe(false);
    expect(loyalThreeMonths([{ amount: 10000, at: d(50) }, { amount: 10000, at: d(80) }, { amount: 10000, at: d(110) }], NOW)).toBe(false);
    expect(loyalThreeMonths([{ amount: 100000, at: d(5) }, { amount: 10000, at: d(35) }, { amount: 10000, at: d(65) }], NOW)).toBe(false);
  });
});

describe('who is due', () => {
  const two = (base: number) => [0, 1, 2, 3, 4].flatMap((n) => [d(base - n, 9), d(base - n, 15)]);
  const shop = (over: Partial<RewardFacts> = {}): RewardFacts => ({ id: 's1', name: 'Ada', tier: 'trial', createdAt: d(10, 6), entryDates: two(10), repayments: [], payments: [], given: [], ...over });
  it('each milestone once ever; nobody gets two rewards in 30 days; the biggest milestone first; old shops do not get the habit-week reward', () => {
    expect(rewardsDue([shop()], NOW)).toEqual([{ id: 's1', name: 'Ada', tier: 'trial', milestone: 'habit_week', detail: 'recorded on 5 of their first 7 days', reward: '2 free videos' }]);
    expect(rewardsDue([shop({ given: [{ milestone: 'habit_week', at: d(40) }] })], NOW)).toEqual([]);
    expect(rewardsDue([shop({ given: [{ milestone: 'loyal_3m', at: d(10) }] })], NOW)).toEqual([]);
    const both = rewardsDue([shop({ repayments: [{ amount: 60000, at: d(1), customerCreatedAt: d(9) }] })], NOW);
    expect(both).toHaveLength(1); expect(both[0]).toMatchObject({ milestone: 'money_win', reward: '3 free videos', amountNgn: 60000 });
    expect(rewardsDue([shop({ tier: 'free_limited', repayments: [{ amount: 60000, at: d(1), customerCreatedAt: d(9) }] })], NOW)[0]?.reward).toBe('5 days of Boost');
    expect(rewardsDue([shop({ createdAt: d(45, 6), entryDates: two(45) })], NOW)).toEqual([]);
  });
});

describe('Give reward', () => {
  it('asks the bot with the shop and the milestone, and logs it so it is not offered again', async () => {
    const r = await giveReward(ID, 'money_win', 60000);
    expect(r).toEqual({ ok: true, given: '2 free videos', note: 'sent' });
    expect(h.calls).toEqual([{ path: '/internal/reward', body: { business_id: ID, milestone: 'money_win', amount_ngn: 60000 } }]);
    expect(h.audits[0]?.[0]).toBe('reward_given'); expect(h.audits[0]?.[2]).toMatchObject({ milestone: 'money_win' });
  });
  it('already given: logged too, so it disappears; a failure is not logged; not an admin or a made-up milestone: nothing', async () => {
    h.bot = { status: 409, json: { ok: false, reason: 'already_given' } }; await giveReward(ID, 'habit_week'); expect(h.audits).toHaveLength(1);
    h.audits = []; h.bot = { status: 502, json: { ok: false, reason: 'failed' } }; await giveReward(ID, 'habit_week'); expect(h.audits).toHaveLength(0);
    h.calls = []; expect((await giveReward(ID, 'cash_prize')).ok).toBe(false); expect(h.calls).toHaveLength(0);
    h.admin = false; await expect(giveReward(ID, 'habit_week')).rejects.toThrow('REDIRECT');
  });
  it('the button', () => { expect(renderToStaticMarkup(<GiveReward id={ID} milestone="habit_week" />)).toContain('🎁 Give reward'); });
});
