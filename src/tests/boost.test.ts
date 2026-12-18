import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});

import { BOOST_PACKS, PLANS, PRICES_NGN } from '../config/plans.js';
import { boostActive, withBoost, type Business } from '../db/supabase.js';
import { boostMenu } from '../flows/boost.js';
import { quotaReply } from '../flows/ledger.js';
import { FOUNDING, planMargin } from '../lib/pricing.js';

const biz = (over: Partial<Business>) => ({ id: 'b', name: 'Ada', subscription_tier: 'free_limited', boost_until: null, ...over }) as Business;
const actor = (b: Partial<Business>) => ({ phone: '2349000000401', isStaff: false, business: biz(b) }) as never;
const body = (r: unknown) => JSON.stringify(r);
const future = new Date(Date.now() + 2 * 86_400_000).toISOString(), past = new Date(Date.now() - 1000).toISOString();

describe('the new prices', () => {
  it('Starter ₦10,000 a month, Growth ₦25,000, yearly is 10 months', () => {
    expect([PRICES_NGN.starter_5k.monthly, PRICES_NGN.growth_15k.monthly]).toEqual([10_000, 25_000]);
    expect([PRICES_NGN.starter_5k.annual, PRICES_NGN.growth_15k.annual]).toEqual([100_000, 250_000]);
  });
  it('stay profitable even at ₦2,000 to the dollar, with every video used', () => {
    for (const rate of [1500, 2000, 2500]) {
      expect(planMargin('starter_5k', rate).keepWorst).toBeGreaterThan(6_500);
      expect(planMargin('growth_15k', rate).keepWorst).toBeGreaterThan(14_000);
    }
  });
  it('the founding price is a LOCK at the current Growth price, never a hidden discount and never below Starter', () => {
    expect(FOUNDING.GROWTH_NGN).toBe(PRICES_NGN.growth_15k.monthly);
    expect(FOUNDING.GROWTH_NGN).toBeGreaterThan(PRICES_NGN.starter_5k.monthly);
  });
});

describe('Boost: a small payment for a few days of more', () => {
  it('two packs: ₦1,000 and ₦2,000', () => {
    expect(BOOST_PACKS.BOOST1).toMatchObject({ days: 2, ngn: 1000 }); expect(BOOST_PACKS.BOOST2).toMatchObject({ days: 5, ngn: 2000 });
  });
  it('using a Boost all month always costs MORE than Starter, so subscribing is the better deal', () => {
    for (const p of Object.values(BOOST_PACKS)) expect((p.ngn / p.days) * 30).toBeGreaterThan(PRICES_NGN.starter_5k.monthly);
  });
  it('only a FREE shop with time left is boosted; the database tier is not changed', () => {
    expect(boostActive(biz({ boost_until: future }))).toBe(true);
    expect(boostActive(biz({ boost_until: past }))).toBe(false);
    expect(boostActive(biz({ boost_until: null }))).toBe(false);
    expect(boostActive(biz({ subscription_tier: 'starter_5k', boost_until: future }))).toBe(false);
    expect(boostActive(biz({ subscription_tier: 'trial', boost_until: future }))).toBe(false);
    expect(withBoost(biz({ boost_until: future })).subscription_tier).toBe('boost');
    expect(withBoost(biz({ boost_until: past })).subscription_tier).toBe('free_limited');
  });
  it('a boosted shop gets the everyday features but not included videos or paid outbound messages', () => {
    const p = PLANS.boost;
    expect([p.voiceNotes, p.chaseDebtors, p.marketingCalendar, p.inflationShield]).toEqual([true, -1, true, true]);
    expect(p.tx_logged_this_month).toBeGreaterThan(PLANS.free_limited.tx_logged_this_month);
    expect(p.videos_used_this_month).toBe(0);                 // videos stay pay-as-you-go
    expect(p.outboundCeoTemplate).toBe(false);                // no paid Meta templates for a pass
    expect(p.flyers).toBeGreaterThan(PLANS.free_limited.flyers);   // more than free, still a limit
  });
  it('a free shop that hits a limit is offered the two Boost packs and the plans', () => {
    const t = body(quotaReply(actor({}), 'tx_logged_this_month'));
    expect(t).toContain('BOOST1'); expect(t).toContain('BOOST2'); expect(t).toContain('PLANS');
  });
  it('a paid shop is not offered a Boost', () => {
    const t = body(quotaReply(actor({ subscription_tier: 'starter_5k' }), 'tx_logged_this_month'));
    expect(t).not.toContain('BOOST1'); expect(t).toContain('PLANS');
  });
  it('the menu explains the offer to a free shop, shows the end time when running, and declines politely to paid shops', () => {
    expect(body(boostMenu(actor({})))).toMatch(/2 days · ₦1,000/);
    expect(body(boostMenu(actor({ subscription_tier: 'boost', boost_until: future } as never)))).toMatch(/Your Boost is on until/);
    expect(body(boostMenu(actor({ subscription_tier: 'growth_15k' })))).toMatch(/paid plan/);
    expect(body(boostMenu(actor({ subscription_tier: 'trial' })))).toMatch(/free trial already includes everything/);
  });
});
