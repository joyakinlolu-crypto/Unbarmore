import { describe, expect, it, vi } from 'vitest';
import { googleMapsInput, normaliseGoogleMapsItem, pickTarget, planRun, runActor } from '../outreach/apify.js';

/** What the Google Maps scraper returns for a place (the fields the engine reads). */
const place = (over: Record<string, unknown> = {}) => ({ title: 'ADE PHARMACY', categoryName: 'Pharmacy', neighborhood: 'Bodija', street: 'Bodija Market Road, Ibadan', city: 'Ibadan', phone: '0803 123 4567', phoneUnformatted: '+2348031234567', placeId: 'ChIJabc123', permanentlyClosed: false, temporarilyClosed: false, ...over });

describe('cleaning a Google Maps place', () => {
  it('name, category, area, phone and place id', () => {
    expect(normaliseGoogleMapsItem(place())).toEqual({ business_name: 'ADE PHARMACY', category: 'Pharmacy', city_area: 'Bodija', raw_phone: '0803 123 4567', source_platform: 'google_maps', source_ref: 'ChIJabc123', last_active_signal: null });
  });
  it('the area falls back to the street, then the city, but a street address fragment is never used as the area', () => {
    expect(normaliseGoogleMapsItem(place({ neighborhood: undefined }))!.city_area).toBe('Bodija Market Road');
    expect(normaliseGoogleMapsItem(place({ neighborhood: undefined, street: 'Shop L 7, Bodija Market, Ibadan' }))!.city_area).toBe('Ibadan');
    expect(normaliseGoogleMapsItem(place({ neighborhood: '12 Awolowo Road', street: undefined, city: 'Ibadan' }))!.city_area).toBe('Ibadan');
    expect(normaliseGoogleMapsItem(place({ neighborhood: undefined, street: undefined }))!.city_area).toBe('Ibadan');
    expect(normaliseGoogleMapsItem(place({ neighborhood: undefined, street: undefined, city: undefined }))!.city_area).toBeNull();
  });
  it('the category falls back to the first of the list; the phone to the unformatted one or the first of several', () => {
    expect(normaliseGoogleMapsItem(place({ categoryName: undefined, categories: ['Drug store', 'Pharmacy'] }))!.category).toBe('Drug store');
    expect(normaliseGoogleMapsItem(place({ phone: undefined }))!.raw_phone).toBe('+2348031234567');
    expect(normaliseGoogleMapsItem(place({ phone: undefined, phoneUnformatted: undefined, phones: ['0701 234 5678'] }))!.raw_phone).toBe('0701 234 5678');
  });
  it('the newest review time becomes the "still active" signal', () => {
    const r = normaliseGoogleMapsItem(place({ reviews: [{ publishedAtDate: '2026-10-01T10:00:00Z' }, { publishedAtDate: '2026-12-01T10:00:00Z' }, { publishedAtDate: 'garbage' }] }))!;
    expect(r.last_active_signal).toBe('2026-12-01T10:00:00.000Z');
  });
  it('closed places, places with no name or no phone, and junk are dropped', () => {
    expect(normaliseGoogleMapsItem(place({ permanentlyClosed: true }))).toBeNull(); expect(normaliseGoogleMapsItem(place({ temporarilyClosed: true }))).toBeNull();
    expect(normaliseGoogleMapsItem(place({ title: '' }))).toBeNull(); expect(normaliseGoogleMapsItem(place({ phone: null, phoneUnformatted: null }))).toBeNull(); expect(normaliseGoogleMapsItem({})).toBeNull();
  });
  it('the search input: Nigeria, English, no closed places, with the limit and any extra setting', () => {
    expect(googleMapsInput('pharmacies in Ibadan', 40)).toEqual({ searchStringsArray: ['pharmacies in Ibadan'], maxCrawledPlacesPerSearch: 40, language: 'en', countryCode: 'ng', skipClosedPlaces: true });
    expect(googleMapsInput('x', 5, { language: 'yo', maxReviews: 3 })).toMatchObject({ language: 'yo', maxReviews: 3, maxCrawledPlacesPerSearch: 5 });
  });
});

describe('the monthly spend cap', () => {
  it('allows a run while money is left, with a ceiling that can never exceed what is left or the per-run cap', () => {
    expect(planRun({ monthlyCapUsd: 5, spentUsd: 0, runCapUsd: 1 })).toEqual({ allowed: true, maxChargeUsd: 1 });
    expect(planRun({ monthlyCapUsd: 5, spentUsd: 4.5, runCapUsd: 1 })).toEqual({ allowed: true, maxChargeUsd: 0.5 });
    expect(planRun({ monthlyCapUsd: 5, spentUsd: 4.79, runCapUsd: 1 })).toEqual({ allowed: true, maxChargeUsd: 0.21 });
  });
  it('stops below 20 cents, when the cap is used up, or when the cap is zero', () => {
    for (const spent of [4.81, 5, 7]) expect(planRun({ monthlyCapUsd: 5, spentUsd: spent, runCapUsd: 1 }).allowed, `${spent}`).toBe(false);
    expect(planRun({ monthlyCapUsd: 0, spentUsd: 0, runCapUsd: 1 })).toMatchObject({ allowed: false, maxChargeUsd: 0 });
    expect(planRun({ monthlyCapUsd: 5, spentUsd: 5, runCapUsd: 1 }).reason).toMatch(/monthly cap reached/);
  });
});

