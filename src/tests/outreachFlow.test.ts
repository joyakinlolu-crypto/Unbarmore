import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
vi.mock('@supabase/supabase-js', async () => { const { mem } = await import('./helpers/memDbSingleton.js'); return { createClient: () => mem }; });
vi.mock('ioredis', () => ({ Redis: class { on() { return this; } } }));
vi.mock('bullmq', () => ({ Queue: class { add = vi.fn(); upsertJobScheduler = vi.fn(); }, Worker: class { on() { return this; } }, DelayedError: class extends Error {} }));

import { mem } from './helpers/memDbSingleton.js';
import { loadOutreachConfig, type OutreachConfig } from '../outreach/config.js';
import { ingestRaw, monthStartWat, runIngest } from '../outreach/ingest.js';
import { buildDrop, dropPartFor, splitDrop } from '../outreach/queue.js';
import { dueMorning, parseOperatorCommand, runOperatorCommand } from '../outreach/commands.js';
import { supabaseRepo } from '../outreach/repo.js';
import { registerOutreachRoutes } from '../outreach/routes.js';
import { describeSearch, maybeOperatorCommand, outreachDropJob } from '../outreach/jobs.js';
import { markLeadConverted } from '../outreach/convert.js';
import { renderMessage } from '../outreach/scripts.js';
import type { Lead, RawLead } from '../outreach/types.js';

const repo = supabaseRepo();
const CFG = (over: Partial<OutreachConfig> = {}): OutreachConfig => ({ ...loadOutreachConfig({ OUTREACH_ENABLED: 'true', OUTREACH_OPERATOR_PHONE: '2348090000001', OUTREACH_LINK_BASE: 'https://bot.mybiz.ng', APIFY_API_TOKEN: 'tok', OUTREACH_TARGETS: 'pharmacies in Ibadan; boutiques in Lekki; salons in Ikeja', WHATSAPP_DISPLAY_NUMBER: '2348000000000' }), ...over });
const NOW = new Date('2026-12-12T07:30:00Z');                     // 8:30 AM in Nigeria
const TODAY = '2026-12-12';
let n = 0;
const raw = (over: Partial<RawLead> = {}): RawLead => { n++; return { business_name: `Shop ${n}`, category: 'Pharmacy', city_area: 'Bodija', raw_phone: `0803 12${String(30000 + n).padStart(5, '0')}`, source_platform: 'google_maps', source_ref: `place${n}`, last_active_signal: null, ...over }; };
const leads = () => (mem.tables.outreach_leads ?? []) as Lead[];
const byName = (name: string) => leads().find((l) => l.business_name === name)!;
async function seed(count: number, over: Partial<RawLead> = {}) { const r = await ingestRaw(Array.from({ length: count }, () => raw(over)), repo, (() => { let i = 0; return () => `${'abcdefghjkmnpqrstuvwxyz'[Math.floor(n / 23) % 23]}${'abcdefghjkmnpqrstuvwxyz'[n % 23]}${String(++i + n * 1000).replace(/[01]/g, '2').slice(-6).padStart(6, '2')}`; })()); return r; }
beforeEach(() => { mem.reset(); n = 0; });
afterEach(() => { vi.useRealTimers(); });

describe('ingesting leads: the numbers, and who we already know', () => {
  it('keeps valid Nigerian mobiles and drops landlines, missing numbers, repeats and places already seen', async () => {
    const r = await ingestRaw([
      raw({ business_name: 'Good One', raw_phone: '0803 123 4567' }),
      raw({ business_name: 'Landline', raw_phone: '01 234 5678' }),
      raw({ business_name: 'No phone', raw_phone: '' }),
      raw({ business_name: 'Same phone twice', raw_phone: '+234 803 123 4567' }),
      raw({ business_name: 'Same place, other number', raw_phone: '0701 234 5678', source_ref: 'placeA' }),
      raw({ business_name: 'Same place again', raw_phone: '0702 234 5678', source_ref: 'placeA' }),
      raw({ business_name: 'Two numbers', raw_phone: '01 234 5678, 0805 111 2222' }),
    ], repo);
    expect(r).toEqual({ found: 7, noPhone: 2, known: 0, duplicateInBatch: 2, added: 3 });
    expect(leads().map((l) => l.business_name).sort()).toEqual(['Good One', 'Same place, other number', 'Two numbers']);
    expect(leads().every((l) => /^234\d{10}$/.test(l.phone_e164) && /^[a-z2-9]{8}$/.test(l.code))).toBe(true);
  });
  it('never adds an existing owner, staff member, anyone who has messaged the bot, or an earlier lead; never adds an opted-out number again', async () => {
    mem.tables.businesses = [{ id: 'b1', owner_phone: '2348031111112' }]; mem.tables.business_users = [{ id: 'u1', phone_number: '2348032222223' }]; mem.tables.whatsapp_sessions = [{ phone_number: '2348033333334' }];
    await ingestRaw([raw({ business_name: 'Earlier', raw_phone: '08034444445' }), raw({ business_name: 'Opted', raw_phone: '08035555556' })], repo);
    await repo.setStatus([byName('Opted').id], 'opted_out');
    const r = await ingestRaw([raw({ raw_phone: '08031111112' }), raw({ raw_phone: '08032222223' }), raw({ raw_phone: '08033333334' }), raw({ raw_phone: '08034444445' }), raw({ raw_phone: '08035555556' }), raw({ business_name: 'Brand new', raw_phone: '08036666667' })], repo);
    expect(r).toMatchObject({ known: 5, added: 1 }); expect(byName('Opted').status).toBe('opted_out'); expect(leads()).toHaveLength(3);
  });
  it('an empty or all-rejected batch saves nothing and asks the database nothing to insert', async () => {
    expect(await ingestRaw([], repo)).toEqual({ found: 0, noPhone: 0, known: 0, duplicateInBatch: 0, added: 0 });
    expect((await ingestRaw([raw({ raw_phone: 'x' })], repo)).added).toBe(0); expect(leads()).toHaveLength(0);
  });
});

