import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});

import { PLANS } from '../config/plans.js';
import { isGreeting } from '../lib/greeting.js';
import { extractSource, sourceLink, summariseSources, SOURCE_SUGGESTIONS } from '../lib/source.js';
import { linksReply } from '../flows/sources.js';

describe('signup source tags', () => {
  it('reads the tag from a tagged first message', () => {
    expect(extractSource('Hi #fb')).toBe('fb');
    expect(extractSource('hello #GROUP')).toBe('group');
    expect(extractSource('Hi #fb-june')).toBe('fb-june');
    expect(extractSource('Hi')).toBeNull();
    expect(extractSource('Hi #')).toBeNull();
    expect(extractSource('Hi #x')).toBeNull();           // one letter is not a tag
  });
  it('builds a chat link that opens with the tag already typed', () => {
    expect(sourceLink('2348000000000', 'fb')).toBe('https://wa.me/2348000000000?text=Hi%20%23fb');
    expect(sourceLink('+234 800 000 0000', 'fb')).toMatch(/wa\.me\/2348000000000/);
  });
  it('a tagged hello is still a greeting, and its tag survives the round trip', () => {
    expect(isGreeting('Hi #fb')).toBe(true);
    expect(isGreeting('Hi #fb I sold 2 lace')).toBe(false);
    expect(extractSource(decodeURIComponent(sourceLink('2348000000000', 'group').split('text=')[1]!))).toBe('group');
  });
  it('counts signups, active and paying shops by channel; untagged is referral or direct', () => {
    const s = summariseSources([
      { source: 'fb', referred: false, paid: false, active: true },
      { source: 'fb', referred: false, paid: true, active: true },
      { source: 'fb', referred: false, paid: false, active: false },
      { source: 'group', referred: false, paid: false, active: false },
      { source: null, referred: true, paid: false, active: true },
      { source: null, referred: false, paid: false, active: false },
    ]);
    expect(s[0]).toEqual({ source: 'fb', signups: 3, active: 2, paid: 1 });
    expect(s.map((x) => x.source).sort()).toEqual(['direct', 'fb', 'group', 'referral']);
    expect(s.find((x) => x.source === 'referral')).toMatchObject({ signups: 1, active: 1 });
  });
  it('LINKS shows one link for every suggested channel', () => {
    const t = JSON.stringify(linksReply('2349000000401'));
    for (const c of SOURCE_SUGGESTIONS) expect(t).toContain(`%23${c.tag}`);
  });
});

describe('trial and free limits that let the habit form', () => {
  it('the 14-day trial never stops logging', () => expect(PLANS.trial.tx_logged_this_month).toBe(-1));
  it('the free plan logs 60 a month, not 20', () => expect(PLANS.free_limited.tx_logged_this_month).toBe(60));
  it('only the free plan limits CHASE, to the 3 biggest debts', () => {
    expect(PLANS.free_limited.chaseDebtors).toBe(3);
    expect([PLANS.trial, PLANS.starter_5k, PLANS.growth_15k].every((p) => p.chaseDebtors === -1)).toBe(true);
  });
  it('videos stay the exciting limit: 2 on trial, 1 free', () => expect([PLANS.trial.videos_used_this_month, PLANS.free_limited.videos_used_this_month]).toEqual([2, 1]));
});

import { hasUnnamedSale } from '../flows/ledger.js';
describe('nudge to name the buyer, so customers can be won back', () => {
  it('only a sale with no customer counts', () => {
    expect(hasUnnamedSale([{ tx_type: 'sale', customer_id: null }])).toBe(true);
    expect(hasUnnamedSale([{ tx_type: 'sale', customer_id: 'c1' }])).toBe(false);
    expect(hasUnnamedSale([{ tx_type: 'expense', customer_id: null }, { tx_type: 'restock', customer_id: null }])).toBe(false);
    expect(hasUnnamedSale([{ tx_type: 'sale', customer_id: 'c1' }, { tx_type: 'sale', customer_id: null }])).toBe(true);
    expect(hasUnnamedSale([])).toBe(false);
  });
});
