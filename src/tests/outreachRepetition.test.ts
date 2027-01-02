import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
vi.mock('@supabase/supabase-js', async () => { const { mem } = await import('./helpers/memDbSingleton.js'); return { createClient: () => mem }; });
vi.mock('ioredis', () => ({ Redis: class { on() { return this; } } }));
vi.mock('bullmq', () => ({ Queue: class { add = vi.fn(); upsertJobScheduler = vi.fn(); }, Worker: class { on() { return this; } }, DelayedError: class extends Error {} }));

import { mem } from './helpers/memDbSingleton.js';
import { loadOutreachConfig, type OutreachConfig } from '../outreach/config.js';
import { ingestRaw } from '../outreach/ingest.js';
import { buildDrop } from '../outreach/queue.js';
import { parseOperatorCommand, runOperatorCommand } from '../outreach/commands.js';
import { dueMorning } from '../outreach/time.js';
import { supabaseRepo } from '../outreach/repo.js';
import type { Lead, RawLead } from '../outreach/types.js';

const repo = supabaseRepo();
const CFG = (over: Partial<OutreachConfig> = {}): OutreachConfig => ({ ...loadOutreachConfig({ OUTREACH_ENABLED: 'true', OUTREACH_OPERATOR_PHONE: '2348090000001', OUTREACH_LINK_BASE: 'https://bot.mybiz.ng', APIFY_API_TOKEN: 'tok', OUTREACH_TARGETS: 'pharmacies in Ibadan', WHATSAPP_DISPLAY_NUMBER: '2348000000000', OUTREACH_DAILY_BATCH: '20' }), ...over });
const D1 = new Date('2026-12-14T07:30:00Z'), D2 = new Date('2026-12-15T07:30:00Z'), D3 = new Date('2026-12-16T07:30:00Z');       // 8:30 AM in Nigeria
const OPENED_D1 = '2026-12-14T09:10:00Z';
let n = 0;
const raw = (name: string): RawLead => { n++; return { business_name: name, category: 'Store', city_area: 'Bodija', raw_phone: `0803 12${String(30000 + n).padStart(5, '0')}`, source_platform: 'google_maps', source_ref: `place${n}`, last_active_signal: null }; };
const all = () => (mem.tables.outreach_leads ?? []) as Lead[];
const named = (name: string) => all().find((l) => l.business_name === name)!;
const NAMES = ['Zotenna Designs', 'Daisy Apparel', 'Berrywears', 'Hajiks Fashion', 'Suave Empire'];
async function dayOne() {
  let i = 0; await ingestRaw(NAMES.map(raw), repo, () => `${'abcdefghjkmnpqrstuvwxyz'[n % 23]}${'abcdefghjkmnpqrstuvwxyz'[(n * 7) % 23]}${String(++i + n * 1000).replace(/[01]/g, '2').slice(-6).padStart(6, '2')}`);
  await buildDrop(repo, CFG(), D1);
}
const tap = (name: string, at = OPENED_D1) => { named(name).last_opened_at = at; named(name).opened_at = at; };       // what the /o/<code> link records
const cmd = (t: string) => { const c = parseOperatorCommand(t); if (!c) throw new Error(`not a command: ${t}`); return c; };
const run = (t: string, when = D2) => runOperatorCommand(cmd(t), repo, CFG(), when);
beforeEach(() => { mem.reset(); n = 0; });

