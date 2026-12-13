import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
vi.mock('@supabase/supabase-js', async () => { const { mem } = await import('./helpers/memDbSingleton.js'); return { createClient: () => mem }; });
vi.mock('ioredis', () => ({ Redis: class { on() { return this; } } }));
vi.mock('bullmq', () => ({ Queue: class { add = vi.fn(); upsertJobScheduler = vi.fn(); }, Worker: class { on() { return this; } }, DelayedError: class extends Error {} }));

import { mem } from './helpers/memDbSingleton.js';
import { PRICES_NGN, TRIAL_DAYS } from '../config/plans.js';
import { parseArrival } from '../lib/arrival.js';
import { loadOutreachConfig, type OutreachConfig } from '../outreach/config.js';
import { ingestRaw } from '../outreach/ingest.js';
import { buildDrop, statsText, summariseActivation, activationLines } from '../outreach/queue.js';
import { parseOperatorCommand, runOperatorCommand } from '../outreach/commands.js';
import { extractOutreachCode, markLeadConvertedFromText } from '../outreach/convert.js';
import { chatLink, parseReplyKey, replyText, setupLinkFor } from '../outreach/replies.js';
import { supabaseRepo, type ConvertedLead } from '../outreach/repo.js';
import type { Lead, RawLead } from '../outreach/types.js';

const repo = supabaseRepo();
const CFG = (over: Partial<OutreachConfig> = {}): OutreachConfig => ({ ...loadOutreachConfig({ OUTREACH_ENABLED: 'true', OUTREACH_OPERATOR_PHONE: '2348090000001', OUTREACH_LINK_BASE: 'https://bot.mybiz.ng', APIFY_API_TOKEN: 'tok', OUTREACH_TARGETS: 'pharmacies in Ibadan', WHATSAPP_DISPLAY_NUMBER: '2348000000000' }), ...over });
const NOW = new Date('2026-12-12T07:30:00Z');
let n = 0;
const raw = (): RawLead => { n++; return { business_name: `Shop ${n}`, category: 'Pharmacy', city_area: 'Bodija', raw_phone: `0803 12${String(30000 + n).padStart(5, '0')}`, source_platform: 'google_maps', source_ref: `place${n}`, last_active_signal: null }; };
const leads = () => (mem.tables.outreach_leads ?? []) as Lead[];
async function seed(count: number) { let i = 0; await ingestRaw(Array.from({ length: count }, raw), repo, () => `${'abcdefghjkmnpqrstuvwxyz'[n % 23]}${'abcdefghjkmnpqrstuvwxyz'[(n * 7) % 23]}${String(++i + n * 1000).replace(/[01]/g, '2').slice(-6).padStart(6, '2')}`); }
const signup = async (phone: string) => { const { createBusiness } = await import('../db/supabase.js'); return createBusiness(phone, 'Ade Pharmacy', 'Ade'); };
const cmd = (t: string) => { const c = parseOperatorCommand(t); if (!c) throw new Error(`not a command: ${t}`); return c; };
const run = (t: string, cfg = CFG()) => runOperatorCommand(cmd(t), repo, cfg, NOW);
const decodedText = (url: string) => decodeURIComponent(url.split('?text=')[1]!);

beforeEach(() => { mem.reset(); n = 0; });

