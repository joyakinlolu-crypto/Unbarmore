import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
vi.mock('@supabase/supabase-js', async () => { const { mem } = await import('./helpers/memDbSingleton.js'); return { createClient: () => mem }; });
vi.mock('ioredis', () => ({ Redis: class { on() { return this; } } }));
vi.mock('bullmq', () => ({ Queue: class { add = vi.fn(); upsertJobScheduler = vi.fn(); }, Worker: class { on() { return this; } }, DelayedError: class extends Error {} }));

import { mem } from './helpers/memDbSingleton.js';
import { fitGroup, fitShops, fitText, summariseFit, readFit } from '../outreach/fit.js';
import { parseOperatorCommand } from '../outreach/commands.js';
import { maybeOperatorCommand } from '../outreach/jobs.js';

describe('what kind of shop is it', () => {
  it('reads what the owner said, or the search and Maps category that found an outreach shop', () => {
    expect(fitGroup('Ankara and lace')).toBe('fashion and tailoring'); expect(fitGroup(null, 'fashion designers in Bodija Ibadan', 'Tailor')).toBe('fashion and tailoring');
    expect(fitGroup('pharmacy and drugs')).toBe('pharmacy and health'); expect(fitGroup(null, 'pharmacies in Ikeja', null)).toBe('pharmacy and health');
    expect(fitGroup('provision store')).toBe('provisions and supermarket'); expect(fitGroup('phone accessories')).toBe('phones and electronics'); expect(fitGroup('braiding and makeup')).toBe('beauty and cosmetics');
    expect(fitGroup('cement and roofing sheets')).toBe('building and hardware'); expect(fitGroup('cakes and small chops')).toBe('food and catering'); expect(fitGroup('pure water distribution')).toBe('water, gas and distribution');
    expect(fitGroup('radio air time')).toBe('other'); expect(fitGroup(null, undefined)).toBe('not known');
  });
  it('a phone STORE is a phone shop, not a provision store (the more specific kind wins)', () => { expect(fitGroup(null, 'phone stores in Yaba', 'Store')).toBe('phones and electronics'); });
});

describe('what shops actually do', () => {
  const day = 86_400_000, T0 = new Date('2026-12-01T10:00:00Z').getTime();
  const iso = (ms: number) => new Date(ms).toISOString();
  it('counts entries in the first 7 days, on how many different days, and who ever logged', () => {
    const rows = [{ id: 'a', created_at: iso(T0), group: 'g', paid: false }, { id: 'b', created_at: iso(T0), group: 'g', paid: true }, { id: 'c', created_at: iso(T0), group: 'g', paid: false }];
    const txs = [
      { business_id: 'a', created_at: iso(T0 + 1000) }, { business_id: 'a', created_at: iso(T0 + 2000) }, { business_id: 'a', created_at: iso(T0 + 1 * day) }, { business_id: 'a', created_at: iso(T0 + 2 * day) },
      { business_id: 'b', created_at: iso(T0 + 10 * day) },                                      // logged, but only after the first week
      { business_id: 'x', created_at: iso(T0) },                                                // another shop
    ];
    const s = fitShops(rows, txs);
    expect(s[0]).toMatchObject({ loggedEver: true, entriesWeek1: 4, activeDaysWeek1: 3 });
    expect(s[1]).toMatchObject({ loggedEver: true, entriesWeek1: 0, activeDaysWeek1: 0, paid: true });
    expect(s[2]).toMatchObject({ loggedEver: false, entriesWeek1: 0 });
  });
  it('ranks kinds of shop by the shops that formed a habit ("steady"), then by those that logged', () => {
    const shop = (group: string, over: Partial<ReturnType<typeof fitShops>[number]> = {}) => ({ group, paid: false, entriesWeek1: 0, activeDaysWeek1: 0, loggedEver: false, ...over });
    const lines = summariseFit([shop('tailors', { loggedEver: true, entriesWeek1: 2, activeDaysWeek1: 1 }), shop('tailors'), shop('pharmacy', { loggedEver: true, entriesWeek1: 20, activeDaysWeek1: 5 }), shop('pharmacy', { loggedEver: true, entriesWeek1: 10, activeDaysWeek1: 3, paid: true }), shop('pharmacy')]);
    expect(lines.map((l) => l.group)).toEqual(['pharmacy', 'tailors']);
    expect(lines[0]).toEqual({ group: 'pharmacy', shops: 3, logged: 2, avgEntries: 15, steady: 2, paying: 1 });
    expect(lines[1]).toEqual({ group: 'tailors', shops: 2, logged: 1, avgEntries: 2, steady: 0, paying: 0 });
  });
  it('says plainly what it shows, warns that small groups prove little, and handles no shops', () => {
    const t = fitText(summariseFit([{ group: 'pharmacy', paid: false, entriesWeek1: 6, activeDaysWeek1: 3, loggedEver: true }]), 1);
    expect(t).toContain('pharmacy*: 1 shop · 1 logged (100%) · 6 entries in week 1 on average · 1 used it on 3+ days · 0 paying'); expect(t).toContain('10 or more shops');
    expect(fitText([], 0)).toContain('no shops yet');
  });
});

