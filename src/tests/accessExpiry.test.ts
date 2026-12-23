/** The safety net under the hourly downgrade job: an expired trial or paid plan is the free plan right now, on every path a shop is loaded. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
vi.mock('@supabase/supabase-js', async () => { const { mem } = await import('./helpers/memDbSingleton.js'); return { createClient: () => mem }; });

import { mem } from './helpers/memDbSingleton.js';
import { EXPIRY_SLACK_MS, PAID_GRACE_MS, getBusiness, resolveActor, resolveAppActor, resolveOwnerActor, withAccess, withExpiry } from '../db/supabase.js';
import { PLANS } from '../config/plans.js';

const NOW = Date.parse('2026-12-23T10:00:00Z'), H = 3_600_000, D = 86_400_000;
const iso = (offset: number) => new Date(NOW + offset).toISOString();
const biz = (o: Record<string, unknown>) => ({ subscription_tier: 'trial', trial_ends_at: iso(3 * D), subscription_expires_at: null, boost_until: null, ...o }) as never;
const tierOf = (o: Record<string, unknown>) => (withExpiry(biz(o), NOW) as { subscription_tier: string }).subscription_tier;

describe('a plan that has run out is the free plan right now', () => {
  it('a trial that ended more than an hour ago is free; one that ended 30 minutes ago still gets the job\'s hour of slack; one still running is untouched', () => {
    expect(tierOf({ trial_ends_at: iso(-2 * H) })).toBe('free_limited'); expect(tierOf({ trial_ends_at: iso(-30 * 60_000) })).toBe('trial'); expect(tierOf({ trial_ends_at: iso(2 * D) })).toBe('trial');
    expect(EXPIRY_SLACK_MS).toBe(H);
  });
  it('a paid plan is kept for its 3 grace days after the end, then (plus the hour) it is free; every paid plan the same', () => {
    for (const t of ['lite', 'starter_5k', 'growth_15k']) {
      expect(tierOf({ subscription_tier: t, subscription_expires_at: iso(5 * D) }), t).toBe(t); expect(tierOf({ subscription_tier: t, subscription_expires_at: iso(-2 * D) }), t).toBe(t);
      expect(tierOf({ subscription_tier: t, subscription_expires_at: iso(-3 * D - 30 * 60_000) }), t).toBe(t); expect(tierOf({ subscription_tier: t, subscription_expires_at: iso(-3 * D - 2 * H) }), t).toBe('free_limited');
    }
    expect(PAID_GRACE_MS).toBe(3 * D);
  });
  it('left alone: the free plan, a plan with no end date (an admin grant without one), unknown tiers, and a trial with no date', () => {
    expect(tierOf({ subscription_tier: 'free_limited', trial_ends_at: iso(-10 * D) })).toBe('free_limited'); expect(tierOf({ subscription_tier: 'starter_5k', subscription_expires_at: null })).toBe('starter_5k');
    expect(tierOf({ subscription_tier: 'platinum', subscription_expires_at: iso(-30 * D) })).toBe('platinum'); expect(tierOf({ trial_ends_at: null })).toBe('trial');
  });
  it('never touches anything but the tier, and hands back the same object when nothing changes', () => {
    const b = biz({ trial_ends_at: iso(-3 * D), name: 'Ada' }); const out = withExpiry(b, NOW) as unknown as Record<string, unknown>; expect(out.name).toBe('Ada'); expect(out.trial_ends_at).toBe((b as unknown as Record<string, unknown>).trial_ends_at);
    const ok = biz({}); expect(withExpiry(ok, NOW)).toBe(ok);
  });
  it('an expired shop with a live Boost pass is a Boost shop (free limits plus the pass), not a paid one', () => {
    expect((withAccess(biz({ subscription_tier: 'free_limited', boost_until: iso(2 * D) }), NOW) as { subscription_tier: string }).subscription_tier).toBe('boost');
    expect((withAccess(biz({ trial_ends_at: iso(-2 * D), boost_until: iso(2 * D) }), NOW) as { subscription_tier: string }).subscription_tier).toBe('boost');
  });
  it('so an expired Growth or Starter shop has the free plan\'s limits, whatever the downgrade job has or has not done', () => {
    const free = PLANS[tierOf({ subscription_tier: 'growth_15k', subscription_expires_at: iso(-10 * D) }) as 'free_limited'];
    expect(free).toBe(PLANS.free_limited); expect(free.maxStaff).toBe(0); expect(free.videos_used_this_month).toBeLessThan(PLANS.growth_15k.videos_used_this_month); expect(free.sheetsSync).toBe(false);
  });
});

describe('on every path the bot loads a shop', () => {
  const OWNER = '2348000000001', STAFF = '2348000000002';
  const seed = (b: Record<string, unknown>, staff = false) => {
    mem.reset();
    mem.tables.businesses = [{ id: 'b1', name: 'Ada Fabrics', owner_phone: OWNER, boost_until: null, ...b }];
    mem.tables.business_users = [{ id: 'u1', business_id: 'b1', phone_number: OWNER, full_name: 'Ada', role: 'owner', is_active: true, businesses: mem.tables.businesses![0] },
      ...(staff ? [{ id: 'u2', business_id: 'b1', phone_number: STAFF, full_name: 'Ngozi', role: 'staff', is_active: true, businesses: mem.tables.businesses![0] }] : [])];
  };
  beforeEach(() => mem.reset());
  it('a WhatsApp message from an owner whose trial ended days ago is handled on the free plan', async () => {
    seed({ subscription_tier: 'trial', trial_ends_at: new Date(Date.now() - 5 * D).toISOString(), subscription_expires_at: null });
    expect((await resolveActor(OWNER))!.business.subscription_tier).toBe('free_limited');
    expect((await resolveOwnerActor('b1', 'u1'))!.business.subscription_tier).toBe('free_limited');
    expect((await resolveAppActor('b1', 'u1'))!.business.subscription_tier).toBe('free_limited');          // the website's actor (entries, invoices, rooms)
    expect((await getBusiness('b1')).subscription_tier).toBe('free_limited');
  });
  it('a shop still inside its trial or its paid time is untouched', async () => {
    seed({ subscription_tier: 'trial', trial_ends_at: new Date(Date.now() + 5 * D).toISOString() }); expect((await resolveActor(OWNER))!.business.subscription_tier).toBe('trial');
    seed({ subscription_tier: 'starter_5k', subscription_expires_at: new Date(Date.now() + 5 * D).toISOString(), trial_ends_at: new Date(Date.now() - 30 * D).toISOString() }); expect((await resolveActor(OWNER))!.business.subscription_tier).toBe('starter_5k');
  });
  it('a staff number of a Growth shop whose plan ran out more than 3 days ago is refused (staff belong to Growth only), exactly as after the real downgrade', async () => {
    seed({ subscription_tier: 'growth_15k', subscription_expires_at: new Date(Date.now() - 6 * D).toISOString(), trial_ends_at: new Date(Date.now() - 30 * D).toISOString() }, true);
    expect(await resolveActor(STAFF)).toBeNull(); expect((await resolveActor(OWNER))!.business.subscription_tier).toBe('free_limited');
    expect(await resolveAppActor('b1', 'u2')).toBeNull();                                                      // and a staff member in the website's actor path too
    seed({ subscription_tier: 'growth_15k', subscription_expires_at: new Date(Date.now() + 6 * D).toISOString(), trial_ends_at: new Date(Date.now() - 30 * D).toISOString() }, true); expect(await resolveActor(STAFF)).not.toBeNull(); expect(await resolveAppActor('b1', 'u2')).not.toBeNull();
  });
  it('the website\'s copy of the rule gives the same answer on every case', async () => {
    const web = await import('../../web/src/lib/effectiveTier.ts' as string) as { withExpiry: typeof withExpiry; EXPIRY_SLACK_MS: number; PAID_GRACE_MS: number };
    expect([web.EXPIRY_SLACK_MS, web.PAID_GRACE_MS]).toEqual([EXPIRY_SLACK_MS, PAID_GRACE_MS]);
    const cases = [{ trial_ends_at: iso(-2 * H) }, { trial_ends_at: iso(-30 * 60_000) }, { trial_ends_at: iso(2 * D) }, { subscription_tier: 'lite', subscription_expires_at: iso(-3 * D - 2 * H) }, { subscription_tier: 'growth_15k', subscription_expires_at: iso(-3 * D - 30 * 60_000) },
      { subscription_tier: 'starter_5k', subscription_expires_at: null }, { subscription_tier: 'free_limited', trial_ends_at: iso(-9 * D) }, { subscription_tier: 'platinum', subscription_expires_at: iso(-9 * D) }];
    for (const c of cases) expect((web.withExpiry(biz(c) as never, NOW) as { subscription_tier: string }).subscription_tier, JSON.stringify(c)).toBe(tierOf(c));
  });
});
