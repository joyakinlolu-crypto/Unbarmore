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