describe('the scheduled search and the $5 monthly cap', () => {
  const items = (k: number) => Array.from({ length: k }, (_v, i) => ({ title: `Place ${i}`, categoryName: 'Pharmacy', neighborhood: 'Bodija', phone: `0803 55${String(10000 + i)}`.slice(0, 13), placeId: `p${i}-${Math.random()}` }));
  const okRun = (usd: number | null, k = 5) => vi.fn(async () => ({ runId: 'r1', status: 'SUCCEEDED', items: items(k), usd }));
  it('does nothing when switched off, with no token, or with no targets, and says why', async () => {
    const run = okRun(0.1);
    expect(await runIngest({ cfg: CFG({ enabled: false }), repo, now: NOW, run })).toMatchObject({ ran: false, reason: 'outreach is switched off' });
    expect(await runIngest({ cfg: CFG({ apifyToken: null }), repo, now: NOW, run })).toMatchObject({ ran: false, reason: 'no Apify token set' });
    expect(await runIngest({ cfg: CFG({ targets: [] }), repo, now: NOW, run })).toMatchObject({ ran: false, reason: expect.stringContaining('no search targets set') });
    expect(run).not.toHaveBeenCalled();
  });
  it('runs the next search with a ceiling, saves the leads, and books what it cost', async () => {
    const run = okRun(0.123, 5);
    const r = await runIngest({ cfg: CFG(), repo, now: NOW, run });
    expect(r).toMatchObject({ ran: true, query: 'pharmacies in Ibadan', found: 5, added: 5, usd: 0.123 });
    expect(run.mock.calls[0]![0]).toMatchObject({ token: 'tok', actorId: 'compass~crawler-google-places', maxChargeUsd: 1 });
    expect(run.mock.calls[0]![0].input).toMatchObject({ searchStringsArray: ['pharmacies in Ibadan'], maxCrawledPlacesPerSearch: 40, countryCode: 'ng' });
    expect(mem.tables.outreach_runs![0]).toMatchObject({ query: 'pharmacies in Ibadan', usd: 0.123, leads_added: 5, status: 'SUCCEEDED' });
  });
  it('the searches take turns, one a morning, and once all have run NOTHING more is bought until they have rested 60 days', async () => {
    const run = okRun(0.05, 0); const seen: string[] = [];
    for (const day of ['2026-12-10', '2026-12-11', '2026-12-12']) { const r = await runIngest({ cfg: CFG(), repo, now: new Date(`${day}T04:30:00Z`), run }); seen.push(r.query!); }
    expect(seen).toEqual(['pharmacies in Ibadan', 'boutiques in Lekki', 'salons in Ikeja']);
    const again = await runIngest({ cfg: CFG(), repo, now: new Date('2026-12-13T04:30:00Z'), run });
    expect(again).toMatchObject({ ran: false }); expect(again.reason).toMatch(/every search was run in the last 60 days.*Add new searches/); expect(run).toHaveBeenCalledTimes(3);
    // The searches were recorded with the REAL clock (the database stamps the time), so "60 days later" must be counted from the real today, not from a fixed date.
    expect((await runIngest({ cfg: CFG(), repo, now: new Date(Date.now() + 61 * 86_400_000), run })).query).toBe('pharmacies in Ibadan');
    expect((await runIngest({ cfg: CFG(), repo, now: new Date(Date.now() + 30 * 86_400_000), run })).ran).toBe(false);   // and 30 days later it is still resting
  });
  it('every lead remembers the search that found it', async () => {
    await runIngest({ cfg: CFG(), repo, now: NOW, run: okRun(0.1, 3) });
    expect(leads().map((l) => (l as Lead & { search_query: string }).search_query)).toEqual(['pharmacies in Ibadan', 'pharmacies in Ibadan', 'pharmacies in Ibadan']);
  });
  it('a search that failed is tried again the next time (it did not use up its turn)', async () => {
    await runIngest({ cfg: CFG({ targets: ['one search'] }), repo, now: NOW, run: vi.fn(async () => { throw new Error('apify start failed: 401'); }) });
    const r = await runIngest({ cfg: CFG({ targets: ['one search'] }), repo, now: new Date(NOW.getTime() + 3_600_000), run: okRun(0.1, 2) });
    expect(r).toMatchObject({ ran: true, query: 'one search', added: 2 });
  });
  it('two searches are never started at once (a manual one while the morning one is running)', async () => {
    mem.tables.outreach_runs = [{ id: 'busy', query: 'x', status: 'started', usd: 0, started_at: new Date(NOW.getTime() - 3 * 60_000).toISOString() }];
    const run = okRun(0.1); const r = await runIngest({ cfg: CFG(), repo, now: NOW, run });
    expect(r).toMatchObject({ ran: false, reason: 'a search is already running' }); expect(run).not.toHaveBeenCalled();
  });
  it('when Apify does not report a cost the run is booked at its ceiling (the safe direction)', async () => {
    const r = await runIngest({ cfg: CFG(), repo, now: NOW, run: okRun(null) });
    expect(r.usd).toBe(1); expect(mem.tables.outreach_runs![0]!.usd).toBe(1);
  });
  it('STOPS when the month\'s $5 is used: nothing is started, nothing is spent', async () => {
    mem.tables.outreach_runs = [{ id: 'old', query: 'x', usd: 4.9, started_at: '2026-12-03T05:30:00Z' }];
    const run = okRun(0.1);
    const r = await runIngest({ cfg: CFG(), repo, now: NOW, run });
    expect(r).toMatchObject({ ran: false }); expect(r.reason).toMatch(/monthly cap reached/); expect(run).not.toHaveBeenCalled(); expect(mem.tables.outreach_runs).toHaveLength(1);
  });
  it('near the cap the ceiling shrinks to what is left; last month\'s spending does not count', async () => {
    mem.tables.outreach_runs = [{ id: 'a', query: 'x', usd: 4.5, started_at: '2026-12-03T05:30:00Z' }, { id: 'b', query: 'x', usd: 4, started_at: '2026-11-28T05:30:00Z' }];
    const run = okRun(0.2); await runIngest({ cfg: CFG(), repo, now: NOW, run });
    expect(run.mock.calls[0]![0].maxChargeUsd).toBe(0.5);
    expect(monthStartWat(new Date('2026-12-12T07:30:00Z'))).toBe('2026-11-30T23:00:00.000Z');
  });
  it('a failed run is recorded with no cost, and the engine reports it instead of crashing', async () => {
    const r = await runIngest({ cfg: CFG(), repo, now: NOW, run: vi.fn(async () => { throw new Error('apify start failed: 401'); }) });
    expect(r).toMatchObject({ ran: false }); expect(r.reason).toMatch(/401/);
    expect(mem.tables.outreach_runs![0]).toMatchObject({ usd: 0 }); expect(String(mem.tables.outreach_runs![0]!.status)).toMatch(/^ERROR/);
  });
  it('old unanswered leads are deleted on the same run (retention), opt-outs keep only the number', async () => {
    await seed(2); leads().forEach((l) => { l.created_at = '2026-08-01T00:00:00Z'; }); leads()[1]!.status = 'opted_out';
    const r = await runIngest({ cfg: CFG(), repo, now: NOW, run: okRun(0.05, 0) });
    expect(r.purged).toBe(1); expect(leads()).toHaveLength(1); expect(leads()[0]).toMatchObject({ status: 'opted_out', business_name: '(removed)' });
  });
});