describe('attribution: the lead code inside the first message', () => {
  it('reads the code from "#outreach <code>" and nothing else', () => {
    expect(extractOutreachCode('Hi #outreach k7m2p9xa')).toBe('k7m2p9xa');
    expect(extractOutreachCode('Help me track who owes me #OUTREACH K7M2P9XA')).toBe('k7m2p9xa');
    for (const t of ['Hi #outreach', 'Hi #outreach abc', 'Hi #fb k7m2p9xa', 'Hi k7m2p9xa', 'Hi #outreach k7m2p9x1', 'Hi #outreach k7m2p9xabc', '']) expect(extractOutreachCode(t), t).toBeNull();
  });
  it('every setup link we hand out is read back as the outreach channel AND the lead code; the owed-money link also picks the debt hook', () => {
    for (const key of ['yes', '1', '2'] as const) {
      const link = setupLinkFor({ code: 'k7m2p9xa' }, '2348000000000', key)!;
      expect(link.startsWith('https://wa.me/2348000000000?text=')).toBe(true);
      const text = decodedText(link);
      expect(extractOutreachCode(text)).toBe('k7m2p9xa');
      expect(parseArrival(text).source).toBe('outreach');
      if (key === '2') expect(parseArrival(text).hook).toBe('debt');
    }
    expect(setupLinkFor({ code: 'k7m2p9xa' }, null)).toBeNull();
  });
  it('signing up from a DIFFERENT phone than the one on Google Maps still converts that lead, with the shop and the owner attached', async () => {
    await seed(2); const lead = leads()[0]!;
    const biz = await signup('2347011112222');
    expect(await markLeadConvertedFromText(`Hi #outreach ${lead.code}`, '2347011112222', biz.id)).toBe(1);
    expect(leads()[0]).toMatchObject({ status: 'converted', converted_business_id: biz.id, next_followup_at: null }); expect(leads()[0]!.converted_user_id).toBeTruthy(); expect(leads()[0]!.converted_at).toBeTruthy();
    expect(leads()[1]!.status).toBe('queued');
  });
  it('does nothing for an unknown code, no code, an opted-out lead, or a lead that is already converted; and never throws if the tables are missing', async () => {
    await seed(3); const [a, b, c] = leads() as [Lead, Lead, Lead];
    b.status = 'opted_out'; c.status = 'converted'; c.converted_business_id = 'earlier';
    const biz = await signup('2347011112222');
    expect(await markLeadConvertedFromText('Hi #outreach qqqqqqqq', '2347011112222', biz.id)).toBe(0);
    expect(await markLeadConvertedFromText('Hi #outreach', '2347011112222', biz.id)).toBe(0);
    expect(await markLeadConvertedFromText(`Hi #outreach ${b.code}`, '2347011112222', biz.id)).toBe(0);
    expect(await markLeadConvertedFromText(`Hi #outreach ${c.code}`, '2347011112222', biz.id)).toBe(0);
    expect([a.status, b.status, c.status, c.converted_business_id]).toEqual(['queued', 'opted_out', 'converted', 'earlier']);
    mem.failTables.add('outreach_leads');
    expect(await markLeadConvertedFromText(`Hi #outreach ${a.code}`, '2347011112222', biz.id)).toBe(0);
  });
});

