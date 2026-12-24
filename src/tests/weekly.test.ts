import { describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});
import { buildReport, isTestNumber, weekKey, type Data } from '../lib/weekly.js';
import { fetchData, type Reader } from '../flows/weekly.js';

const NOW = Date.parse('2026-12-09T11:00:00Z');
const biz = (o: object = {}) => ({ id: 'b1', owner_phone: '2348011112222', name: 'Ada', created_at: '2026-12-02T10:00:00Z', trial_ends_at: '2026-12-16T10:00:00Z', subscription_tier: 'trial', subscription_expires_at: '2026-12-16T10:00:00Z', signup_source: null, referred_by_business_id: null, ...o });
const empty = (b: object[], tx: object[] = []): Data => ({ businesses: b, tx, videos: [], posters: [], customers: [], payments: [] }) as never;
const T0 = Date.parse('2026-12-02T10:00:00Z'), WEEK = 7 * 86_400_000;

describe('weekly pure rules', () => {
  it('the 7-day line is exact: an entry 1 ms before counts, at exactly 7 days does not', () => {
    const e = (ms: number) => ({ business_id: 'b1', status: 'confirmed', tx_type: 'sale', created_at: '2026-12-02T10:00:00Z', confirmed_at: new Date(T0 + ms).toISOString() });
    expect(buildReport(empty([biz()], [e(1000), e(WEEK - 1)]), NOW, { weeks: 2 }).total.activated).toBe(1);
    expect(buildReport(empty([biz()], [e(1000), e(WEEK)]), NOW, { weeks: 2 }).total.activated).toBe(0);
  });
  it('an unconfirmed entry never activates', () => {
    const tx = ['pending_confirm', 'pending_confirm', 'undone'].map((status) => ({ business_id: 'b1', status, tx_type: 'sale', created_at: '2026-12-02T11:00:00Z', confirmed_at: null }));
    const r = buildReport(empty([biz()], tx), NOW, { weeks: 2 });
    expect(r.total.activated).toBe(0); expect(r.total.waiting).toBe(1);
  });
  it('test numbers: fake range, the admin, and blanks', () => {
    expect(isTestNumber('2349000000555')).toBe(true); expect(isTestNumber('2348099999999', '2348099999999')).toBe(true); expect(isTestNumber('')).toBe(true);
    expect(isTestNumber('2348011112222', '2348099999999')).toBe(false);
  });
  it('weekKey is Monday in Nigerian time', () => {
    expect(weekKey('2026-12-06T23:30:00Z')).toBe('2026-12-07'); expect(weekKey('2026-12-06T22:59:00Z')).toBe('2026-11-30'); expect(weekKey('2026-12-13T22:59:59Z')).toBe('2026-12-07');
  });
  it('an empty database gives a zero report, not an error', () => {
    const r = buildReport(empty([]), NOW, { weeks: 4 }); expect(r.total.signups).toBe(0); expect(r.collectedTotal).toBe(0);
  });
});

describe('fetchData tolerance', () => {
  it('works before migrations 030/031: retries without the profile columns', async () => {
    const seen: string[] = [];
    const read: Reader = async (q) => { seen.push(q.cols); if (q.table === 'businesses' && /about_business/.test(q.cols)) throw new Error('column does not exist'); return []; };
    await expect(fetchData(read, NOW, 4)).resolves.toBeTruthy();
    expect(seen.filter((c) => /about_business/.test(c))).toHaveLength(1); expect(seen.some((c) => c.startsWith('id, owner_phone, name') && !/about_business/.test(c))).toBe(true);
  });
});

import { formatReport } from '../flows/weekly.js';
const hit = (metric: string, ms: number, business_id = 'b1') => ({ business_id, metric, created_at: new Date(T0 + ms).toISOString() });
const paidRow = (business_id = 'b1') => ({ business_id, amount_ngn: 10000, created_at: '2026-12-05T10:00:00Z', processed_at: '2026-12-05T10:00:01Z', status: 'success' });
const DAYMS = 86_400_000;

describe('plan prompts are not plan limits', () => {
  it('a "prompt:" row (a plan was offered, nothing stopped the shop) is NOT counted as hitting a limit', () => {
    const data = { ...empty([biz()]), limitHits: [hit('prompt:debts', 1000), hit('prompt:locked_theme', 2000), hit('prompt:trial_ending', 3000)] } as never;
    const t = buildReport(data, NOW, { weeks: 2 }).total; expect(t.limitHit3).toBe(0); expect(t.limitByMetric).toEqual({});
  });
  it('and a real limit next to prompts is still counted exactly once', () => {
    const data = { ...empty([biz()]), limitHits: [hit('prompt:debts', 500), hit('videos_used_this_month', 1000), hit('prompt:watermark', 1500)] } as never;
    const t = buildReport(data, NOW, { weeks: 2 }).total; expect(t.limitHit3).toBe(1); expect(t.limitByMetric).toEqual({ videos_used_this_month: 1 });
  });
});