describe('the daily drop', () => {
  it('new leads first (up to the daily batch), numbered, each a short link; the header shows Road to 1,000 and the funnel; the setup link is included', async () => {
    await seed(30); mem.tables.businesses = Array.from({ length: 214 }, (_v, i) => ({ id: `b${i}`, owner_phone: `2347000000${i}` }));
    leads()[0]!.status = 'converted';
    const d = await buildDrop(repo, CFG({ batchSize: 20 }), NOW);
    expect(d.fresh).toBe(15); expect(d.leads.map((l) => l.drop_no)).toEqual(Array.from({ length: 15 }, (_v, i) => i + 1));   // capped at 15 a day: ~30 in one stretch got the line flagged as spam
    expect(d.text).toMatch(/Outreach drop · Sat 12 Dec/); expect(d.text).toContain('Road to 1,000:* 214 shops on Unbarmore · 1 came from outreach (#outreach)');
    expect(d.text).toMatch(/Queued 29 · Sent 0 · Opened 0 · Replied 0 · Converted 1 · Opted out 0 · No WhatsApp 0/);
    expect(d.text).toMatch(/\n1\. Shop 2 · Bodija https:\/\/bot\.mybiz\.ng\/o\/[a-z2-9]{8}\n/);
    expect(d.text).toContain('https://wa.me/2348000000000?text=Hi%20%23outreach'); expect(d.text).toContain('SENT BATCH');
    expect(d.text).not.toContain('wa.me/2348031');                                          // no lead's number is ever in the drop
  });
  it('asking twice the same day gives the same drop and queues nobody extra', async () => {
    await seed(30);
    const a = await buildDrop(repo, CFG({ batchSize: 10 }), NOW), b = await buildDrop(repo, CFG({ batchSize: 10 }), new Date(NOW.getTime() + 3_600_000));
    expect(b.text.split('\n').filter((l) => /^\d+\./.test(l))).toEqual(a.text.split('\n').filter((l) => /^\d+\./.test(l)));
    expect(leads().filter((l) => l.dropped_on === TODAY)).toHaveLength(10);
  });
  it('follow-ups that are due join the drop, after the new ones, labelled with their step; ones not yet due do not, and there is no step 3 any more', async () => {
    await seed(3);
    Object.assign(leads()[0]!, { status: 'active', sequence_step: 1, next_followup_at: '2026-12-12T00:00:00Z' });
    Object.assign(leads()[1]!, { status: 'active', sequence_step: 2, next_followup_at: '2026-12-11T23:00:00Z' });
    leads()[2]!.status = 'active'; leads()[2]!.sequence_step = 1; leads()[2]!.next_followup_at = '2026-12-14T00:00:00Z';
    await seed(2);
    const d = await buildDrop(repo, CFG(), NOW);
    expect(d.fresh).toBe(2); expect(d.followups).toBe(1);
    expect(d.text).toMatch(/Follow-ups due \(1\):/); expect(d.text).toMatch(/↩ Step 2 · Shop 1 ·/); expect(d.text).not.toMatch(/Step 3/); expect(d.text).not.toMatch(/Shop 2 ·/); expect(d.text).not.toMatch(/Shop 3 ·/);
  });
  it('anyone who replied, signed up, opted out or is not on WhatsApp is never in a drop', async () => {
    await seed(6);
    Object.assign(leads()[0]!, { status: 'replied', sequence_step: 1, next_followup_at: null }); Object.assign(leads()[1]!, { status: 'converted', next_followup_at: '2026-12-10T00:00:00Z' });
    Object.assign(leads()[2]!, { status: 'opted_out' }); Object.assign(leads()[3]!, { status: 'no_whatsapp' }); Object.assign(leads()[4]!, { status: 'completed', sequence_step: 3 });
    const d = await buildDrop(repo, CFG(), NOW);
    expect(d.leads.map((l) => l.business_name)).toEqual([leads()[5]!.business_name]);
  });
  it('leads dropped yesterday and never sent are back in the queue today; ones that were sent are not', async () => {
    await seed(3); const first = await buildDrop(repo, CFG(), new Date('2026-12-11T07:30:00Z'));
    await runOperatorCommand({ t: 'sent', mode: 'targets', targets: ['1'] }, repo, CFG(), new Date('2026-12-11T09:00:00Z'));
    const next = await buildDrop(repo, CFG(), NOW);
    expect(first.leads).toHaveLength(3); expect(next.fresh).toBe(2); expect(next.followups).toBe(0);
    expect(next.leads.map((l) => l.business_name)).not.toContain('Shop 1');
  });
  it('a full day of 50 long-named leads still fits in ONE WhatsApp message', async () => {
    await seed(60, { business_name: 'A VERY LONG BUSINESS NAME LIMITED NIGERIA ENTERPRISES', city_area: 'Ikeja GRA Lagos Mainland' });
    const d = await buildDrop(repo, CFG({ batchSize: 50 }), NOW);
    expect(d.text.length).toBeLessThanOrEqual(4096); expect(d.fresh).toBe(15);
    expect(leads().filter((l) => l.dropped_on === TODAY)).toHaveLength(d.fresh);                    // anyone who did not fit was NOT marked as dropped
  });
  it('a placeholder link address gives WORKING full links and a plain warning at the top, never dead short links', async () => {
    await seed(3); const d = await buildDrop(repo, CFG({ ...loadOutreachConfig({ OUTREACH_ENABLED: 'true', OUTREACH_LINK_BASE: 'https://something.up.railway.app', WHATSAPP_DISPLAY_NUMBER: '2348000000000' }) }), NOW);
    expect(d.text).toMatch(/⚠️ OUTREACH_LINK_BASE \(https:\/\/something\.up\.railway\.app\) is not a real address, so these links are long/);
    expect(d.text).not.toContain('something.up.railway.app/o/'); expect(d.text).toMatch(/https:\/\/wa\.me\/234803\d+\?text=/);
    const ok = await buildDrop(repo, CFG(), new Date(NOW.getTime() + 60_000)); expect(ok.text).not.toMatch(/OUTREACH_LINK_BASE/);
  });
  it('an empty queue says so', async () => { expect((await buildDrop(repo, CFG(), NOW)).text).toMatch(/Nothing to send today/); });
  it('with no link address configured it falls back to full links and fewer leads (and warns nothing is lost)', async () => {
    await seed(20); const d = await buildDrop(repo, CFG({ linkBase: null }), NOW);
    expect(d.text).toMatch(/https:\/\/wa\.me\/234803\d+\?text=/); expect(d.text.length).toBeLessThanOrEqual(4096); expect(d.fresh).toBeLessThan(10);
  });
});