describe('REPLY: the next message to send, ready to tap', () => {
  it('is understood in its forms, and "REPLIED 3" still means what it did', () => {
    expect(parseOperatorCommand('REPLY 3 1')).toEqual({ t: 'reply', target: '3', key: '1' });
    expect(parseOperatorCommand('reply 12 2.')).toEqual({ t: 'reply', target: '12', key: '2' });
    expect(parseOperatorCommand('Reply 3 Yes')).toEqual({ t: 'reply', target: '3', key: 'yes' });
    expect(parseOperatorCommand('reply 3 link')).toEqual({ t: 'reply', target: '3', key: 'yes' });
    expect(parseOperatorCommand('reply 3 price')).toEqual({ t: 'reply', target: '3', key: 'price' });
    expect(parseOperatorCommand('reply 3')).toEqual({ t: 'reply', target: '3', key: null });
    expect(parseOperatorCommand('reply 3 blah')).toEqual({ t: 'reply', target: '3', key: null });
    expect(parseOperatorCommand('reply k7m2p9xa 1')).toEqual({ t: 'reply', target: 'k7m2p9xa', key: '1' });
    for (const t of ['reply', 'reply hello 1', 'reply 3 1 2', 'replying 3 1']) expect(parseOperatorCommand(t), t).toBeNull();
    expect(parseOperatorCommand('REPLIED 3')).toEqual({ t: 'replied', targets: ['3'] });
    expect(parseReplyKey('1')).toBe('1'); expect(parseReplyKey('nope')).toBeNull(); expect(parseReplyKey(undefined)).toBeNull();
  });
  it('REPLY 1 gives the profit answer with their name, a one-tap chat link with that text typed, and stops follow-ups', async () => {
    await seed(2); await buildDrop(repo, CFG(), NOW); const lead = leads()[0]!;
    const out = await run('REPLY 1 1');
    expect(out).toContain('Shop 1'); expect(out).toContain('what you really made today and this week after expenses'); expect(out).toContain(`free for ${TRIAL_DAYS} days`);
    const link = out.match(/https:\/\/wa\.me\/\S+/)![0];
    expect(link.startsWith(`https://wa.me/${lead.phone_e164}?text=`)).toBe(true);
    expect(decodedText(link)).toBe(replyText('1', lead, '2348000000000'));
    expect(out).toContain('Marked as replied');
    expect(leads()[0]!.status).toBe('replied'); expect(leads()[0]!.next_followup_at).toBeNull();
    expect(leads()[1]!.status).toBe('queued');
  });
  it('REPLY 2 is about customers who owe; REPLY yes carries the lead\'s own code in the setup link; REPLY who / how / price answer those questions', async () => {
    await seed(1); await buildDrop(repo, CFG(), NOW); const lead = leads()[0]!;
    expect(await run('REPLY 1 2')).toContain('who owes you');
    const yes = await run('REPLY 1 yes');
    const setup = yes.match(/https:\/\/wa\.me\/2348000000000\?text=\S+/)![0];
    expect(extractOutreachCode(decodedText(setup))).toBe(lead.code);
    expect(await run('REPLY 1 who')).toContain('I found your business on Google Maps');
    expect(await run('REPLY 1 how')).toContain('Reply STOP and I will not message you again');
    const price = await run('REPLY 1 price');
    expect(price).toContain(`N${PRICES_NGN.starter_5k.monthly.toLocaleString('en-NG')} a month`); expect(price).toContain(`N${PRICES_NGN.starter_5k.annual.toLocaleString('en-NG')} a year`);
  });
  it('REPLY no says goodbye AND opts them out for good', async () => {
    await seed(1); await buildDrop(repo, CFG(), NOW);
    const out = await run('REPLY 1 no');
    expect(out).toContain('I will not message you again'); expect(out).toContain('never be messaged again');
    expect(leads()[0]).toMatchObject({ status: 'opted_out', opt_out_reason: 'not interested', next_followup_at: null });
  });
  it('REPLY with no answer shows the choices and changes nothing', async () => {
    await seed(1); await buildDrop(repo, CFG(), NOW);
    const out = await run('REPLY 1');
    expect(out).toContain('REPLY 1 1'); expect(out).toContain('REPLY 1 no'); expect(out).not.toContain('wa.me');
    expect(leads()[0]!.status).toBe('queued');
  });
  it('never gives a message for someone who opted out or is not on WhatsApp; a signed-up shop is left alone; a wrong number is explained', async () => {
    await seed(3); await buildDrop(repo, CFG(), NOW);
    leads()[0]!.status = 'opted_out'; leads()[1]!.status = 'converted'; leads()[2]!.status = 'no_whatsapp';
    const a = await run('REPLY 1 1'); expect(a).toContain('asked not to be messaged'); expect(a).not.toContain('wa.me');
    const b = await run('REPLY 2 1'); expect(b).toContain('already a Unbarmore shop'); expect(leads()[1]!.status).toBe('converted');
    const c = await run('REPLY 3 1'); expect(c).toContain('not on WhatsApp'); expect(c).not.toContain('wa.me');
    expect(await run('REPLY 99 1')).toContain('could not find');
  });
  it('the texts are plain: no emoji, no symbols that some phones turn into "?" boxes, no invented claims', () => {
    const lead = { code: 'k7m2p9xa', business_name: 'Ade Pharmacy', phone_e164: '2348031234567' } as Lead;
    for (const k of ['1', '2', 'yes', 'who', 'how', 'price', 'no'] as const) {
      const t = replyText(k, lead, '2348000000000');
      expect(t, k).not.toMatch(/[^\x09\x0A\x20-\x7E]/);
      expect(t, k).not.toMatch(/most owners|testimonial|guarantee|closing (?:this|soon)|only \d+ (?:spots|slots)/i);
      expect(chatLink(lead, t).startsWith('https://wa.me/2348031234567?text=')).toBe(true);
    }
  });
});

