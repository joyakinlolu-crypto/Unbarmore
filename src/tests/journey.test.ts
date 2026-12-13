import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
vi.mock('@supabase/supabase-js', async () => { const { mem } = await import('./helpers/memDbSingleton.js'); return { createClient: () => mem }; });
vi.mock('ioredis', () => ({ Redis: class { on() { return this; } } }));
vi.mock('bullmq', () => ({ Queue: class { add = vi.fn(); upsertJobScheduler = vi.fn(); }, Worker: class { on() { return this; } }, DelayedError: class extends Error {} }));

import { mem } from './helpers/memDbSingleton.js';
import { journeyConfig, journeyText, readShops, summariseJourney, type ShopRow } from '../outreach/journey.js';
import { loadAcenookConfig, loadOutreachConfig } from '../outreach/config.js';
import { parseOperatorCommand, runOperatorCommand } from '../outreach/commands.js';
import { maybeOperatorCommand } from '../outreach/jobs.js';
import { supabaseRepo } from '../outreach/repo.js';

const START = '2026-12-14T00:00:00+01:00';
const cfg = journeyConfig({});
const day = 86_400_000;
const startMs = new Date(START).getTime();
const NOW = new Date(startMs + 9 * day + 12 * 3_600_000);                        // day 10, midday
const shop = (daysAfterStart: number, over: Partial<ShopRow> = {}): ShopRow => ({ created_at: new Date(startMs + daysAfterStart * day + 3_600_000).toISOString(), source: null, referred: false, paid: false, logged: false, ...over });

describe('the settings', () => {
  it('default to a 30 day challenge from 14 December, a 100-shop goal and a 1,000 road; the founder can change each', () => {
    expect(cfg).toMatchObject({ startIso: new Date(START).toISOString(), startLabel: '14 Dec', days: 30, sprintGoal: 100, goal: 1000, noAds: false });
    expect(journeyConfig({ JOURNEY_START_DATE: '2027-01-05', JOURNEY_DAYS: '60', JOURNEY_SPRINT_GOAL: '250', JOURNEY_GOAL: '2000', JOURNEY_NO_ADS: 'true' })).toMatchObject({ days: 60, sprintGoal: 250, goal: 2000, noAds: true, startLabel: '5 Jan' });
    expect(journeyConfig({ JOURNEY_START_DATE: 'tomorrow', JOURNEY_DAYS: 'abc' })).toMatchObject({ startLabel: '14 Dec', days: 30 });
  });
});

describe('counting the journey', () => {
  it('splits the shops that were there before the start from the new ones, and counts the day', () => {
    const shops = [...Array.from({ length: 21 }, () => shop(-30)), shop(0), shop(3), shop(9)];
    const j = summariseJourney(shops, cfg, NOW);
    expect(j).toMatchObject({ day: 10, daysLeft: 20, started: true, over: false, week: 2, total: 24, baseline: 21, sinceStart: 3 });
  });
  it('a shop that signs up at the very first moment of day 1 is a new shop, and one a second before is not', () => {
    const at = (ms: number): ShopRow => ({ created_at: new Date(startMs + ms).toISOString(), source: null, referred: false, paid: false, logged: false });
    expect(summariseJourney([at(0), at(-1000)], cfg, NOW)).toMatchObject({ sinceStart: 1, baseline: 1 });
  });
  it('day 0 before the start, day 1 on the first day, the last day is day 30, then it is over', () => {
    const d = (ms: number) => summariseJourney([], cfg, new Date(startMs + ms));
    expect(d(-1)).toMatchObject({ day: 0, started: false }); expect(d(0)).toMatchObject({ day: 1, started: true, week: 1 });
    expect(d(29 * day + 1000)).toMatchObject({ day: 30, daysLeft: 0, over: false }); expect(d(30 * day + 1000)).toMatchObject({ day: 31, over: true });
    expect(d(7 * day)).toMatchObject({ day: 8, week: 2 });
  });
  it('last 24 hours, this week and the week before are counted from each shop\'s own signup time', () => {
    const at = (hoursAgo: number) => ({ created_at: new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString(), source: null, referred: false, paid: false, logged: false }) as ShopRow;
    const j = summariseJourney([at(2), at(23), at(25), at(24 * 6), at(24 * 8), at(24 * 13), at(24 * 15)], cfg, NOW);
    expect(j).toMatchObject({ last24h: 2, thisWeek: 4, prevWeek: 2 });
  });
  it('counts new shops that logged a real entry and paying ones, by channel (no tag = direct, referred = referral), best first', () => {
    const j = summariseJourney([shop(1, { source: 'lcci', logged: true }), shop(2, { source: 'lcci' }), shop(2, { source: 'outreach', logged: true, paid: true }), shop(3), shop(4, { referred: true }), shop(-5, { paid: true, logged: true })], cfg, NOW);
    expect(j).toMatchObject({ sinceStart: 5, logged: 2, paying: 1, payingTotal: 2 });
    expect(j.sources).toEqual([{ source: 'lcci', signups: 2, logged: 1, paid: 0 }, { source: 'direct', signups: 1, logged: 0, paid: 0 }, { source: 'outreach', signups: 1, logged: 1, paid: 1 }, { source: 'referral', signups: 1, logged: 0, paid: 0 }]);
  });
});