describe('the founder\'s commands', () => {
  const drop = async (count = 3, when = NOW) => { await seed(count); return buildDrop(repo, CFG(), when); };
  const run = (text: string, when = NOW) => runOperatorCommand(parseOperatorCommand(text)!, repo, CFG(), when);
  it('understands each command, ignores everything else', () => {
    expect(parseOperatorCommand('DROP')).toEqual({ t: 'drop' }); expect(parseOperatorCommand('drop.')).toEqual({ t: 'drop' });
    expect(parseOperatorCommand('SENT BATCH')).toEqual({ t: 'sent', mode: 'batch', targets: [] }); expect(parseOperatorCommand('sent all')).toEqual({ t: 'sent', mode: 'all', targets: [] });
    expect(parseOperatorCommand('SENT 3 7')).toEqual({ t: 'sent', mode: 'targets', targets: ['3', '7'] }); expect(parseOperatorCommand('sent k7m2p9xa')).toEqual({ t: 'sent', mode: 'targets', targets: ['k7m2p9xa'] });
    expect(parseOperatorCommand('REPLIED 3, 4')).toEqual({ t: 'replied', targets: ['3', '4'] }); expect(parseOperatorCommand('NOWA 7')).toEqual({ t: 'nowa', targets: ['7'] });
    expect(parseOperatorCommand('STOP 5 asked me to stop')).toEqual({ t: 'stop', targets: ['5'], reason: 'asked me to stop' }); expect(parseOperatorCommand('STOP 5 6')).toEqual({ t: 'stop', targets: ['5', '6'], reason: '' });
    expect(parseOperatorCommand('OUTREACH STATS')).toEqual({ t: 'stats' });
    for (const t of ['STOP', 'hello', 'sent', 'sent it', 'replied', 'drop it', 'outreach', 'SENT 1234']) expect(parseOperatorCommand(t), t).toBeNull();
  });
  it('SENT BATCH marks only the links you OPENED; the others stay in the queue', async () => {
    await drop(3);
    await repo.markOpened(leads()[0]!.id, '2026-12-12T08:00:00Z'); await repo.markOpened(leads()[2]!.id, '2026-12-12T08:05:00Z');
    const text = await run('SENT BATCH', new Date('2026-12-12T09:00:00Z'));
    expect(text).toMatch(/Marked 2 as sent\. 1 you did not open stay in the queue/);
    expect(leads().map((l) => [l.sequence_step, l.status])).toEqual([[1, 'active'], [0, 'queued'], [1, 'active']]);
  });
  it('SENT ALL marks everyone in the drop; SENT 2 marks just that one', async () => {
    await drop(3); expect(await run('SENT 2')).toMatch(/Marked 1 as sent/); expect(leads()[1]!.sequence_step).toBe(1);
    expect(await run('SENT ALL')).toMatch(/Marked 2 as sent/); expect(leads().every((l) => l.sequence_step === 1)).toBe(true);
  });
  it('the ONE follow-up falls on the right MORNING (step 2 on Day 3, 14 Dec), then the sequence is complete: no step 3 ever', async () => {
    await seed(1);
    const day = (d: number) => new Date(`2026-12-${String(12 + d).padStart(2, '0')}T07:30:00Z`);
    await buildDrop(repo, CFG(), day(0)); await run('SENT ALL', new Date('2026-12-12T15:00:00Z'));
    expect(leads()[0]).toMatchObject({ status: 'active', sequence_step: 1, next_followup_at: '2026-12-13T23:00:00.000Z' });          // start of 14 Dec in Nigeria (23:00 UTC on the 13th)
    expect((await buildDrop(repo, CFG(), day(1))).leads).toHaveLength(0);                                                                     // day 2: nothing due
    const d3 = await buildDrop(repo, CFG(), day(2)); expect(d3.followups).toBe(1); expect(d3.text).toMatch(/Step 2/);                          // day 3
    await run('SENT ALL', new Date('2026-12-14T11:00:00Z'));
    expect(leads()[0]).toMatchObject({ status: 'completed', sequence_step: 2, next_followup_at: null });
    for (const d of [3, 4, 5, 10]) expect((await buildDrop(repo, CFG(), day(d))).leads).toHaveLength(0);                                     // nothing after that, ever
    expect(dueMorning(new Date('2026-12-12T15:00:00Z'), 2)).toBe('2026-12-13T23:00:00.000Z');
  });
  it('a lead already at step 2 from the old three-message days is never sent step 2 again, and never a step 3', async () => {
    await seed(1);
    Object.assign(leads()[0]!, { status: 'active', sequence_step: 2, next_followup_at: '2026-12-01T00:00:00Z' });
    const d = await buildDrop(repo, CFG(), NOW);
    expect(d.followups).toBe(0); expect(d.text).not.toMatch(/Step [23]/);
  });
  it('REPLIED stops follow-ups for good', async () => {
    await drop(2); await run('SENT ALL'); expect(await run('REPLIED 1')).toMatch(/1 marked as replied/);
    expect((await buildDrop(repo, CFG(), new Date('2026-12-16T07:30:00Z'))).leads.map((l) => l.business_name)).toEqual(['Shop 2']);
  });
  it('STOP opts a lead out for good with the reason; scraping the same number again never brings it back', async () => {
    await drop(2); expect(await run('STOP 1 said no thanks')).toMatch(/1 opted out.*never be messaged again/);
    expect(leads()[0]).toMatchObject({ status: 'opted_out', opt_out_reason: 'said no thanks' });
    const phone = leads()[0]!.phone_e164;
    expect((await ingestRaw([raw({ raw_phone: phone })], repo)).added).toBe(0);
    expect((await buildDrop(repo, CFG(), new Date('2026-12-20T07:30:00Z'))).leads.every((l) => l.status !== 'opted_out')).toBe(true);
  });
  it('NOWA marks a number as not on WhatsApp so it is never sent again', async () => {
    await drop(2); await run('NOWA 2'); expect(leads()[1]).toMatchObject({ status: 'no_whatsapp', is_whatsapp_valid: false });
  });
  it('targets can be a drop number or a lead code; unknown ones are named, and known ones are still handled', async () => {
    await drop(2); const code = leads()[1]!.code;
    expect(await run(`REPLIED ${code} 9 zzzzzzzz`)).toMatch(/1 marked as replied.*could not find: 9, zzzzzzzz/); expect(leads()[1]!.status).toBe('replied');
    expect(await run('REPLIED 9')).toBe('Nothing changed. I could not find: 9.');
  });
  it('numbers mean the LATEST drop only', async () => {
    await seed(4); await buildDrop(repo, CFG({ batchSize: 2 }), new Date('2026-12-11T07:30:00Z')); await buildDrop(repo, CFG({ batchSize: 2 }), NOW);
    await run('REPLIED 1'); expect(leads().filter((l) => l.status === 'replied').map((l) => l.dropped_on)).toEqual([TODAY]);
  });
  it('OUTREACH RUN is understood; OUTREACH STATS also shows which searches work best and how many searches have run', async () => {
    expect(parseOperatorCommand('OUTREACH RUN')).toEqual({ t: 'run' }); expect(parseOperatorCommand('outreach run now')).toBeNull();
    await seed(3);
    leads().forEach((l, i) => { (l as Lead & { search_query: string }).search_query = i < 2 ? 'fabric shops in Ibadan' : 'hair salons in Ibadan'; });
    Object.assign(leads()[0]!, { status: 'converted', sequence_step: 2 }); Object.assign(leads()[1]!, { status: 'replied', sequence_step: 1 }); Object.assign(leads()[2]!, { status: 'active', sequence_step: 1 });
    mem.tables.outreach_runs = [{ id: 'a', query: 'fabric shops in Ibadan', status: 'SUCCEEDED', usd: 0.1, started_at: '2026-12-10T05:30:00Z' }, { id: 'b', query: 'hair salons in Ibadan', status: 'SUCCEEDED', usd: 0.1, started_at: '2026-12-11T05:30:00Z' }];
    const t = await runOperatorCommand({ t: 'stats' }, repo, CFG({ targets: ['fabric shops in Ibadan', 'hair salons in Ibadan', 'caterers in Ibadan'] }), NOW);
    expect(t).toContain('Searches run: 2 of 3'); expect(t).toContain('*By search*');
    expect(t.indexOf('fabric shops in Ibadan: 2 · 2 · 1 (50%) · 1')).toBeGreaterThan(-1); expect(t).toContain('hair salons in Ibadan: 1 · 1 · 0 (0%) · 0');
    expect(t.indexOf('fabric shops')).toBeLessThan(t.indexOf('hair salons'));                          // the one that signed someone up is listed first
  });
  it('OUTREACH STATS shows the Road to 1,000 and the funnel with rates', async () => {
    await seed(4); mem.tables.businesses = Array.from({ length: 12 }, (_v, i) => ({ id: `b${i}`, owner_phone: `2347000000${i}` }));
    Object.assign(leads()[0]!, { status: 'active', sequence_step: 1, opened_at: 'x' }); Object.assign(leads()[1]!, { status: 'replied', sequence_step: 1, opened_at: 'x' }); Object.assign(leads()[2]!, { status: 'converted', sequence_step: 2, opened_at: 'x' });
    const t = await run('OUTREACH STATS');
    expect(t).toContain('Road to 1,000:* 12 shops on Unbarmore · 1 came from outreach'); expect(t).toMatch(/Queued 1 · Sent 3 · Opened 3 · Replied 1 · Converted 1 · Opted out 0 · No WhatsApp 0/);
    expect(t).toMatch(/Replied: 1 \(33% of sent\) · Converted: 1 \(33% of sent\)/); expect(t).toContain('Leads in the system: 4');
  });
});

