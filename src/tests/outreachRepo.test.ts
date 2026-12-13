import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
vi.mock('../db/supabase.js', async () => { const { mem } = await import('./helpers/memDbSingleton.js'); return { db: mem }; });

import { mem } from './helpers/memDbSingleton.js';
import { newCode, supabaseRepo } from '../outreach/repo.js';
import type { NewLead } from '../outreach/types.js';

const repo = supabaseRepo();
let n = 0;
const nl = (over: Partial<NewLead> = {}): NewLead => { n++; return { business_name: `Shop ${n}`, category: 'Pharmacy', city_area: 'Bodija', source_platform: 'google_maps', source_ref: `place${n}`, last_active_signal: null, phone_e164: `23480312${String(30000 + n)}`, code: `abcde${'abcdefghjk'[n % 10]}${'mnpqrstuvw'[n % 10]}${'23456789'[n % 8]}`.slice(0, 8), ...over }; };
const leads = () => mem.tables.outreach_leads ?? [];
const get = (code: string) => leads().find((l) => l.code === code)!;
beforeEach(() => { mem.reset(); n = 0; });

describe('codes', () => {
  it('are 8 characters from letters and digits that cannot be confused (no 0, 1, i, l, o), and are not repeated across thousands', () => {
    const seen = new Set<string>(); for (let i = 0; i < 5000; i++) { const c = newCode(); expect(c).toMatch(/^[a-z2-9]{8}$/); expect(c).not.toMatch(/[01ilo]/); seen.add(c); }
    expect(seen.size).toBe(5000);
  });
});

describe('who we already know', () => {
  it('owners, staff, anyone who has messaged the bot, and earlier leads are all "known"', async () => {
    mem.tables.businesses = [{ id: 'b1', owner_phone: '2348031111111' }];
    mem.tables.business_users = [{ id: 'u1', phone_number: '2348032222222' }];
    mem.tables.whatsapp_sessions = [{ phone_number: '2348033333333' }];
    await repo.insertLeads([nl({ phone_e164: '2348034444444' })]);
    const known = await repo.knownPhones(['2348031111111', '2348032222222', '2348033333333', '2348034444444', '2348035555555']);
    expect([...known].sort()).toEqual(['2348031111111', '2348032222222', '2348033333333', '2348034444444']);
  });
  it('an opted-out number is still "known", so a later scrape can never queue it again', async () => {
    await repo.insertLeads([nl({ phone_e164: '2348034444444', code: 'qqqqqqqq' })]); await repo.setStatus([get('qqqqqqqq').id], 'opted_out', { opt_out_reason: 'asked' });
    expect((await repo.knownPhones(['2348034444444'])).has('2348034444444')).toBe(true);
  });
});

describe('saving leads', () => {
  it('saves new ones, ignores a phone that is already there, and counts only what was added', async () => {
    expect(await repo.insertLeads([nl({ phone_e164: '2348031000001' }), nl({ phone_e164: '2348031000002' })])).toBe(2);
    expect(await repo.insertLeads([nl({ phone_e164: '2348031000002' }), nl({ phone_e164: '2348031000003' })])).toBe(1);
    expect(leads()).toHaveLength(3);
  });
  it('a clash on something else (the same place found under another number) does not lose the rest of the batch', async () => {
    await repo.insertLeads([nl({ phone_e164: '2348031000001', source_ref: 'placeX' })]);
    const added = await repo.insertLeads([nl({ phone_e164: '2348031000002', source_ref: 'placeX' }), nl({ phone_e164: '2348031000003' }), nl({ phone_e164: '2348031000004' })]);
    expect(added).toBe(2); expect(leads().map((l) => l.phone_e164).sort()).toEqual(['2348031000001', '2348031000003', '2348031000004']);
  });
  it('a clash on the code gets a fresh code and still saves', async () => {
    await repo.insertLeads([nl({ phone_e164: '2348031000001', code: 'sameeeee' })]);
    expect(await repo.insertLeads([nl({ phone_e164: '2348031000002', code: 'sameeeee', source_ref: 'a' }), nl({ phone_e164: '2348031000003', code: 'sameeeee', source_ref: 'b' })])).toBe(2);
    expect(new Set(leads().map((l) => l.code)).size).toBe(3);
  });
});