describe('limit hits in the first 3 days (migration 037)', () => {
  it('a hit inside the first 3 days counts; one on day 3 exactly or later does not', () => {
    const r = (ms: number) => buildReport({ ...empty([biz()]), limitHits: [hit('videos_used_this_month', ms)] } as never, NOW, { weeks: 2 }).total;
    expect(r(1000).limitHit3).toBe(1);
    expect(r(3 * DAYMS - 1).limitHit3).toBe(1);
    expect(r(3 * DAYMS).limitHit3).toBe(0);
    expect(r(5 * DAYMS).limitHit3).toBe(0);
  });
  it('counts shops, not hits, and says which limits and how many of those shops went on to pay', () => {
    const data = {
      ...empty([biz({ id: 'b1' }), biz({ id: 'b2', owner_phone: '2348011113333' }), biz({ id: 'b3', owner_phone: '2348011114444' })]),
      limitHits: [hit('videos_used_this_month', 1000), hit('flyers', 2000), hit('videos_used_this_month', 3000), hit('videos_used_this_month', 4000, 'b2')],
      payments: [paidRow('b1')],
    } as never;
    const t = buildReport(data, NOW, { weeks: 2 }).total;
    expect(t.limitHit3).toBe(2);                                // b1 and b2 (b3 hit nothing); b1's repeats count once
    expect(t.limitHit3Paid).toBe(1);                            // only b1 paid
    expect(t.limitByMetric).toEqual({ videos_used_this_month: 2, flyers: 1 });
  });
  it('without the table (older database) the report is unchanged and has no limit lines', () => {
    const r = buildReport(empty([biz()]), NOW, { weeks: 2 });
    expect(r.total.limitHit3).toBe(0); expect(r.total.limitByMetric).toEqual({});
    const text = formatReport(r).join('\n');
    expect(text).not.toContain('Hit a plan limit'); expect(text).not.toContain('Limits reached in days 1-3');
  });
  it('with data, the report shows the per-source line and the by-limit line', () => {
    const data = { ...empty([biz()]), limitHits: [hit('videos_used_this_month', 1000)], payments: [paidRow()] } as never;
    const text = formatReport(buildReport(data, NOW, { weeks: 2 })).join('\n');
    expect(text).toContain('Hit a plan limit in days 1-3: 1 (1 have paid)');
    expect(text).toContain('Limits reached in days 1-3, by limit: videos 1');
  });
  it('fetchData survives the table being missing (migration 037 not applied)', async () => {
    const read: Reader = async (q) => { if (q.table === 'limit_hits') throw new Error('relation "limit_hits" does not exist'); return []; };
    const { data } = await fetchData(read, NOW, 4);
    expect(data.limitHits).toEqual([]);
  });
});


describe('registered (proxy) now that the name is asked after the first win', () => {
  const b = (o: object) => biz({ created_at: '2026-12-08T10:00:00Z', ...o });
  it('a shop with no name yet is still registered once it has said what it sells or whether it sells products or services', () => {
    const t = (o: object) => buildReport(empty([b(o)]), NOW, { weeks: 2 }).total;
    expect(t({ name: 'My Business', about_business: 'honey' })).toMatchObject({ registered: 1, named: 0, answered: 1 });
    expect(t({ name: 'My Business', business_kind: 'services' })).toMatchObject({ registered: 1, named: 0, answered: 1 });
  });
  it('named alone counts as registered too (shops from before the change)', () => {
    expect(buildReport(empty([b({ name: 'Ada Fabrics' })]), NOW, { weeks: 2 }).total).toMatchObject({ registered: 1, named: 1, answered: 0 });
  });
  it('nothing yet is not registered, and "heard from" alone (filled by a campaign tag on arrival) is not an answer', () => {
    expect(buildReport(empty([b({ name: 'My Business' })]), NOW, { weeks: 2 }).total).toMatchObject({ registered: 0, named: 0, answered: 0 });
    expect(buildReport(empty([b({ name: 'My Business', heard_from: 'status-debt' })]), NOW, { weeks: 2 }).total).toMatchObject({ registered: 0, answered: 0 });
  });
  it('the report line shows registered first', () => {
    const text = formatReport(buildReport(empty([b({ name: 'My Business', about_business: 'honey' })]), NOW, { weeks: 2 })).join('\n');
    expect(text).toContain('Registered (proxy): 1 (100%) · 1 answered');
  });
});