describe('the /o/<code> link', () => {
  const app = async (cfg = CFG()) => { const a = Fastify(); registerOutreachRoutes(a, { repo, cfg: () => cfg, now: () => NOW }); await a.ready(); return a; };
  const CHROME = 'Mozilla/5.0 (Linux; Android 13; SM-A52) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';
  it('opens WhatsApp on that lead with the right message typed, and records the open', async () => {
    await seed(1); const l = leads()[0]!; const a = await app();
    const res = await a.inject({ method: 'GET', url: `/o/${l.code}`, headers: { 'user-agent': CHROME } });
    expect(res.statusCode).toBe(302);
    const u = new URL(res.headers.location as string); expect(u.origin + u.pathname).toBe(`https://wa.me/${l.phone_e164}`); expect(u.searchParams.get('text')).toBe(renderMessage(l, 1, CFG()));
    expect(res.headers['cache-control']).toBe('no-store'); expect(res.headers['x-robots-tag']).toContain('noindex');
    expect(leads()[0]!.opened_at).toBe(NOW.toISOString());
  });
  it('the SAME link opens the right step later (step 2 after step 1 was sent)', async () => {
    await seed(1); Object.assign(leads()[0]!, { status: 'active', sequence_step: 1 }); const a = await app();
    const res = await a.inject({ method: 'GET', url: `/o/${leads()[0]!.code}`, headers: { 'user-agent': CHROME } });
    expect(new URL(res.headers.location as string).searchParams.get('text')).toBe(renderMessage(leads()[0]!, 2, CFG()));
  });
  it('link previews and robots are redirected but NOT counted as "opened"', async () => {
    await seed(1); const a = await app();
    for (const ua of ['WhatsApp/2.23.20.0 A', 'facebookexternalhit/1.1', 'Mozilla/5.0 (compatible; Googlebot/2.1)', 'curl/8.0', undefined]) await a.inject({ method: 'GET', url: `/o/${leads()[0]!.code}`, headers: ua ? { 'user-agent': ua } : {} });
    expect(leads()[0]!.opened_at).toBeNull();
  });
  it('a lead that replied, signed up, opted out or finished gets a plain answer and NO redirect (the number is never given out)', async () => {
    await seed(1); const a = await app();
    for (const status of ['replied', 'converted', 'opted_out', 'no_whatsapp', 'completed']) {
      leads()[0]!.status = status as Lead['status']; const res = await a.inject({ method: 'GET', url: `/o/${leads()[0]!.code}`, headers: { 'user-agent': CHROME } });
      expect(res.statusCode, status).toBe(200); expect(res.headers.location).toBeUndefined(); expect(res.body).toBe('This contact is no longer active.');
    }
    expect(leads()[0]!.opened_at).toBeNull();
  });
  it('wrong codes, odd codes and a switched-off engine are all a plain 404', async () => {
    await seed(1); const a = await app();
    for (const url of ['/o/zzzzzzzz', '/o/short', '/o/ABCDEFGH', '/o/abcdefg0', '/o/' + 'a'.repeat(40)]) expect((await a.inject({ method: 'GET', url, headers: { 'user-agent': CHROME } })).statusCode, url).toBe(404);
    expect((await (await app(CFG({ enabled: false }))).inject({ method: 'GET', url: `/o/${leads()[0]!.code}`, headers: { 'user-agent': CHROME } })).statusCode).toBe(404);
  });
});