describe('activation: did the shops that signed up actually start using it?', () => {
  const day = 86_400_000, T = new Date('2026-12-20T09:00:00Z');
  const row = (name: string, daysAgo: number, firstEntryAfterDays: number | null): ConvertedLead => ({ name, phone: '2348031112222', convertedAt: new Date(T.getTime() - daysAgo * day).toISOString(), firstEntryAt: firstEntryAfterDays === null ? null : new Date(T.getTime() - (daysAgo - firstEntryAfterDays) * day).toISOString() });
  it('counts a first confirmed entry inside 7 days as activated; someone still inside the week as waiting; the rest as quiet (a late first entry does not count)', () => {
    const a = summariseActivation([row('Quick', 10, 2), row('Edge', 10, 7), row('Late', 10, 9), row('Never', 10, null), row('New', 3, null), row('NewButDone', 3, 1)], T);
    expect(a).toMatchObject({ signedUp: 6, activated: 3, waiting: 1 });
    expect(a.quiet.map((q) => q.name)).toEqual(['Late', 'Never']);
  });
  it('shows nothing before anyone has signed up; otherwise the numbers and who to nudge (at most 5)', () => {
    expect(activationLines(summariseActivation([], T))).toEqual([]);
    const lines = activationLines(summariseActivation(Array.from({ length: 7 }, (_v, i) => row(`Quiet ${i}`, 12, null)), T)).join('\n');
    expect(lines).toContain('Signed up 7 · Logged a first entry 0 (0%) · Still in their first week 0 · Quiet after a week 7');
    expect(lines.match(/• Quiet/g)).toHaveLength(5);
  });
  it('reads the FIRST confirmed entry of each converted shop (not pending, not undone, not another shop\'s)', async () => {
    await seed(3); const [a, b, c] = leads() as [Lead, Lead, Lead];
    Object.assign(a, { status: 'converted', converted_business_id: 'b1', converted_at: '2026-12-01T10:00:00Z' });
    Object.assign(b, { status: 'converted', converted_business_id: 'b2', converted_at: '2026-12-02T10:00:00Z' });
    c.status = 'replied';
    mem.tables.transactions = [
      { id: 't1', business_id: 'b1', status: 'confirmed', confirmed_at: '2026-12-04T10:00:00Z' },
      { id: 't2', business_id: 'b1', status: 'confirmed', confirmed_at: '2026-12-03T10:00:00Z' },
      { id: 't3', business_id: 'b1', status: 'pending_confirm', confirmed_at: null },
      { id: 't4', business_id: 'b2', status: 'undone', confirmed_at: '2026-12-03T10:00:00Z' },
      { id: 't5', business_id: 'b9', status: 'confirmed', confirmed_at: '2026-12-03T10:00:00Z' },
    ];
    const rows = await repo.convertedWithFirstEntry();
    expect(rows.map((r) => [r.name, r.firstEntryAt])).toEqual([['Shop 1', '2026-12-03T10:00:00Z'], ['Shop 2', null]]);
  });
  it('OUTREACH STATS shows the block, and still answers if the transactions table cannot be read', async () => {
    await seed(2); const [a, b] = leads() as [Lead, Lead];
    Object.assign(a, { status: 'converted', converted_business_id: 'b1', converted_at: '2026-12-10T10:00:00Z' });
    Object.assign(b, { status: 'converted', converted_business_id: 'b2', converted_at: '2026-12-10T11:00:00Z' });
    mem.tables.transactions = [{ id: 't1', business_id: 'b1', status: 'confirmed', confirmed_at: '2026-12-11T10:00:00Z' }];
    const out = await run('OUTREACH STATS');
    expect(out).toContain('Signed up 2 · Logged a first entry 1 (50%) · Still in their first week 1 · Quiet after a week 0');
    mem.failTables.add('transactions');
    expect(await run('OUTREACH STATS')).toContain('Outreach stats');
  });
  it('the stats text has no activation block when nobody has signed up', () => {
    const f = { queued: 1, active: 0, sent: 0, opened: 0, replied: 0, converted: 0, optedOut: 0, noWhatsapp: 0, completed: 0, total: 1 };
    expect(statsText(f, 20, [], undefined, summariseActivation([], NOW))).not.toContain('After signup');
  });
});