describe('the FIT command', () => {
  beforeEach(() => { mem.reset(); });
  const ENV = { OUTREACH_ENABLED: 'true', OUTREACH_OPERATOR_PHONE: '2348090000001', OUTREACH_LINK_BASE: 'https://bot.mybiz.ng', WHATSAPP_DISPLAY_NUMBER: '2348000000000', ACENOOK_OUTREACH_ENABLED: 'true', ACENOOK_OPERATOR_PHONE: '2348122646008' };
  const created = new Date(Date.now() - 3 * 86_400_000).toISOString();
  const entry = (b: string, minutesAgo: number) => ({ id: `t${Math.random()}`, business_id: b, status: 'confirmed', created_at: new Date(Date.now() - minutesAgo * 60_000).toISOString() });
  it('is understood only as the single word', () => { expect(parseOperatorCommand('FIT')).toEqual({ t: 'fit' }); for (const t of ['fit 3', 'my fit']) expect(parseOperatorCommand(t), t).toBeNull(); });
  it('groups real shops (outreach shops by the search and category that found them), counts only CONFIRMED entries, skips fake test numbers', async () => {
    mem.tables.businesses = [
      { id: '1', owner_phone: '2348030000001', created_at: created, about_business: 'Ankara and lace', subscription_tier: 'free_limited' },
      { id: '2', owner_phone: '2348030000002', created_at: created, about_business: null, subscription_tier: 'starter_5k' },
      { id: '3', owner_phone: '2349000000555', created_at: created, about_business: 'pharmacy', subscription_tier: 'free_limited' },
    ];
    mem.tables.outreach_leads = [{ id: 'l1', converted_business_id: '2', status: 'converted', search_query: 'pharmacies in Ibadan', category: 'Pharmacy', campaign: 'unbarmore' }];
    mem.tables.transactions = [entry('2', 2000), entry('2', 1500), entry('2', 30), { ...entry('1', 20), status: 'pending_confirm' }];
    const r = await readFit();
    expect(r.total).toBe(2);
    expect(r.lines.find((l) => l.group === 'pharmacy and health')).toMatchObject({ shops: 1, logged: 1, paying: 1 });
    expect(r.lines.find((l) => l.group === 'fashion and tailoring')).toMatchObject({ shops: 1, logged: 0 });
  });
  it('answers from the Unbarmore number, tells the Acenook number it is about Unbarmore, and is silent for anyone else', async () => {
    mem.tables.businesses = [{ id: '1', owner_phone: '2348030000001', created_at: created, about_business: 'phone accessories', subscription_tier: 'free_limited' }];
    expect(await maybeOperatorCommand('2348090000001', 'FIT', ENV, async () => undefined)).toContain('phones and electronics');
    expect(await maybeOperatorCommand('2348122646008', 'FIT', ENV, async () => undefined)).toContain('about Unbarmore shops');
    expect(await maybeOperatorCommand('2348031234567', 'FIT', ENV, async () => undefined)).toBeNull();
  });
  it('still answers if the shop table cannot be read', async () => {
    mem.failTables.add('businesses');
    expect(await maybeOperatorCommand('2348090000001', 'FIT', ENV, async () => undefined)).toMatch(/no shops yet|could not read/);
  });
});

describe('electricians, plumbers and contractors are order-based (jobs, deposits, balances)', () => {
  it('the people who do the job get the orders question; the shops that sell the materials keep the retail one', async () => {
    const { isOrderBased } = await import('../outreach/segments.js');
    const { questionKind } = await import('../outreach/scripts.js');
    for (const q of ['electricians in Ibadan', 'plumbers in Ikeja', 'building contractors in Ibadan', 'carpenters in Lagos', 'welders in Ibadan', 'painters in Lekki', 'aluminium fabricators in Ibadan', 'interior designers in Lagos']) {
      expect(fitGroup(null, q, null), q).toBe('artisans and contractors'); expect(isOrderBased(q), q).toBe(true); expect(questionKind({ search_query: q, category: null }), q).toBe('orders');
    }
    expect(fitGroup(null, 'Electrician', 'Electrician')).toBe('artisans and contractors');
    for (const q of ['building materials shops in Ibadan', 'electrical stores in Ibadan', 'plumbing materials in Ibadan', 'cement dealers in Ibadan', 'paint shops in Ibadan']) {
      expect(fitGroup(null, q, null), q).toBe('building and hardware'); expect(questionKind({ search_query: q, category: null }), q).toBe('retail');
    }
    // a trade word AND a shop word: it sells to the trade, so it is a shop (retail question), not an artisan
    for (const q of ['builders market in Ibadan', 'electrician tools store in Ibadan', 'plumbing service and supplies in Ibadan']) {
      expect(fitGroup(null, q, null), q).not.toBe('artisans and contractors'); expect(questionKind({ search_query: q, category: null }), q).toBe('retail');
    }
  });
});