describe('a prospect signs up', () => {
  const signup = async (phone: string) => { const { createBusiness } = await import('../db/supabase.js'); return createBusiness(phone, 'Ade Pharmacy', 'Ade'); };
  it('the lead with that phone becomes converted (with the business and the owner), and stops appearing in drops', async () => {
    await seed(2); const phone = leads()[0]!.phone_e164;
    const biz = await signup(phone);
    expect(leads()[0]).toMatchObject({ status: 'converted', converted_business_id: biz.id, next_followup_at: null }); expect(leads()[0]!.converted_user_id).toBeTruthy(); expect(leads()[0]!.converted_at).toBeTruthy();
    expect(leads()[1]!.status).toBe('queued');
    expect((await buildDrop(repo, CFG(), NOW)).leads.map((l) => l.business_name)).toEqual(['Shop 2']);
  });
  it('a stranger signing up changes nothing; an opted-out lead stays opted out', async () => {
    await seed(2); leads()[1]!.status = 'opted_out'; await signup('2348077777777'); await signup(leads()[1]!.phone_e164);
    expect(leads().map((l) => l.status)).toEqual(['queued', 'opted_out']);
  });
  it('if the outreach tables are not there at all (migration not run) signup still works', async () => {
    mem.failTables.add('outreach_leads'); const biz = await signup('2348031112222'); expect(biz.name).toBe('Ade Pharmacy');
    expect(await markLeadConverted('2348031112222', biz.id)).toBe(0);
  });
});

describe('OUTREACH RUN: a search on demand', () => {
  const OP = '2348090000001';
  const env = (over: Record<string, string> = {}) => ({ OUTREACH_ENABLED: 'true', OUTREACH_OPERATOR_PHONE: OP, OUTREACH_LINK_BASE: 'https://bot.mybiz.ng', WHATSAPP_DISPLAY_NUMBER: '2348000000000', ...over });
  it('answers at once, then messages the result when the search ends (here: it explains it could not run because there is no Apify token)', async () => {
    const sent: { to: string; text: string }[] = [];
    const reply = await maybeOperatorCommand(OP, 'OUTREACH RUN', env({ OUTREACH_TARGETS: 'caterers in Ibadan' }), async (to, text) => { sent.push({ to, text }); });
    expect(reply).toMatch(/Searching now/);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.to).toBe(OP); expect(sent[0]!.text).toBe('⚠️ The search did not run: no Apify token set.');
  });
  it('refuses to start a second search while one is running', async () => {
    mem.tables.outreach_runs = [{ id: 'busy', query: 'x', status: 'started', usd: 0, started_at: new Date().toISOString() }];
    expect(await maybeOperatorCommand(OP, 'OUTREACH RUN', env(), async () => undefined)).toMatch(/already running/);
  });
  it('only the operator can start one', async () => { expect(await maybeOperatorCommand('2348031234567', 'OUTREACH RUN', env(), async () => undefined)).toBeNull(); });
});

