/** Giving a milestone reward: once ever per milestone, added for real, thanked in the founder's name (now or held), never for a non-paying "free month". */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000',
    WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x', REDIS_URL: 'redis://localhost:6379',
  });
});
const h = vi.hoisted(() => ({ biz: null as Record<string, unknown> | null, claimed: new Set<string>(), videos: [] as number[], boosts: [] as number[], updates: [] as Record<string, unknown>[], sent: [] as string[], held: [] as string[], inWindow: true, failGrant: false, released: [] as string[] }));
vi.mock('../db/supabase.js', () => ({
  db: { from: () => { const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: h.biz, error: null }), update: (a: Record<string, unknown>) => { h.updates.push(a); return { eq: async () => ({ error: null }) }; } }; return q; } },
  claimOutbound: async (_b: string, kind: string) => { if (h.claimed.has(kind)) return false; h.claimed.add(kind); return true; },
  releaseOutbound: async (_b: string, kind: string) => { h.claimed.delete(kind); h.released.push(kind); },
  addVideoCredits: async (_b: string, n: number) => { if (h.failGrant) throw new Error('x'); h.videos.push(n); return n; },
  addBoostDays: async (_b: string, n: number) => { h.boosts.push(n); return ''; },
  isInServiceWindow: async () => h.inWindow,
}));
vi.mock('../services/whatsapp.js', () => ({ reply: () => { const l: string[] = []; const r: any = { text: (...x: string[]) => { l.push(...x); return r; }, send: async () => { h.sent.push(l.join('\n')); } }; return r; } }));
vi.mock('../flows/staffNotices.js', () => ({ holdForOwner: async (_b: string, t: string) => { h.held.push(t); return true; } }));
const { internalReward, rewardNote } = await import('../flows/appReward.js');

const KEY = 'internal-key-for-tests-1234567890', BID = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-12-26T12:00:00Z');
beforeEach(() => { h.biz = { id: BID, name: 'Ada Fabrics', owner_phone: '2348031234567', subscription_tier: 'trial', subscription_expires_at: null }; h.claimed = new Set(); h.videos = []; h.boosts = []; h.updates = []; h.sent = []; h.held = []; h.inWindow = true; h.failGrant = false; h.released = []; });

describe('giving a reward', () => {
  it('habit week: 2 videos added, thanked now on WhatsApp in the founder\'s name; a second tap gives nothing', async () => {
    expect(await internalReward(KEY, KEY, { business_id: BID, milestone: 'habit_week' }, NOW)).toEqual({ status: 200, body: { ok: true, given: '2 free videos', note: 'sent' } });
    expect(h.videos).toEqual([2]); expect(h.sent[0]).toContain('5 days of records in your first week, Ada Fabrics!'); expect(h.sent[0]).toContain('_Joy, Unbarmore_');
    expect((await internalReward(KEY, KEY, { business_id: BID, milestone: 'habit_week' }, NOW)).body).toEqual({ ok: false, reason: 'already_given' }); expect(h.videos).toEqual([2]);
  });
  it('money win: Boost for a free shop, videos otherwise; the amount is in the thank-you; outside the window it is held', async () => {
    h.biz!.subscription_tier = 'free_limited'; h.inWindow = false;
    expect((await internalReward(KEY, KEY, { business_id: BID, milestone: 'money_win', amount_ngn: 62000 }, NOW)).body).toEqual({ ok: true, given: '5 days of Boost', note: 'held' });
    expect(h.boosts).toEqual([5]); expect(h.sent).toHaveLength(0); expect(h.held[0]).toContain('You have collected ₦62,000 of old debts with Unbarmore');
  });
  it('3 months paid: a month added after the current end date; never for a shop that is not paying', async () => {
    h.biz!.subscription_tier = 'starter_5k'; h.biz!.subscription_expires_at = '2027-01-10T00:00:00Z';
    const r = await internalReward(KEY, KEY, { business_id: BID, milestone: 'loyal_3m' }, NOW);
    expect(r.body).toMatchObject({ ok: true, given: 'a free month' }); expect(h.updates[0]?.subscription_expires_at).toBe('2027-02-09T00:00:00.000Z');
    expect(h.sent[0]).toContain('Three months with us, Ada Fabrics. Thank you.'); expect(h.sent[0]).toContain('runs to *9 Feb 2027*');
    h.claimed = new Set(); h.biz!.subscription_tier = 'free_limited';
    expect((await internalReward(KEY, KEY, { business_id: BID, milestone: 'loyal_3m' }, NOW)).body).toEqual({ ok: false, reason: 'not_paying' });
  });
  it('if adding it fails, nothing is marked as given (it can be tried again) and nobody is thanked', async () => {
    h.failGrant = true;
    expect((await internalReward(KEY, KEY, { business_id: BID, milestone: 'habit_week' }, NOW)).body).toEqual({ ok: false, reason: 'failed' });
    expect(h.released).toEqual(['reward_habit_week']); expect(h.sent).toHaveLength(0);
  });
  it('a wrong key, a made-up milestone or an unknown shop: nothing', async () => {
    expect((await internalReward('wrong-key-wrong-key-wrong-key-1234', KEY, { business_id: BID, milestone: 'habit_week' }, NOW)).status).toBe(401);
    expect((await internalReward(KEY, KEY, { business_id: BID, milestone: 'cash' }, NOW)).status).toBe(400);
    h.biz = null; expect((await internalReward(KEY, KEY, { business_id: BID, milestone: 'habit_week' }, NOW)).status).toBe(404);
    expect(h.videos).toHaveLength(0);
  });
  it('the thank-you notes', () => {
    expect(rewardNote('money_win', 'Ada', '3 free videos', { amountNgn: 50000 })).toEqual(['🎉 *You have collected ₦50,000 of old debts with Unbarmore, Ada!*', 'That is money that was sitting with other people, now back in your hands.', 'As a thank-you, *3 free videos* are on your account.', '_Joy, Unbarmore_']);
  });
});