describe('the words', () => {
  const j = summariseJourney([...Array.from({ length: 21 }, () => shop(-30)), shop(1, { source: 'lcci', logged: true }), shop(2, { source: 'lcci' })], cfg, NOW);
  it('says where you are, against the 100-shop goal and the long road, and where shops came from', () => {
    const t = journeyText(j, cfg, { funnel: { queued: 5, active: 2, sent: 40, opened: 30, replied: 6, converted: 1, optedOut: 1, noWhatsapp: 0, completed: 0, total: 50 }, spendUsd: 0.5 });
    expect(t).toContain('day 10 of 30'); expect(t).toContain('*23 shops* on Unbarmore (21 when it started) · *2 new* since 14 Dec');
    expect(t).toContain('2 of 100 new shops (2%)'); expect(t).toContain('23 of 1,000'); expect(t).toContain('• lcci: 2 signed up · 1 logged · 0 paying');
    expect(t).toContain('Sent 40 · Replied 6 · Signed up 1'); expect(t).toContain('$0.50 per outreach signup');
  });
  it('the drafts use only counted numbers, leave the human parts in [brackets], and never say "no ads" unless the founder set it', () => {
    const t = journeyText(j, cfg);
    expect(t).toContain('Draft: daily post'); expect(t).toContain('Day 10 of 30'); expect(t).toContain('1 of the 2 new ones have already logged'); expect(t).toContain('Best channel so far: lcci (2).');
    expect(t).toContain('[write one line]'); expect(t).toContain('What worked: [..]'); expect(t).toContain('What failed: [..]'); expect(t).toContain('Week 2 recap');
    expect(t.split('_Every number')[0]).not.toMatch(/without ads|no ads/i);              // the drafts themselves; the footer only warns
    expect(journeyText(j, { ...cfg, noAds: true })).toContain('without ads');
  });
  it('before the start and after the end it says so', () => {
    expect(journeyText(summariseJourney([], cfg, new Date(startMs - day)), cfg)).toContain('starts 14 Dec (day 0)');
    expect(journeyText(summariseJourney([], cfg, new Date(startMs + 40 * day)), cfg)).toContain('the 30 days are over');
  });
});

describe('the JOURNEY command', () => {
  beforeEach(() => { mem.reset(); });
  const biz = (id: string, days: number, over: Record<string, unknown> = {}) => ({ id, owner_phone: `23480300${id.padStart(5, '0')}`, created_at: shop(days).created_at, signup_source: null, subscription_tier: 'free_limited', referred_by_business_id: null, ...over });
  const ENV = { OUTREACH_ENABLED: 'true', OUTREACH_OPERATOR_PHONE: '2348090000001', OUTREACH_LINK_BASE: 'https://bot.mybiz.ng', APIFY_API_TOKEN: 't', WHATSAPP_DISPLAY_NUMBER: '2348000000000', ACENOOK_OUTREACH_ENABLED: 'true', ACENOOK_OPERATOR_PHONE: '2348122646008' };
  it('is understood only as the single word', () => {
    expect(parseOperatorCommand('JOURNEY')).toEqual({ t: 'journey' }); expect(parseOperatorCommand('journey.')).toEqual({ t: 'journey' });
    for (const t of ['journey 5', 'my journey', 'JOURNEY please']) expect(parseOperatorCommand(t), t).toBeNull();
  });
  it('reads the real shops: skips the fake test numbers, counts who logged a confirmed entry, and answers from the operator number only', async () => {
    mem.tables.businesses = [biz('1', -40), biz('2', -20), biz('3', 1, { signup_source: 'lcci' }), biz('4', 2, { signup_source: 'outreach', subscription_tier: 'starter_5k' }), biz('5', 2, { owner_phone: '2349000000555' })];
    mem.tables.transactions = [{ id: 't1', business_id: '3', status: 'confirmed' }, { id: 't2', business_id: '4', status: 'pending_confirm' }];
    expect((await readShops())).toHaveLength(4);
    const out = await maybeOperatorCommand('2348090000001', 'JOURNEY', ENV, async () => undefined);
    expect(out).toContain('*4 shops* on Unbarmore (2 when it started) · *2 new*'); expect(out).toContain('1 logged a real entry (50%)'); expect(out).toContain('• lcci: 1 signed up · 1 logged · 0 paying'); expect(out).toContain('• outreach: 1 signed up · 0 logged · 1 paying');
    expect(await maybeOperatorCommand('2348031234567', 'JOURNEY', ENV, async () => undefined)).toBeNull();
  });
  it('the Acenook number gets Acenook\'s own run (replies, orders, spend), not the shop counts', async () => {
    mem.tables.outreach_leads = [{ id: 'l1', code: 'aaaaaa22', phone_e164: '2348031110001', business_name: 'Jady', campaign: 'acenook', status: 'converted', sequence_step: 1 }, { id: 'l2', code: 'aaaaaa23', phone_e164: '2348031110002', business_name: 'Mobeth', campaign: 'acenook', status: 'replied', sequence_step: 1 }, { id: 'l3', code: 'aaaaaa24', phone_e164: '2348031110003', business_name: 'Ade', campaign: 'unbarmore', status: 'queued', sequence_step: 0 }];
    const out = await maybeOperatorCommand('2348122646008', 'JOURNEY', ENV, async () => undefined);
    expect(out).toContain('Acenook journey'); expect(out).toContain('Sent 2 · Replied 1'); expect(out).toContain('Ordered 1'); expect(out).not.toContain('Road to');
  });
  it('still answers if the shop table cannot be read', async () => {
    mem.failTables.add('businesses');
    const out = await runOperatorCommand({ t: 'journey' }, supabaseRepo('unbarmore', { scoped: false }), loadOutreachConfig(ENV), NOW, { env: {} });
    expect(out).toMatch(/could not read the shop numbers|0 shops/);
    void loadAcenookConfig;
  });
});