describe('which search runs next', () => {
  const T = ['pharmacies in Ibadan', 'boutiques in Lekki', 'salons in Ikeja'];
  const NOW = new Date('2026-12-12T05:30:00Z');
  it('never-run searches first, in the order written; none when there are no targets', () => {
    expect(pickTarget(T, new Map(), NOW)).toBe('pharmacies in Ibadan');
    expect(pickTarget(T, new Map([['pharmacies in Ibadan', '2026-12-10T05:30:00Z']]), NOW)).toBe('boutiques in Lekki');
    expect(pickTarget([], new Map(), NOW)).toBeNull();
  });
  it('a search that was run is NOT run again for 60 days (the same search finds the same places, so it would cost money and find nobody new)', () => {
    const all = new Map([['pharmacies in Ibadan', '2026-12-10T05:30:00Z'], ['boutiques in Lekki', '2026-12-08T05:30:00Z'], ['salons in Ikeja', '2026-12-09T05:30:00Z']]);
    expect(pickTarget(T, all, NOW)).toBeNull();
    expect(pickTarget(T, all, new Date('2027-02-06T05:30:00Z'))).toBeNull();                       // 60 days after 8 Dec is 6 Feb: still resting
  });
  it('after the rest period the one run longest ago comes first', () => {
    const all = new Map([['pharmacies in Ibadan', '2026-12-10T05:30:00Z'], ['boutiques in Lekki', '2026-12-08T05:30:00Z'], ['salons in Ikeja', '2026-12-09T05:30:00Z']]);
    expect(pickTarget(T, all, new Date('2027-02-20T05:30:00Z'))).toBe('boutiques in Lekki');
    expect(pickTarget(T, all, new Date('2027-02-20T05:30:00Z'), 100)).toBeNull();                  // a longer rest period is honoured
  });
});

/** A fake Apify: start → (poll until done) → dataset. */
function fakeApify(opts: { statuses?: string[]; usd?: number; items?: unknown[]; startStatus?: number; dsStatus?: number } = {}) {
  const calls: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];
  const statuses = [...(opts.statuses ?? ['RUNNING', 'SUCCEEDED'])];
  const fetchImpl = vi.fn(async (url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) => {
    calls.push({ url, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body });
    const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => data });
    if (url.includes('/acts/') && init.method === 'POST') return opts.startStatus ? { ok: false, status: opts.startStatus, json: async () => ({}) } : ok({ data: { id: 'run1', defaultDatasetId: 'ds1', status: 'READY' } });
    if (url.includes('/abort')) return ok({});
    if (url.includes('/actor-runs/run1')) { const s = statuses.length > 1 ? statuses.shift()! : statuses[0]!; return ok({ data: { status: s, ...(s === 'SUCCEEDED' && opts.usd !== undefined ? { usageTotalUsd: opts.usd } : {}) } }); }
    if (url.includes('/datasets/ds1/items')) return opts.dsStatus ? { ok: false, status: opts.dsStatus, json: async () => ({}) } : ok(opts.items ?? [place()]);
    return { ok: false, status: 404, json: async () => ({}) };
  });
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch };
}
const common = { token: 'TOKEN123', actorId: 'compass~crawler-google-places', input: { searchStringsArray: ['x'] }, maxChargeUsd: 0.5, pollMs: 1, sleepImpl: async () => undefined };

describe('the Apify client', () => {
  it('starts the run with a hard ceiling, waits, and returns the places and what it cost; the token goes in a header, never in the address', async () => {
    const f = fakeApify({ usd: 0.1234, items: [place(), place({ title: 'B' })] });
    const r = await runActor({ ...common, fetchImpl: f.fetchImpl });
    expect(r).toEqual({ runId: 'run1', status: 'SUCCEEDED', items: [place(), place({ title: 'B' })], usd: 0.1234 });
    const start = f.calls[0]!;
    expect(start.method).toBe('POST'); expect(start.url).toContain('maxTotalChargeUsd=0.5'); expect(start.url).toContain('compass~crawler-google-places'); expect(JSON.parse(start.body!)).toEqual(common.input);
    for (const c of f.calls) { expect(c.url).not.toContain('TOKEN123'); expect(c.headers.Authorization).toBe('Bearer TOKEN123'); }
  });
  it('a run that never finishes is aborted at the time limit (and what it found so far is read)', async () => {
    const f = fakeApify({ statuses: ['RUNNING'] });
    const r = await runActor({ ...common, fetchImpl: f.fetchImpl, timeoutMs: 20, pollMs: 5, sleepImpl: (ms) => new Promise((res) => setTimeout(res, ms)) });
    expect(r.status).toBe('ABORTED'); expect(f.calls.some((c) => c.url.includes('/abort') && c.method === 'POST')).toBe(true);
  });
  it('a failed or timed-out run is reported as such; a missing cost is null (the caller books the ceiling)', async () => {
    expect((await runActor({ ...common, fetchImpl: fakeApify({ statuses: ['FAILED'] }).fetchImpl })).status).toBe('FAILED');
    expect((await runActor({ ...common, fetchImpl: fakeApify({}).fetchImpl })).usd).toBeNull();
  });
  it('Apify refusing to start (bad token, no credit) throws, so nothing is booked as spent', async () => {
    await expect(runActor({ ...common, fetchImpl: fakeApify({ startStatus: 401 }).fetchImpl })).rejects.toThrow(/apify start failed: 401/);
  });
  it('the dataset being unreachable returns no items rather than failing the run record', async () => {
    expect((await runActor({ ...common, fetchImpl: fakeApify({ dsStatus: 500 }).fetchImpl })).items).toEqual([]);
  });
});