describe('spend and searches', () => {
  it('sums this month\'s cost only, and remembers when each search last ran', async () => {
    mem.tables.outreach_runs = [{ id: 'r1', query: 'a', usd: 0.4, started_at: '2026-12-02T05:30:00Z' }, { id: 'r2', query: 'b', usd: 0.25, started_at: '2026-12-05T05:30:00Z' }, { id: 'r3', query: 'a', usd: 9, started_at: '2026-11-20T05:30:00Z' }, { id: 'r4', query: 'a', usd: 0.1, started_at: '2026-12-09T05:30:00Z' }];
    expect(await repo.monthSpendUsd('2026-12-01T00:00:00Z')).toBeCloseTo(0.75, 4);
    expect([...(await repo.lastRunByQuery())]).toEqual([['a', '2026-12-09T05:30:00Z'], ['b', '2026-12-05T05:30:00Z']]);
  });
  it('a search that failed to start can be tried again; one that finished (even with 0 results) rests', async () => {
    mem.tables.outreach_runs = [{ id: 'r1', query: 'failed one', usd: 0, status: 'ERROR: apify start failed: 401', started_at: '2026-12-09T05:30:00Z' }, { id: 'r2', query: 'unfinished', usd: 0, status: 'started', started_at: '2026-12-09T05:30:00Z' }, { id: 'r3', query: 'done one', usd: 0.1, status: 'SUCCEEDED', started_at: '2026-12-09T05:30:00Z' }, { id: 'r4', query: 'timed out', usd: 0.1, status: 'ABORTED', started_at: '2026-12-09T05:30:00Z' }];
    expect([...(await repo.lastRunByQuery()).keys()].sort()).toEqual(['done one', 'timed out']);
  });
  it('knows whether a search is running right now (started recently and not finished)', async () => {
    mem.tables.outreach_runs = [{ id: 'r1', query: 'a', status: 'started', started_at: '2026-12-12T05:25:00Z' }, { id: 'r2', query: 'b', status: 'SUCCEEDED', started_at: '2026-12-12T05:26:00Z' }];
    expect(await repo.searchRunning('2026-12-12T05:15:00Z')).toBe(true); expect(await repo.searchRunning('2026-12-12T05:30:00Z')).toBe(false);
  });
  it('per-search results: leads found, sent, replied, signed up', async () => {
    await repo.insertLeads([nl({ code: 'aaaaaaaa', phone_e164: '2348031000001', search_query: 'fabric shops in Ibadan' }), nl({ code: 'bbbbbbbb', phone_e164: '2348031000002', search_query: 'fabric shops in Ibadan' }), nl({ code: 'cccccccc', phone_e164: '2348031000003', search_query: 'hair salons in Ibadan' }), nl({ code: 'dddddddd', phone_e164: '2348031000004' })]);
    Object.assign(get('aaaaaaaa'), { sequence_step: 1, status: 'replied' }); Object.assign(get('bbbbbbbb'), { sequence_step: 2, status: 'converted' }); Object.assign(get('cccccccc'), { sequence_step: 1, status: 'active' });
    expect(await repo.searchStats(['fabric shops in Ibadan', 'hair salons in Ibadan', 'nothing yet'])).toEqual([
      { query: 'fabric shops in Ibadan', leads: 2, sent: 2, replied: 1, converted: 1 }, { query: 'hair salons in Ibadan', leads: 1, sent: 1, replied: 0, converted: 0 }, { query: 'nothing yet', leads: 0, sent: 0, replied: 0, converted: 0 }]);
  });
  it('before migration 043 is run, leads are still saved (without the search name) instead of being lost', async () => {
    mem.missingColumns.outreach_leads = ['search_query'];
    expect(await repo.insertLeads([nl({ code: 'aaaaaaaa', phone_e164: '2348031000001', search_query: 'x' }), nl({ code: 'bbbbbbbb', phone_e164: '2348031000002', search_query: 'x' })])).toBe(2);
    expect(leads().every((l) => !('search_query' in l))).toBe(true);
  });
  it('a run is started and finished with its cost', async () => {
    const id = (await repo.startRun('salons in Ikeja'))!; await repo.finishRun(id, { status: 'SUCCEEDED', items_found: 40, leads_added: 12, usd: 0.16, apify_run_id: 'ap1' });
    expect(mem.tables.outreach_runs![0]).toMatchObject({ query: 'salons in Ikeja', status: 'SUCCEEDED', items_found: 40, leads_added: 12, usd: 0.16, apify_run_id: 'ap1' });
    expect(mem.tables.outreach_runs![0]!.finished_at).toBeTruthy();
  });
});