describe('the same shop is never dropped twice because SENT BATCH was forgotten', () => {
  it('the shops whose links were opened are counted as sent when the next drop is built, and do not come back', async () => {
    await dayOne(); tap('Zotenna Designs'); tap('Daisy Apparel'); tap('Berrywears');            // opened and (we assume) sent; SENT BATCH never typed
    const d2 = await buildDrop(repo, CFG(), D2);
    expect(d2.autoMarked!.map((l) => l.business_name).sort()).toEqual(['Berrywears', 'Daisy Apparel', 'Zotenna Designs']);
    expect(d2.leads.map((l) => l.business_name).sort()).toEqual(['Hajiks Fashion', 'Suave Empire']);          // only the two never opened return; nobody is messaged twice
    for (const name of ['Zotenna Designs', 'Daisy Apparel', 'Berrywears']) expect(named(name)).toMatchObject({ status: 'active', sequence_step: 1 });
    expect(named('Hajiks Fashion')).toMatchObject({ status: 'queued', sequence_step: 0 });
    expect(d2.text).toContain('Counted 3 as sent'); expect(d2.text).toContain('Send UNSENT and the shop name'); expect(d2.text).toContain('Sent 3');
  });
  it('their follow-up is due two mornings after the day they were really messaged, not after the day the bot noticed', async () => {
    await dayOne(); tap('Zotenna Designs'); await buildDrop(repo, CFG(), D3);                    // noticed two days late
    expect(named('Zotenna Designs').next_followup_at).toBe(dueMorning(new Date('2026-12-14T12:00:00+01:00'), 2));
    expect(named('Zotenna Designs').last_contacted_at).toBe(new Date('2026-12-14T12:00:00+01:00').toISOString());
  });
  it('a lead dropped for step 2 and opened counts as step 2 sent, and one that was never opened stays due', async () => {
    await dayOne(); tap('Zotenna Designs'); tap('Daisy Apparel'); await buildDrop(repo, CFG(), D2);                       // step 1 counted
    named('Zotenna Designs').next_followup_at = '2026-12-14T00:00:00Z'; named('Daisy Apparel').next_followup_at = '2026-12-14T00:00:00Z';
    const d3 = await buildDrop(repo, CFG(), D3);                                                // both follow-ups are due and dropped today (step 2)
    expect(d3.leads.filter((l) => l.sequence_step === 1 && l.status === 'active').map((l) => l.business_name).sort()).toEqual(['Daisy Apparel', 'Zotenna Designs']);
    tap('Zotenna Designs', '2026-12-16T09:00:00Z');
    await buildDrop(repo, CFG(), new Date('2026-12-17T07:30:00Z'));
    expect(named('Zotenna Designs')).toMatchObject({ sequence_step: 2, status: 'completed' });   // step 2 is the last message now
    expect(named('Daisy Apparel').sequence_step).toBe(1);
  });
  it('a link opened BEFORE its drop day (an old tap) does not count; asking for the same drop twice does not mark anything twice', async () => {
    await dayOne(); tap('Zotenna Designs', '2026-12-13T09:00:00Z');
    const d2 = await buildDrop(repo, CFG(), D2); expect(d2.autoMarked).toEqual([]); expect(named('Zotenna Designs').sequence_step).toBe(0);
    tap('Daisy Apparel', '2026-12-15T09:00:00Z'); await buildDrop(repo, CFG(), D2); await buildDrop(repo, CFG(), D2);      // opened on its (re-)drop day D2: still today's drop
    expect(named('Daisy Apparel').sequence_step).toBe(0);
    const d3 = await buildDrop(repo, CFG(), D3); await buildDrop(repo, CFG(), D3);
    expect(d3.autoMarked!.map((l) => l.business_name)).toEqual(['Daisy Apparel']); expect(named('Daisy Apparel')).toMatchObject({ sequence_step: 1, status: 'active' });
  });
  it('leads that someone replied to or stopped before the next drop are not touched by it', async () => {
    await dayOne(); tap('Zotenna Designs'); await run('Zotenna replied', D1);
    const d2 = await buildDrop(repo, CFG(), D2);
    expect(named('Zotenna Designs').status).toBe('replied'); expect(d2.autoMarked!.map((l) => l.business_name)).not.toContain('Zotenna Designs');
  });
});

describe('UNSENT: opened by mistake', () => {
  it('puts a counted-as-sent shop back in the queue (by name or by number), and it is not counted again the next day', async () => {
    await dayOne(); tap('Zotenna Designs'); tap('Daisy Apparel'); await buildDrop(repo, CFG(), D2);
    expect(await run('UNSENT Zotenna')).toContain('1 put back (Zotenna Designs)');
    expect(named('Zotenna Designs')).toMatchObject({ status: 'queued', sequence_step: 0, last_opened_at: null, last_contacted_at: null, next_followup_at: null });
    const d3 = await buildDrop(repo, CFG(), D3);
    expect(d3.leads.map((l) => l.business_name)).toContain('Zotenna Designs'); expect(d3.autoMarked).toEqual([]);
    expect(named('Daisy Apparel').sequence_step).toBe(1);                                         // the other stays sent
  });
  it('a later step goes back one step with its follow-up due now; answered or signed-up shops have nothing to undo', async () => {
    await dayOne(); tap('Zotenna Designs'); await buildDrop(repo, CFG(), D2);
    named('Zotenna Designs').sequence_step = 2;
    await run('UNSENT Zotenna'); expect(named('Zotenna Designs')).toMatchObject({ sequence_step: 1, status: 'active' }); expect(named('Zotenna Designs').next_followup_at).toBeTruthy();
    named('Daisy Apparel').status = 'replied'; named('Daisy Apparel').sequence_step = 1;
    expect(await run('UNSENT Daisy')).toContain('nothing to undo'); expect(named('Daisy Apparel')).toMatchObject({ status: 'replied', sequence_step: 1 });
  });
  it('is understood in its forms', () => {
    expect(parseOperatorCommand('UNSENT 3')).toEqual({ t: 'unsent', targets: ['3'] }); expect(parseOperatorCommand('unsent Zotenna Designs')).toEqual({ t: 'unsent', targets: ['n:zotenna designs'] });
    for (const t of ['unsent', 'UNSENT 1000']) expect(parseOperatorCommand(t), t).toBeNull();
  });
});