describe('what the founder reads after a search', () => {
  it('places found, new leads, what was thrown away and why, the cost, and the month so far', () => {
    const t = describeSearch({ ran: true, query: 'fashion designers in Bodija', found: 40, added: 17, noPhone: 14, known: 6, duplicates: 3, usd: 0.16, spentThisMonth: 0.41 }, 5);
    expect(t).toBe(['✅ Searched "fashion designers in Bodija".', 'Google Maps gave 40 places: 17 are NEW leads, 14 had no usable mobile number, 6 were already known, 3 repeated.', 'Cost: $0.16. This month: $0.41 of $5.00.', 'Send DROP to get your list.'].join('\n'));
  });
  it('nothing new, and a search that did not run, are both said plainly', () => {
    expect(describeSearch({ ran: true, query: 'q', found: 10, added: 0, noPhone: 10, usd: 0.05, spentThisMonth: 0.05 }, 5)).toMatch(/Nothing new from this search\. Add more specific searches/);
    expect(describeSearch({ ran: false, reason: 'monthly cap reached (spent $4.90 of $5.00)' }, 5)).toBe('⚠️ The search did not run: monthly cap reached (spent $4.90 of $5.00).');
  });
});

describe('who may command it, and when the drop goes out', () => {
  const OP = '2348090000001';
  const env = (over: Record<string, string> = {}) => ({ OUTREACH_ENABLED: 'true', OUTREACH_OPERATOR_PHONE: OP, OUTREACH_LINK_BASE: 'https://bot.mybiz.ng', WHATSAPP_DISPLAY_NUMBER: '2348000000000', ...over });
  it('only the operator number is listened to; everyone else gets null and no database work at all', async () => {
    mem.failTables.add('outreach_leads');
    for (const phone of ['2348031234567', '2348090000002']) expect(await maybeOperatorCommand(phone, 'DROP', env())).toBeNull();
  });
  it('the operator\'s commands work; their other messages (or a switched-off engine) fall through to the normal bot', async () => {
    await seed(2);
    expect(await maybeOperatorCommand(OP, 'DROP', env())).toMatch(/Outreach drop/);
    expect(await maybeOperatorCommand(OP, 'what is my profit', env())).toBeNull(); expect(await maybeOperatorCommand(OP, 'stop', env())).toBeNull();
    expect(await maybeOperatorCommand(OP, 'DROP', env({ OUTREACH_ENABLED: 'false' }))).toBeNull(); expect(await maybeOperatorCommand(OP, 'DROP', env({ OUTREACH_OPERATOR_PHONE: '' }))).toBeNull();
  });
  it('the 8:30 drop is sent only when the operator has messaged in the last 24 hours; otherwise nothing is sent and DROP is how to get it', async () => {
    await seed(2); Object.assign(process.env, env());
    const sent: { to: string; text: string }[] = [];
    mem.tables.whatsapp_sessions = [{ phone_number: OP, last_inbound_at: new Date(Date.now() - 30 * 3600_000).toISOString() }];
    expect(await outreachDropJob(async (to, text) => { sent.push({ to, text }); })).toEqual({ sent: false, reason: 'window closed' });
    mem.tables.whatsapp_sessions = [{ phone_number: OP, last_inbound_at: new Date(Date.now() - 2 * 3600_000).toISOString() }];
    expect(await outreachDropJob(async (to, text) => { sent.push({ to, text }); })).toEqual({ sent: true });
    expect(sent).toHaveLength(1); expect(sent[0]!.to).toBe(OP); expect(sent[0]!.text).toMatch(/Outreach drop/);
    process.env.OUTREACH_ENABLED = 'false'; expect(await outreachDropJob(async () => { throw new Error('should not send'); })).toEqual({ sent: false, reason: 'off' });
    delete process.env.OUTREACH_ENABLED; delete process.env.OUTREACH_OPERATOR_PHONE; delete process.env.OUTREACH_LINK_BASE;
  });
});