describe('the queue', () => {
  it('fresh = queued and not already in a drop, oldest first, limited', async () => {
    await repo.insertLeads([nl({ code: 'aaaaaaaa', phone_e164: '2348031000001' }), nl({ code: 'bbbbbbbb', phone_e164: '2348031000002' }), nl({ code: 'cccccccc', phone_e164: '2348031000003' }), nl({ code: 'dddddddd', phone_e164: '2348031000004' })]);
    leads().forEach((l, i) => { l.created_at = `2026-12-0${i + 1}T00:00:00Z`; });
    get('bbbbbbbb').status = 'replied'; get('cccccccc').dropped_on = '2026-12-12';
    expect((await repo.freshQueue(10)).map((l) => l.code)).toEqual(['aaaaaaaa', 'dddddddd']);
    expect((await repo.freshQueue(1)).map((l) => l.code)).toEqual(['aaaaaaaa']);
  });
  it('follow-ups = active, due now, not already in a drop, soonest first', async () => {
    await repo.insertLeads([nl({ code: 'aaaaaaaa', phone_e164: '2348031000001' }), nl({ code: 'bbbbbbbb', phone_e164: '2348031000002' }), nl({ code: 'cccccccc', phone_e164: '2348031000003' }), nl({ code: 'dddddddd', phone_e164: '2348031000004' })]);
    Object.assign(get('aaaaaaaa'), { status: 'active', sequence_step: 1, next_followup_at: '2026-12-12T00:00:00Z' });
    Object.assign(get('bbbbbbbb'), { status: 'active', sequence_step: 1, next_followup_at: '2026-12-10T00:00:00Z' });
    Object.assign(get('cccccccc'), { status: 'active', sequence_step: 1, next_followup_at: '2026-12-20T00:00:00Z' });
    Object.assign(get('dddddddd'), { status: 'replied', sequence_step: 1, next_followup_at: '2026-12-01T00:00:00Z' });
    expect((await repo.dueFollowups('2026-12-12T08:30:00Z', 10)).map((l) => l.code)).toEqual(['bbbbbbbb', 'aaaaaaaa']);
  });
  it('a drop is numbered, readable again, and leads dropped on an earlier day are released', async () => {
    await repo.insertLeads([nl({ code: 'aaaaaaaa', phone_e164: '2348031000001' }), nl({ code: 'bbbbbbbb', phone_e164: '2348031000002' })]);
    await repo.assignDrop([{ id: get('aaaaaaaa').id, step: 1, no: 1 }, { id: get('bbbbbbbb').id, step: 1, no: 2 }], '2026-12-11');
    expect((await repo.todaysDrop('2026-12-11')).map((l) => [l.code, l.drop_no])).toEqual([['aaaaaaaa', 1], ['bbbbbbbb', 2]]);
    expect(await repo.latestDropDay()).toBe('2026-12-11');
    expect((await repo.byDropNo('2026-12-11', 2))!.code).toBe('bbbbbbbb');
    await repo.releaseOldDrops('2026-12-12');
    expect(await repo.todaysDrop('2026-12-11')).toEqual([]); expect(get('aaaaaaaa')).toMatchObject({ dropped_on: null, dropped_step: null, drop_no: null });
  });
});