describe('an answer proves the shop was messaged, so the numbers agree', () => {
  it('REPLY, REPLIED, STOP, BOT and ORDERED all count the lead as sent, even if SENT BATCH was never typed', async () => {
    await dayOne();
    for (const t of ['REPLY Zotenna 1', 'Daisy replied', 'STOP Berrywears', 'BOT Hajiks']) await run(t, D1);
    expect(all().filter((l) => l.status !== 'queued').every((l) => l.sequence_step >= 1)).toBe(true);
    const f = await repo.funnel(); expect(f.sent).toBeGreaterThanOrEqual(f.replied);
    expect(named('Suave Empire').sequence_step).toBe(0);                                          // untouched
  });
  it('NOWA does not (it was never delivered), and a lead already at step 2 is not pulled back to 1', async () => {
    await dayOne(); await run('Suave nowa', D1); expect(named('Suave Empire').sequence_step).toBe(0);
    named('Zotenna Designs').sequence_step = 2; await run('Zotenna replied', D1); expect(named('Zotenna Designs').sequence_step).toBe(2);
  });
});

describe('a fair share from every search, so kinds of shop can be compared', () => {
  const lead = (id: string, q: string | null): Lead => ({ id, search_query: q }) as Lead;
  it('takes turns between searches, oldest first within each, and uses a search that has fewer leads up first', async () => {
    const { interleaveBySearch } = await import('../outreach/queue.js');
    const pool = [lead('f1', 'fashion'), lead('f2', 'fashion'), lead('f3', 'fashion'), lead('f4', 'fashion'), lead('p1', 'pharmacy'), lead('p2', 'pharmacy'), lead('h1', 'hardware')];
    expect(interleaveBySearch(pool, 5).map((l) => l.id)).toEqual(['f1', 'p1', 'h1', 'f2', 'p2']);
    expect(interleaveBySearch(pool, 20).map((l) => l.id)).toEqual(['f1', 'p1', 'h1', 'f2', 'p2', 'f3', 'f4']);
    expect(interleaveBySearch(pool, 0)).toEqual([]);
    expect(interleaveBySearch([lead('a', null), lead('b', null), lead('c', null)], 2).map((l) => l.id)).toEqual(['a', 'b']);          // one search (or none recorded): plain oldest-first, as before
  });
  it('the real drop gives each search its share instead of letting the biggest one use every slot', async () => {
    let i = 0; const mk = (k: string) => ({ ...raw(`${k} ${++i}`) });
    const code = () => `${'abcdefghjkmnpqrstuvwxyz'[n % 23]}${'abcdefghjkmnpqrstuvwxyz'[(n * 7) % 23]}${String(++i + n * 1000).replace(/[01]/g, '2').slice(-6).padStart(6, '2')}`;
    await ingestRaw(Array.from({ length: 30 }, () => mk('Tailor')), repo, code, 'fashion designers in Ibadan');
    await ingestRaw(Array.from({ length: 10 }, () => mk('Pharmacy')), repo, code, 'pharmacies in Ibadan');
    await ingestRaw(Array.from({ length: 10 }, () => mk('Hardware')), repo, code, 'hardware shops in Ibadan');
    const d = await buildDrop(repo, CFG({ batchSize: 12 }), D1);
    const by = (q: string) => d.leads.filter((l) => l.search_query === q).length;
    expect([by('fashion designers in Ibadan'), by('pharmacies in Ibadan'), by('hardware shops in Ibadan')]).toEqual([4, 4, 4]);
  });
});