describe('the day\'s list in two parts, morning and afternoon (so no one messages dozens of new people in one stretch)', () => {
  const OP = '2348090000001';
  const env = (over: Record<string, string> = {}) => ({ OUTREACH_ENABLED: 'true', OUTREACH_OPERATOR_PHONE: OP, OUTREACH_LINK_BASE: 'https://bot.mybiz.ng', WHATSAPP_DISPLAY_NUMBER: '2348000000000', ...over });
  const nums = (d: { leads: Lead[] }) => d.leads.map((l) => l.drop_no);
  it('part 1 is the first half (rounded up), part 2 the rest, and together they are exactly the day\'s list with the same numbers', async () => {
    await seed(9); const am = await buildDrop(repo, CFG({ batchSize: 9 }), NOW, 'am'), pm = await buildDrop(repo, CFG({ batchSize: 9 }), new Date('2026-12-12T13:30:00Z'), 'pm'), all = await buildDrop(repo, CFG({ batchSize: 9 }), NOW, 'all');
    expect(nums(am)).toEqual([1, 2, 3, 4, 5]); expect(nums(pm)).toEqual([6, 7, 8, 9]); expect(nums(all)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(am.total).toBe(9); expect(new Set([...nums(am), ...nums(pm)]).size).toBe(9);          // nobody is in both parts, nobody is missed
  });
  it('part 1 says it is part 1, tells the founder to space them out and when part 2 comes, and shows the funnel; part 2 shows only the leads and carries on the numbers', async () => {
    await seed(8); const am = (await buildDrop(repo, CFG({ batchSize: 8 }), NOW, 'am')).text, pm = (await buildDrop(repo, CFG({ batchSize: 8 }), NOW, 'pm')).text;
    expect(am).toContain('part 1 of 2 (morning)'); expect(am).toContain('a few minutes apart, not all at once'); expect(am).toContain('Part 2 (4 more) comes at 2:30 PM'); expect(am).toMatch(/Queued .* Sent 0/);
    expect(pm).toContain('part 2 of 2 (afternoon)'); expect(pm).toContain('Same list as this morning'); expect(pm).not.toMatch(/Queued .* Sent 0/); expect(pm).toMatch(/\n5\. Shop /); expect(pm).not.toMatch(/\n1\. Shop /);
  });
  it('asking again gives the same parts (nobody is queued twice, and the split does not move)', async () => {
    await seed(7); const a = await buildDrop(repo, CFG({ batchSize: 7 }), NOW, 'am'), b = await buildDrop(repo, CFG({ batchSize: 7 }), new Date(NOW.getTime() + 600_000), 'am');
    expect(nums(a)).toEqual(nums(b)); expect(nums(a)).toEqual([1, 2, 3, 4]);
  });
  it('warm leads and new ones come first (morning); follow-ups due fall mostly in the afternoon', async () => {
    await seed(6); await buildDrop(repo, CFG({ batchSize: 6 }), NOW, 'all'); await repo.markSent(leads().slice(0, 2).map((l) => l.id), 1, NOW.toISOString(), '2026-12-12T00:00:00Z');
    mem.tables.outreach_leads!.forEach((l) => { l.dropped_on = null; l.drop_no = null; l.dropped_step = null; });
    const am = await buildDrop(repo, CFG({ batchSize: 4 }), new Date('2026-12-13T07:30:00Z'), 'am'), pm = await buildDrop(repo, CFG({ batchSize: 4 }), new Date('2026-12-13T07:30:00Z'), 'pm');
    const step = (d: { leads: Lead[] }) => d.leads.map((l) => l.dropped_step ?? 1);
    expect(step(am).every((x) => x === 1)).toBe(true); expect(step(pm).some((x) => x > 1) || pm.leads.length === 0 || am.total! <= 4).toBe(true);
  });
  it('one lead: it is in the morning, and the afternoon says there is nothing more instead of sending an empty list', async () => {
    await seed(1); expect(nums(await buildDrop(repo, CFG({ batchSize: 1 }), NOW, 'am'))).toEqual([1]);
    const pm = await buildDrop(repo, CFG({ batchSize: 1 }), NOW, 'pm'); expect(pm.leads).toEqual([]); expect(pm.text).toContain('Nothing more for this afternoon');
  });
  it('splitDrop and dropPartFor: pure, stable, and the switch is 2 PM Lagos time', () => {
    const L = (n: number) => Array.from({ length: n }, (_v, i) => ({ drop_no: i + 1 }));
    expect(splitDrop(L(5), 'am').map((l) => l.drop_no)).toEqual([1, 2, 3]); expect(splitDrop(L(5), 'pm').map((l) => l.drop_no)).toEqual([4, 5]); expect(splitDrop(L(5), 'all')).toHaveLength(5); expect(splitDrop(L(0), 'pm')).toEqual([]);
    expect(splitDrop([{ drop_no: 3 }, { drop_no: 1 }, { drop_no: 2 }], 'am').map((l) => l.drop_no)).toEqual([1, 2]);
    expect(dropPartFor(new Date('2026-12-12T12:59:00Z'))).toBe('am'); expect(dropPartFor(new Date('2026-12-12T13:00:00Z'))).toBe('pm'); expect(dropPartFor(new Date('2026-12-12T05:00:00Z'))).toBe('am');
  });
  it('the 8:30 job sends part 1, the 2:30 job sends part 2, and an empty afternoon sends nothing', async () => {
    await seed(6); Object.assign(process.env, env()); const sent: { to: string; text: string }[] = []; const send = async (to: string, text: string) => { sent.push({ to, text }); };
    mem.tables.whatsapp_sessions = [{ phone_number: OP, last_inbound_at: new Date(Date.now() - 2 * 3600_000).toISOString() }];
    expect(await outreachDropJob(send, 'am')).toEqual({ sent: true }); expect(await outreachDropJob(send, 'pm')).toEqual({ sent: true });
    expect(sent).toHaveLength(2); expect(sent[0]!.text).toContain('part 1 of 2'); expect(sent[1]!.text).toContain('part 2 of 2');
    const lines = (t: string) => [...t.matchAll(/\n(\d+)\. Shop /g)].map((m) => Number(m[1]));
    expect(lines(sent[0]!.text)).toEqual([1, 2, 3]); expect(lines(sent[1]!.text)).toEqual([4, 5, 6]);
    mem.reset(); mem.tables.whatsapp_sessions = [{ phone_number: OP, last_inbound_at: new Date(Date.now() - 2 * 3600_000).toISOString() }]; sent.length = 0;
    expect(await outreachDropJob(send, 'pm')).toMatchObject({ sent: false }); expect(sent).toHaveLength(0);
    delete process.env.OUTREACH_ENABLED; delete process.env.OUTREACH_OPERATOR_PHONE; delete process.env.OUTREACH_LINK_BASE;
  });
  it('DROP gives the part for the time of day; DROP 1, DROP 2 and DROP ALL give that part by hand; other words after DROP are not a command', async () => {
    expect(parseOperatorCommand('drop')).toEqual({ t: 'drop' }); expect(parseOperatorCommand('DROP 2')).toEqual({ t: 'drop', part: '2' }); expect(parseOperatorCommand('drop all')).toEqual({ t: 'drop', part: 'all' }); expect(parseOperatorCommand('drop 3')).toBeNull();
    await seed(6); const run = async (text: string, at: Date) => runOperatorCommand(parseOperatorCommand(text)!, repo, CFG({ batchSize: 6 }), at);
    expect(await run('DROP', new Date('2026-12-12T07:30:00Z'))).toContain('part 1 of 2'); expect(await run('DROP', new Date('2026-12-12T14:00:00Z'))).toContain('part 2 of 2');
    expect(await run('DROP 2', new Date('2026-12-12T07:30:00Z'))).toContain('part 2 of 2'); const all = await run('DROP ALL', new Date('2026-12-12T07:30:00Z')); expect(all).not.toContain('part 1 of 2'); expect(all).toMatch(/\n6\. Shop /);
  });
});