describe('what happens to a lead', () => {
  const one = async (over: Record<string, unknown> = {}) => { await repo.insertLeads([nl({ code: 'aaaaaaaa', phone_e164: '2348031000001' })]); Object.assign(get('aaaaaaaa'), over); return get('aaaaaaaa'); };
  it('opened: the first time and the latest time are both kept', async () => {
    const l = await one(); await repo.markOpened(l.id, '2026-12-12T09:00:00Z'); await repo.markOpened(l.id, '2026-12-14T09:00:00Z');
    expect(l).toMatchObject({ opened_at: '2026-12-12T09:00:00Z', last_opened_at: '2026-12-14T09:00:00Z' });
  });
  it('sent: moves to the step, schedules the next one, and never moves a lead backwards or touches one that replied', async () => {
    const l = await one();
    expect(await repo.markSent([l.id], 1, '2026-12-12T10:00:00Z', '2026-12-14T00:00:00Z')).toBe(1);
    expect(l).toMatchObject({ sequence_step: 1, status: 'active', last_contacted_at: '2026-12-12T10:00:00Z', next_followup_at: '2026-12-14T00:00:00Z' });
    expect(await repo.markSent([l.id], 1, '2026-12-13T10:00:00Z', '2026-12-15T00:00:00Z')).toBe(0);            // sent twice: no change
    expect(l.last_contacted_at).toBe('2026-12-12T10:00:00Z');
    l.status = 'replied'; expect(await repo.markSent([l.id], 2, '2026-12-14T10:00:00Z', null)).toBe(0); expect(l.sequence_step).toBe(1);
  });
  it('the third message finishes the sequence: completed, nothing scheduled', async () => {
    const l = await one({ status: 'active', sequence_step: 2 }); await repo.markSent([l.id], 3, '2026-12-17T10:00:00Z', null);
    expect(l).toMatchObject({ status: 'completed', sequence_step: 3, next_followup_at: null });
  });
  it('replied / opted out / no WhatsApp stop all follow-ups', async () => {
    const l = await one({ status: 'active', next_followup_at: '2026-12-14T00:00:00Z' });
    await repo.setStatus([l.id], 'opted_out', { opt_out_reason: 'not interested' });
    expect(l).toMatchObject({ status: 'opted_out', opt_out_reason: 'not interested', next_followup_at: null });
  });
  it('a signup converts the lead that has the same phone, once, and never an opted-out one', async () => {
    await repo.insertLeads([nl({ code: 'aaaaaaaa', phone_e164: '2348031000001' }), nl({ code: 'bbbbbbbb', phone_e164: '2348031000002' })]);
    get('bbbbbbbb').status = 'opted_out';
    expect(await repo.convertByPhone('2348031000001', 'biz1', 'user1')).toBe(1);
    expect(get('aaaaaaaa')).toMatchObject({ status: 'converted', converted_business_id: 'biz1', converted_user_id: 'user1', next_followup_at: null });
    expect(await repo.convertByPhone('2348031000001', 'biz1', 'user1')).toBe(0);
    expect(await repo.convertByPhone('2348031000002', 'biz2', null)).toBe(0); expect(get('bbbbbbbb').status).toBe('opted_out');
    expect(await repo.convertByPhone('2348039999999', 'biz3', null)).toBe(0);
  });
  it('the funnel counts each state, and "sent" and "opened" count leads that went on to reply or convert', async () => {
    await repo.insertLeads(Array.from({ length: 6 }, (_v, i) => nl({ code: `${'abcdefgh'[i]}${'abcdefgh'[i]}ccccc2`.slice(0, 8), phone_e164: `234803100000${i}` })));
    const ls = leads();
    Object.assign(ls[0]!, { status: 'active', sequence_step: 1, opened_at: 'x' }); Object.assign(ls[1]!, { status: 'replied', sequence_step: 1, opened_at: 'x' }); Object.assign(ls[2]!, { status: 'converted', sequence_step: 2, opened_at: 'x' });
    ls[3]!.status = 'opted_out'; ls[4]!.status = 'no_whatsapp';
    mem.tables.businesses = [{ id: 'b1' }, { id: 'b2' }, { id: 'b3' }];
    expect(await repo.funnel()).toEqual({ queued: 1, active: 1, sent: 3, opened: 3, replied: 1, converted: 1, optedOut: 1, noWhatsapp: 1, completed: 0, total: 6, autoBots: 0 });
    expect(await repo.shopCount()).toBe(3);
  });
});

describe('keeping data short', () => {
  it('after the retention period, old unanswered leads are deleted, opt-outs keep only the number (so they are never contacted again), replies and sign-ups stay', async () => {
    await repo.insertLeads(['aaaaaaaa', 'bbbbbbbb', 'cccccccc', 'dddddddd', 'eeeeeeee'].map((code, i) => nl({ code, phone_e164: `234803100000${i}` })));
    const old = '2026-08-01T00:00:00Z';
    leads().forEach((l) => { l.created_at = old; });
    get('aaaaaaaa').status = 'queued'; get('bbbbbbbb').status = 'completed'; get('cccccccc').status = 'opted_out'; get('dddddddd').status = 'replied'; get('eeeeeeee').status = 'converted';
    expect(await repo.purge('2026-09-12T00:00:00Z')).toBe(2);
    expect(leads().map((l) => l.code).sort()).toEqual(['cccccccc', 'dddddddd', 'eeeeeeee']);
    expect(get('cccccccc')).toMatchObject({ status: 'opted_out', business_name: '(removed)', category: null, city_area: null, source_ref: null, phone_e164: '2348031000002' });
  });
  it('recent leads are never deleted', async () => { await repo.insertLeads([nl({ code: 'aaaaaaaa' })]); expect(await repo.purge('2020-01-01T00:00:00Z')).toBe(0); expect(leads()).toHaveLength(1); });
});
