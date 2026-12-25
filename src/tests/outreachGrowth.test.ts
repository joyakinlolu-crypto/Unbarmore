import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// These tests describe the three-troubles question; the clarity question (from OUTREACH_CLARITY_FROM) has its own tests below, with fixed dates.
process.env.OUTREACH_CLARITY_FROM = '2099-01-01';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
vi.mock('@supabase/supabase-js', async () => { const { mem } = await import('./helpers/memDbSingleton.js'); return { createClient: () => mem }; });
vi.mock('ioredis', () => ({ Redis: class { on() { return this; } } }));
vi.mock('bullmq', () => ({ Queue: class { add = vi.fn(); upsertJobScheduler = vi.fn(); }, Worker: class { on() { return this; } }, DelayedError: class extends Error {} }));

import { mem } from './helpers/memDbSingleton.js';
import { PRICES_NGN, TRIAL_DAYS } from '../config/plans.js';
import { parseArrival } from '../lib/arrival.js';
import { acenookReply } from '../outreach/acenook.js';
import { loadOutreachConfig, type OutreachConfig } from '../outreach/config.js';
import { ingestRaw } from '../outreach/ingest.js';
import { buildDrop, statsText, summariseActivation, activationLines } from '../outreach/queue.js';
import { COMMAND_HINT, dueMorning, parseOperatorCommand, runOperatorCommand } from '../outreach/commands.js';
import { maybeOperatorCommand } from '../outreach/jobs.js';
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
const tapRoute = async (url: string, cfg = CFG()) => {
  const Fastify = (await import('fastify')).default; const { registerOutreachRoutes } = await import('../outreach/routes.js');
  const app = Fastify(); registerOutreachRoutes(app, { repo, cfg: () => cfg, now: () => NOW }); await app.ready();
  return app.inject({ method: 'GET', url, headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 13) Chrome/120 Mobile Safari/537.36' } });
};

beforeEach(() => { mem.reset(); n = 0; });

describe('attribution: the lead code inside the first message', () => {
  it('reads the code from "#outreach <code>" and nothing else', () => {
    expect(extractOutreachCode('Hi #outreach k7m2p9xa')).toBe('k7m2p9xa');
    expect(extractOutreachCode('Help me track who owes me #OUTREACH K7M2P9XA')).toBe('k7m2p9xa');
    for (const t of ['Hi #outreach', 'Hi #outreach abc', 'Hi #fb k7m2p9xa', 'Hi k7m2p9xa', 'Hi #outreach k7m2p9x1', 'Hi #outreach k7m2p9xabc', '']) expect(extractOutreachCode(t), t).toBeNull();
  });
  it('every setup link we hand out is read back as the outreach channel AND the lead code; the owed-money link also picks the debt hook', () => {
    for (const key of ['yes', 'profit', 'debts', 'alert', 'prices', 'asked', 'receipt'] as const) {
      const link = setupLinkFor({ code: 'k7m2p9xa' }, '2348000000000', key)!;
      expect(link.startsWith('https://wa.me/2348000000000?text=')).toBe(true);
      const text = decodedText(link);
      expect(extractOutreachCode(text)).toBe('k7m2p9xa');
      expect(parseArrival(text).source).toBe('outreach');
      expect(parseArrival(text).hook).toBe({ yes: 'generic', profit: 'clarity', debts: 'debt', alert: 'alert', prices: 'prices', asked: 'asked', receipt: 'receipt' }[key]);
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
    for (const t of ['reply', 'replying 3 1', 'reply 12']) if (t !== 'reply 12') expect(parseOperatorCommand(t), t).toBeNull();
    expect(parseOperatorCommand('REPLIED 3')).toEqual({ t: 'replied', targets: ['3'] });
    expect(parseReplyKey('1')).toBe('1'); expect(parseReplyKey('nope')).toBeNull(); expect(parseReplyKey(undefined)).toBeNull();
  });
  it('REPLY 1 gives the profit answer with their name, a one-tap chat link with that text typed, and stops follow-ups', async () => {
    await seed(2); await buildDrop(repo, CFG(), NOW); const lead = leads()[0]!;
    const out = await run('REPLY 1 profit');
    expect(out).toContain('Shop 1'); expect(out).toContain('send Unbarmore one sale and one expense'); expect(out).toContain('It tells you what you actually made'); expect(out).toContain(`free for ${TRIAL_DAYS} days`);
    const tap = out.match(/https:\/\/bot\.mybiz\.ng\/o\S+/)![0];
    expect(tap).toBe(`https://bot.mybiz.ng/o/${lead.code}/profit`);      // short and clean, never the long encoded WhatsApp address
    expect(out.split('\n').find((l) => l.startsWith('https://bot.mybiz.ng'))).toBe(tap);      // the TAP line is the short one (the setup link sits inside the message text itself)
    const hop = await tapRoute(`/o/${lead.code}/profit`);
    expect(hop.statusCode).toBe(302); expect(String(hop.headers.location).startsWith(`https://wa.me/${lead.phone_e164}?text=`)).toBe(true);
    expect(decodedText(String(hop.headers.location))).toBe(replyText('profit', lead, '2348000000000'));
    expect(out).toContain('Marked as replied');
    expect(leads()[0]!.status).toBe('replied'); expect(leads()[0]!.next_followup_at).toBe(dueMorning(NOW, 2));      // one check-in, two mornings later, if they never ask for the link
    expect(out).toContain('one gentle check-in comes back');
    expect(leads()[1]!.status).toBe('queued');
  });
  it('REPLY 2 is about customers who owe; REPLY yes carries the lead\'s own code in the setup link; REPLY who / how / price answer those questions', async () => {
    await seed(1); await buildDrop(repo, CFG(), NOW); const lead = leads()[0]!;
    expect(await run('REPLY 1 debts')).toContain('Ngozi owes me 15k');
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
    for (const k of ['1', '2', '3', 'profit', 'debts', 'alert', 'prices', 'balance', 'asked', 'receipt', 'both', 'customers', 'fine', 'yes', 'who', 'how', 'price', 'no', 'nudge'] as const) {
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

describe('commands typed loosely on a phone', () => {
  const same = (text: string, expected: unknown) => expect(parseOperatorCommand(text), text).toEqual(expected);
  it('"No 4 replied" and its relatives mean REPLIED 4', () => {
    for (const t of ['No 4 replied', 'no. 4 replied', '4 replied', 'Lead 4 has replied', 'number 4 don replied!', '#4 answered', 'shop 4 responded', 'replied 4', 'REPLIED 4']) same(t, { t: 'replied', targets: ['4'] });
    same('3 and 5 replied', { t: 'replied', targets: ['3', '5'] });
    same('1, 2, 2 replied', { t: 'replied', targets: ['1', '2'] });
  });
  it('no WhatsApp, not interested, stopped and sent, in plain words', () => {
    for (const t of ['7 no whatsapp', 'No whatsapp 7', '7 is not on whatsapp', 'NOWA 7', '7 without whatsapp']) same(t, { t: 'nowa', targets: ['7'] });
    same('2 not interested', { t: 'stop', targets: ['2'], reason: 'not interested' });
    same('not interested 2', { t: 'stop', targets: ['2'], reason: 'not interested' });
    same('5 stopped', { t: 'stop', targets: ['5'], reason: '' });
    same('5 stop', { t: 'stop', targets: ['5'], reason: '' });
    same('3 and 7 sent', { t: 'sent', mode: 'targets', targets: ['3', '7'] });
    same('STOP 5 asked me to stop', { t: 'stop', targets: ['5'], reason: 'asked me to stop' });   // the exact form is unchanged
  });
  it('never guesses: other words, mixed actions, no number, codes and ordinary bookkeeping are not commands', () => {
    for (const t of ['Customer 4 replied that she will pay tomorrow', '4 replied and 5 stop', 'replied', 'no replied', 'sent 5k to supplier', 'sold 3 shirts for 5000', 'I sent 5000', 'Hello', 'stop', '4 1000 replied', '9999 replied']) expect(parseOperatorCommand(t), t).toBeNull();
  });
  it('through the operator hook: "No 4 replied" marks lead 4 as replied; an attempt it cannot read gets a hint; chat and other phones are untouched', async () => {
    await seed(5); await buildDrop(repo, CFG(), NOW);
    const OP = '2348090000001';
    const env = { OUTREACH_ENABLED: 'true', OUTREACH_OPERATOR_PHONE: OP, OUTREACH_LINK_BASE: 'https://bot.mybiz.ng', WHATSAPP_DISPLAY_NUMBER: '2348000000000' };
    const none = async () => undefined;
    expect(await maybeOperatorCommand(OP, 'No 4 replied', env, none)).toContain('1 marked as replied');
    expect(leads().find((l) => l.drop_no === 4)!.status).toBe('replied');
    expect(leads().filter((l) => l.status === 'replied')).toHaveLength(1);
    expect(await maybeOperatorCommand(OP, 'Customer 3 replied she will pay tomorrow', env, none)).toBe(COMMAND_HINT);
    expect(await maybeOperatorCommand(OP, 'sold 3 shirts for 5000', env, none)).toBeNull();
    expect(await maybeOperatorCommand('2348031234567', 'No 4 replied', env, none)).toBeNull();
    expect(await maybeOperatorCommand('2348031234567', 'Customer 3 replied she will pay tomorrow', env, none)).toBeNull();
    expect(leads().filter((l) => l.status === 'replied')).toHaveLength(1);
  });
});

describe('the check-in for someone who answered but never asked for the link', () => {
  const day = 86_400_000;
  const answered = async (key: string) => { await seed(3); await buildDrop(repo, CFG(), NOW); await run(`REPLY 1 ${key}`); return leads()[0]!; };
  it('is scheduled by REPLY 1, 2, who and price; NOT by yes, how, no, or the older REPLIED', async () => {
    for (const k of ['1', '2', 'who', 'price']) { mem.reset(); n = 0; expect((await answered(k)).next_followup_at, k).toBe(dueMorning(NOW, 2)); }
    for (const k of ['yes', 'how', 'no']) { mem.reset(); n = 0; expect((await answered(k)).next_followup_at, k).toBeNull(); }
    mem.reset(); n = 0; await seed(2); await buildDrop(repo, CFG(), NOW); await run('REPLIED 1'); expect(leads()[0]).toMatchObject({ status: 'replied', next_followup_at: null });
  });
  it('is not due before its morning, then comes back in the drop FIRST, with its own plain message and the opt-out line', async () => {
    await answered('1');
    expect((await buildDrop(repo, CFG(), new Date(NOW.getTime() + day))).leads.map((l) => l.status)).not.toContain('replied');   // the next day: not yet
    const d = await buildDrop(repo, CFG(), new Date(NOW.getTime() + 3 * day));
    expect(d.leads[0]).toMatchObject({ status: 'replied', drop_no: 1 }); expect(d.nudges).toBe(1);
    expect(d.text).toContain('Answered, not signed up yet (1)'); expect(d.text).toContain(`https://bot.mybiz.ng/o/${leads()[0]!.code}`);
    const t = replyText('nudge', leads()[0]!, '2348000000000');
    expect(t).toContain('Did you get a chance to try Unbarmore'); expect(t).toContain(`%23outreach%20${leads()[0]!.code}`); expect(t).toContain('Reply STOP and I won\'t message you again.'); expect(t).toContain(`free for ${TRIAL_DAYS} days`);
  });
  it('the short link opens their chat with the check-in typed (and counts as opened); a replied lead with no check-in pending gets no redirect', async () => {
    const lead = await answered('1');
    const Fastify = (await import('fastify')).default; const { registerOutreachRoutes } = await import('../outreach/routes.js');
    const app = Fastify(); registerOutreachRoutes(app, { repo, cfg: () => CFG(), now: () => new Date(NOW.getTime() + 3 * day) }); await app.ready();
    const r = await app.inject({ method: 'GET', url: `/o/${lead.code}`, headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 13) Chrome/120 Mobile Safari/537.36' } });
    expect(r.statusCode).toBe(302); expect(decodeURIComponent(String(r.headers.location).split('?text=')[1])).toBe(replyText('nudge', lead, '2348000000000')); expect(leads()[0]!.last_opened_at).toBeTruthy();
    lead.next_followup_at = null;
    const r2 = await app.inject({ method: 'GET', url: `/o/${lead.code}`, headers: { 'user-agent': 'Mozilla/5.0 Chrome/120' } });
    expect(r2.statusCode).toBe(200); expect(r2.headers.location).toBeUndefined();
  });
  it('SENT BATCH after sending it ends the check-in: it never comes back; a miss (not sent) comes back tomorrow', async () => {
    await answered('1'); const later = new Date(NOW.getTime() + 3 * day);
    await buildDrop(repo, CFG(), later); leads()[0]!.last_opened_at = later.toISOString();
    const out = await runOperatorCommand(cmd('SENT BATCH'), repo, CFG(), later);
    expect(out).toContain('Marked 1 as sent'); expect(leads()[0]).toMatchObject({ status: 'replied', next_followup_at: null });
    expect((await buildDrop(repo, CFG(), new Date(later.getTime() + day))).leads.map((l) => l.status)).not.toContain('replied');
    mem.reset(); n = 0; await answered('2');
    await buildDrop(repo, CFG(), later);                                   // dropped, but not opened and not sent
    const again = await buildDrop(repo, CFG(), new Date(later.getTime() + day));
    expect(again.leads.map((l) => l.status)).toContain('replied');
  });
  it('someone who signed up, opted out or asked for the link meanwhile is never nudged; REPLY nudge records it by hand', async () => {
    await seed(3); await buildDrop(repo, CFG(), NOW); await run('REPLY 1 1'); await run('REPLY 2 1'); await run('REPLY 3 1');
    leads()[0]!.status = 'converted'; leads()[1]!.status = 'opted_out'; await run('REPLY 3 yes');
    expect((await buildDrop(repo, CFG(), new Date(NOW.getTime() + 3 * day))).leads.map((l) => l.status)).not.toContain('replied');
    mem.reset(); n = 0; await answered('1'); expect(await run('REPLY 1 nudge')).toContain('Check-in recorded');
    expect(leads()[0]).toMatchObject({ status: 'replied', next_followup_at: null });
  });
});

describe('the tap link REPLY gives you is short and clean', () => {
  it('REPLY output carries /o/<code>/<answer> for every answer, and none of the long encoded text', async () => {
    await seed(1); await buildDrop(repo, CFG(), NOW); const lead = leads()[0]!;
    for (const key of ['1', '2', 'yes', 'who', 'how', 'price', 'nudge']) {
      mem.reset(); n = 0; await seed(1); await buildDrop(repo, CFG(), NOW);
      const out = await run(`REPLY 1 ${key}`);
      expect(out, key).toContain(`https://bot.mybiz.ng/o/${leads()[0]!.code}/${key}`);
      expect(out.split('\n').filter((l) => /^https?:\/\/\S+$/.test(l)).every((l) => l.length < 60), key).toBe(true);     // every link on its own line is short
    }
    void lead;
  });
  it('with no real server address set, it falls back to the long link rather than giving nothing', async () => {
    await seed(1); await buildDrop(repo, CFG(), NOW);
    const out = await run('REPLY 1 1', CFG({ linkBase: null }));
    expect(out).toContain(`https://wa.me/${leads()[0]!.phone_e164}?text=`);
  });
  it('each answer opens the right chat with the right text; unknown answers and codes are a plain 404', async () => {
    await seed(1); const lead = leads()[0]!;
    for (const key of ['1', '2', 'yes', 'who', 'how', 'price', 'nudge'] as const) {
      const r = await tapRoute(`/o/${lead.code}/${key}`);
      expect(r.statusCode, key).toBe(302); expect(decodedText(String(r.headers.location)), key).toBe(replyText(key, lead, '2348000000000'));
    }
    for (const url of [`/o/${lead.code}/banana`, '/o/zzzzzzzz/1', '/o/short/1', `/o/${lead.code}/`]) expect((await tapRoute(url)).statusCode, url).toBe(404);
    expect((await tapRoute(`/o/${lead.code}/1`, CFG({ enabled: false }))).statusCode).toBe(404);
  });
  it('gives nothing for someone who opted out (except the goodbye after "no"), is not on WhatsApp, or already signed up', async () => {
    await seed(3); const [a, b, c] = leads() as [Lead, Lead, Lead];
    a.status = 'opted_out'; b.status = 'no_whatsapp'; c.status = 'converted';
    for (const l of [a, b, c]) { const r = await tapRoute(`/o/${l.code}/1`); expect(r.statusCode).toBe(200); expect(r.headers.location).toBeUndefined(); }
    expect((await tapRoute(`/o/${a.code}/yes`)).headers.location).toBeUndefined();
    expect((await tapRoute(`/o/${a.code}/no`)).statusCode).toBe(302);        // the polite goodbye to someone who just said no
    expect((await tapRoute(`/o/${b.code}/no`)).headers.location).toBeUndefined();
  });
});

describe('shops by NAME, and shops with an auto-reply bot', () => {
  const day = 86_400_000;
  const NAMES = ["Jady's Cute Clothingline", 'Ade Fabrics', 'Ade', 'Mobeth Couture', 'Trends Fashion', 'Trends Fashion Hub'];
  async function dropped(when = NOW) { await seed(6); leads().forEach((l, i) => { l.business_name = NAMES[i]!; }); await buildDrop(repo, CFG(), when); }
  const named = (name: string) => leads().find((l) => l.business_name === name)!;
  const hook = (text: string) => maybeOperatorCommand('2348090000001', text, { OUTREACH_ENABLED: 'true', OUTREACH_OPERATOR_PHONE: '2348090000001', OUTREACH_LINK_BASE: 'https://bot.mybiz.ng', WHATSAPP_DISPLAY_NUMBER: '2348000000000' }, async () => undefined);

  it('BOT is understood in its forms: BOT 6, BOT Jady, "6 bot", "6 auto reply bot", "Jady bot"', () => {
    expect(parseOperatorCommand('BOT 6')).toEqual({ t: 'bot', targets: ['6'] });
    expect(parseOperatorCommand('bot 6 7')).toEqual({ t: 'bot', targets: ['6', '7'] });
    expect(parseOperatorCommand('BOT Jady')).toEqual({ t: 'bot', targets: ['n:jady'] });
    for (const t of ['6 bot', '6 is an auto reply bot', '6 auto-reply bot', 'No 6 autoreply']) expect(parseOperatorCommand(t), t).toEqual({ t: 'bot', targets: ['6'] });
    expect(parseOperatorCommand('Jady bot')).toEqual({ t: 'bot', targets: ['n:jady'] });
    for (const t of ['bot', 'BOT 1000', 'bot 6 and 7 replied']) expect(parseOperatorCommand(t), t).toBeNull();
  });
  it('BOT stops that shop for good with the reason saved, and OUTREACH STATS counts them (the older STOP 6 auto-reply bot counts too)', async () => {
    await dropped();
    const out = await run('BOT 4'); expect(out).toContain('auto-reply bot'); expect(out).toContain('Mobeth Couture');
    expect(leads()[3]).toMatchObject({ status: 'opted_out', opt_out_reason: 'auto-reply bot', next_followup_at: null });
    await run('STOP 5 auto-reply bot');
    const stats = await run('OUTREACH STATS');
    expect(stats).toContain('auto-reply bot (no person to reach): 2');
    expect((await buildDrop(repo, CFG(), new Date(NOW.getTime() + day))).leads.map((l) => l.business_name)).not.toContain('Mobeth Couture');
    expect((await repo.knownPhones([leads()[3]!.phone_e164])).has(leads()[3]!.phone_e164)).toBe(true);        // never queued again
  });
  it('a name works weeks later, when the drop numbers mean other people', async () => {
    await dropped(); await run('SENT ALL');
    const later = new Date(NOW.getTime() + 20 * day);
    await seed(3); await buildDrop(repo, CFG(), later);                                  // a new day: number 1 is somebody else now
    const out = await runOperatorCommand(cmd('Jady replied'), repo, CFG(), later);
    expect(out).toContain('marked as replied'); expect(out).toContain("Jady's Cute Clothingline");
    expect(named("Jady's Cute Clothingline").status).toBe('replied');
  });
  it('finds the shop however it is typed: apostrophe or not, any case, part of the name; and by its code', async () => {
    for (const t of ['Jady replied', "Jady's replied", 'jadys cute replied', 'JADYS CUTE CLOTHINGLINE replied', 'Cute Clothingline replied']) {
      mem.reset(); n = 0; await dropped();
      const out = await run(t); expect(out, t).toContain("Jady's Cute Clothingline"); expect(named("Jady's Cute Clothingline").status, t).toBe('replied');
    }
    mem.reset(); n = 0; await dropped(); const code = named('Mobeth Couture').code;
    await run(`REPLIED ${code}`); expect(named('Mobeth Couture').status).toBe('replied');
  });
  it('REPLY, STOP, NOWA and BOT all take a name', async () => {
    await dropped();
    expect(await run('REPLY Mobeth profit')).toContain('what you actually made'); expect(named('Mobeth Couture').status).toBe('replied');
    await run('Jady not interested'); expect(named("Jady's Cute Clothingline")).toMatchObject({ status: 'opted_out' });
    await run('Trends Fashion Hub no whatsapp'); expect(named('Trends Fashion Hub').status).toBe('no_whatsapp');
    await run('BOT Ade Fabrics'); expect(named('Ade Fabrics')).toMatchObject({ status: 'opted_out', opt_out_reason: 'auto-reply bot' });
    expect(named('Ade').status).toBe('queued');                                          // the shorter name was not touched
  });
  it('an exact name beats a longer one that contains it; two possible shops are asked about, never guessed', async () => {
    await dropped();
    await run('Ade replied'); expect(named('Ade').status).toBe('replied'); expect(named('Ade Fabrics').status).not.toBe('replied');
    const out = await run('Trends replied');
    expect(out).toContain('matches 2 shops'); expect(out).toContain('Use the code'); expect(out).toContain(named('Trends Fashion').code);
    expect(named('Trends Fashion').status).not.toBe('replied'); expect(named('Trends Fashion Hub').status).not.toBe('replied');
  });
  it('a name nobody matches says so, changes nothing, and never touches a shop that was not messaged', async () => {
    await dropped(); await seed(1);                                                      // one more lead that was never dropped or sent
    const before = leads().map((l) => l.status);
    const out = await run('Nonexistent Shop replied'); expect(out).toContain('could not find'); expect(out).toContain('nonexistent shop');
    leads()[6]!.business_name = 'Never Messaged Ltd';
    expect(await run('Never Messaged replied')).toContain('could not find');
    expect(leads().map((l) => l.status)).toEqual(before);
  });
  it('"STOP reminders" and other ordinary words are not swallowed: with no shop of that name it goes on to the normal bot; "STOP Jady" is ours', async () => {
    await dropped();
    expect(await hook('STOP reminders')).toBeNull();
    expect(await hook('stop')).toBeNull();
    expect(await hook('STOP Jady')).toContain('opted out');
    expect(await hook('No Mobeth replied')).toContain('marked as replied');
    expect(await hook('Nonexistent Shop replied')).toContain('could not find');          // a clear answer, not a silent pass-through
  });
});

describe('the answers read as help, not as an advert', () => {
  const lead = { code: 'k7m2p9xa', business_name: 'Jady Cute Clothingline', phone_e164: '2348031234567' } as Lead;
  const link = (k: 'yes' | 'profit' | 'debts' | 'alert' | 'prices' | 'balance' | 'asked' | 'receipt' | 'customers' = 'yes') => setupLinkFor(lead, '2348000000000', k)!;
  it('REPLY 1, 2 and price put the link in the SAME message with one small thing to try, and no question that costs a round trip', () => {
    for (const k of ['profit', 'debts', 'alert', 'prices', 'balance', 'asked', 'receipt', 'both', 'customers', 'price'] as const) {
      const t = replyText(k, lead, '2348000000000');
      expect(t, k).toContain(link(k === 'both' ? 'alert' : k === 'price' ? 'yes' : k)); expect(t, k).toContain(`free for ${TRIAL_DAYS} days`); expect(t, k).not.toMatch(/Want the|Do you want|\?$/);
      expect(t, k).not.toMatch(/Unbarmore helps|we help|our app|sign up now|limited|hurry|discount|best in/i);
    }
    expect(replyText('profit', lead, '2348000000000')).toContain('"sold 2 bags 30k, bought fuel 4k"');
    expect(replyText('debts', lead, '2348000000000')).toContain('"Ngozi owes me 15k for the lace"');
  });
  it('the link in the owed-money answer carries the owed-money opener, so the new shop lands on the debt help; every link carries the lead code', () => {
    expect(parseArrival(decodedText(link('debts'))).hook).toBe('debt');
    expect(parseArrival(decodedText(link('profit'))).hook).toBe('clarity');      // the profit answer lands on "tell me your last sale", the very thing it asked them to try
    expect(parseArrival(decodedText(link('yes'))).hook).toBe('generic');
    for (const k of ['profit', 'debts', 'alert', 'prices', 'balance', 'asked', 'receipt', 'price', 'nudge'] as const) expect(replyText(k, lead, '2348000000000'), k).toContain('%23outreach%20k7m2p9xa');
  });
  it('with no bot number set the answers still read well: they offer to send the link instead of showing a broken one', () => {
    for (const k of ['1', '2', 'both', 'customers', 'price'] as const) { const t = replyText(k, lead, null); expect(t, k).toContain('Reply YES and I will send you the 2-minute setup link'); expect(t, k).not.toContain('wa.me'); }
  });
  it('the check-in is a friendly "did you try it?" with the link again, and the STOP line', () => {
    const t = replyText('nudge', lead, '2348000000000');
    expect(t).toContain('Did you get a chance to try Unbarmore?'); expect(t).toContain(link()); expect(t).toContain("Reply STOP and I won't message you again.");
  });
});

describe('the shop name first, then "Reply 1" (as typed from a screenshot)', () => {
  it('understands "Jady\'s Cute Clothingline Reply 1" and its relatives', () => {
    expect(parseOperatorCommand("Jady's Cute Clothingline Reply 1")).toEqual({ t: 'reply', target: "n:jady's cute clothingline", key: '1' });
    expect(parseOperatorCommand('jady reply 2')).toEqual({ t: 'reply', target: 'n:jady', key: '2' });
    expect(parseOperatorCommand('Mobeth Couture reply price.')).toEqual({ t: 'reply', target: 'n:mobeth couture', key: 'price' });
    expect(parseOperatorCommand('Mobeth reply yes')).toEqual({ t: 'reply', target: 'n:mobeth', key: 'yes' });
    for (const t of ['Jady reply', 'Jady reply banana', 'a b reply 1', '4 reply 1', 'Customer said please reply 1 or 2 today']) expect(parseOperatorCommand(t), t).toBeNull();
  });
  it('replies to the right shop from that wording', async () => {
    await seed(2); await buildDrop(repo, CFG(), NOW); leads()[0]!.business_name = "Jady's Cute Clothingline";
    const out = await run("Jady's Cute Clothingline Reply profit");
    expect(out).toContain('send Unbarmore one sale and one expense'); expect(leads()[0]!.status).toBe('replied'); expect(leads()[1]!.status).toBe('queued');
  });
  it('the hint for an unreadable attempt shows the name forms', () => { expect(COMMAND_HINT).toContain('REPLY Jady 1'); });
});

describe('"1 and 2": they have both problems', () => {
  it('REPLY both / all / 12 is understood, in the name-first form too', () => {
    for (const w of ['both', '12', '1 2', '1 and 2', '1&2', '2,1', '1 + 2']) { expect(parseOperatorCommand(`REPLY 3 ${w}`), w).toEqual({ t: 'reply', target: '3', key: 'both' }); expect(parseOperatorCommand(`Jady reply ${w}`), w).toEqual({ t: 'reply', target: 'n:jady', key: 'both' }); expect(parseOperatorCommand(`REPLY Jady ${w}`), w).toEqual({ t: 'reply', target: 'n:jady', key: 'both' }); }
    expect(parseOperatorCommand('REPLY 3 all')).toEqual({ t: 'reply', target: '3', key: '123' }); expect(parseOperatorCommand('REPLY 3 2 and 3')).toEqual({ t: 'reply', target: '3', key: '23' }); expect(parseOperatorCommand('REPLY 3 1 3')).toEqual({ t: 'reply', target: '3', key: '13' });
  });
  it('gives ONE answer for both problems with both small tasks and the link in the same message, and books the one check-in', async () => {
    await seed(1); await buildDrop(repo, CFG(), NOW); const lead = leads()[0]!;
    const out = await run('REPLY 1 both');
    expect(out).toContain('Those two often come together. Start with this one:'); expect(out).toContain('transfer alert'); expect(out).toContain('It also warns you when a new cost makes your price too low.'); expect(out).toContain(`%23outreach%20${lead.code}`); expect(out).toContain(`/o/${lead.code}/both`);
    expect(lead.status).toBe('replied'); expect(lead.next_followup_at).toBe(dueMorning(NOW, 2));
    const hop = await tapRoute(`/o/${lead.code}/both`); expect(hop.statusCode).toBe(302); expect(decodedText(String(hop.headers.location))).toBe(replyText('both', lead, '2348000000000'));
    const sentLink = out.match(/https:\/\/wa\.me\/2348000000000\?text=[^\s)]+/)?.[0]; expect(sentLink).toBeDefined();
    expect(parseArrival(decodedText(sentLink!)).hook).toBe('alert');                                                        // the link in THAT reply starts them on the first thing they chose
  });
});

describe('"getting new customers" (the OLD question): a lead can still answer what we asked before the wording changed', () => {
  const lead = { code: 'k7m2p9xa', business_name: 'Umu Mubashir Fashion Designer', phone_e164: '2348156940000' } as Lead;
  it('REPLY customers (also new / quiet / winback) is understood, by number or by name, in both word orders', () => {
    for (const w of ['customers', 'customer', 'new', 'quiet', 'winback']) expect(parseOperatorCommand(`REPLY 3 ${w}`), w).toEqual({ t: 'reply', target: '3', key: 'customers' });
    expect(parseOperatorCommand('Umu Mubashir reply customers')).toEqual({ t: 'reply', target: 'n:umu mubashir', key: 'customers' });
  });
  it('the answer is about keeping and winning back customers (true today), never a promise to find new ones, with the link in the same message', () => {
    const t = replyText('customers', lead, '2348000000000');
    expect(t).toContain('Better customers start with looking after the ones you already have'); expect(t).toContain('add my customers: Femi 08031234567, Kalu 08051234567'); expect(t).toContain('It writes the message to bring each one back');
    expect(t).toContain(setupLinkFor(lead, '2348000000000', 'customers')!); expect(t).toContain(`free for ${TRIAL_DAYS} days`);
    expect(t).not.toMatch(/find (you )?new|get you new|more customers|leads for you|Unbarmore helps|guarantee/i);
  });
  it('the link lands on the quiet-customers task, carries the lead code, and the reply books the one check-in', async () => {
    const hook = parseArrival(decodedText(setupLinkFor(lead, '2348000000000', 'customers')!));
    expect(hook).toMatchObject({ source: 'outreach', hook: 'quiet' });
    await seed(1); await buildDrop(repo, CFG(), NOW);
    const out = await run('REPLY 1 customers');
    expect(out).toContain('Better customers start'); expect(out).toContain('/o/' + leads()[0]!.code + '/customers');
    expect(leads()[0]).toMatchObject({ status: 'replied', next_followup_at: dueMorning(NOW, 2) });
    const hop = await tapRoute(`/o/${leads()[0]!.code}/customers`); expect(hop.statusCode).toBe(302);
  });
});

describe('"all is well" / "not now": a warm goodbye that keeps the door open', () => {
  const lead = { code: 'k7m2p9xa', business_name: 'Ade Pharmacy', phone_e164: '2348031234567' } as Lead;
  it('REPLY fine (also notnow, cool, okay) is understood by number or name, in both word orders', () => {
    for (const w of ['fine', 'notnow', 'cool', 'okay']) expect(parseOperatorCommand(`REPLY 3 ${w}`), w).toEqual({ t: 'reply', target: '3', key: 'fine' });
    expect(parseOperatorCommand('Ade Pharmacy reply fine')).toEqual({ t: 'reply', target: 'n:ade pharmacy', key: 'fine' });
  });
  it('is friendly and plain: the free-receipt offer with the lead-coded link, but no price, no trial pitch, no deadline, and it does not say it will stop messaging (they did not ask)', () => {
    const t = replyText('fine', lead, '2348000000000');
    expect(t).toContain('Glad to hear it'); expect(t).toContain('Ade Pharmacy'); expect(t).toContain('professional receipt or invoice'); expect(t).toContain('Unbarmore makes it for you, free'); expect(t).not.toMatch(/\bI (will )?(make|produce|create|do|write) /i);      // the PRODUCT does the work, not the founder
    expect(t).toContain(setupLinkFor(lead, '2348000000000', 'fine')!); expect(t).toContain('%23outreach%20k7m2p9xa');
    expect(t).not.toMatch(/N\d|free for|14 days|Unbarmore helps|STOP|never message|hurry|limited/i); expect(t).not.toMatch(/[^\x09\x0A\x20-\x7E]/);
    expect(replyText('fine', lead, null)).not.toMatch(/https?:|wa\.me/);                          // no bot number: the offer still reads well, without a broken link
    const a = acenookReply('fine', lead); expect(a).toContain('Glad to hear it'); expect(a).not.toMatch(/https?:|wa\.me|receipt|N\d|free|STOP/i);
  });
  it('the link lands on the receipt task, carries the lead code, and counts as the outreach channel', () => {
    expect(parseArrival(decodedText(setupLinkFor(lead, '2348000000000', 'fine')!))).toMatchObject({ source: 'outreach', hook: 'receipt' });
  });
  it('marks them replied, books NO check-in, and does not opt them out (they can be asked again in a later season)', async () => {
    await seed(1); await buildDrop(repo, CFG(), NOW);
    const out = await run('REPLY 1 fine');
    expect(out).toContain('Glad to hear it'); expect(out).toContain(`/o/${leads()[0]!.code}/fine`);
    expect(leads()[0]).toMatchObject({ status: 'replied', next_followup_at: null });
    const hop = await tapRoute(`/o/${leads()[0]!.code}/fine`); expect(hop.statusCode).toBe(302);
    expect(await buildDrop(repo, CFG(), new Date(NOW.getTime() + 5 * 86_400_000))).toMatchObject({ nudges: 0 });
  });
});

describe('the product does the work, not the founder', () => {
  const lead = { code: 'k7m2p9xa', business_name: 'Ade Pharmacy', phone_e164: '2348031234567' } as Lead;
  it('no Unbarmore answer says "I will make / produce / write / guide" for work the bot does; the founder only offers, sends links and answers', () => {
    for (const k of ['1', '2', '3', 'profit', 'debts', 'alert', 'prices', 'balance', 'asked', 'receipt', 'both', 'customers', 'fine', 'yes', 'price', 'nudge', 'who'] as const) {
      const t = replyText(k, lead, '2348000000000');
      expect(t, k).not.toMatch(/\bI (will |can )?(make|produce|create|generate|write|record|track|guide|help you track)\b/i);
    }
    expect(replyText('yes', lead, '2348000000000')).toContain('Unbarmore will guide you from there');
  });
});

describe('the "1 and 2" answer reads like a person, not an advert', () => {
  const lead = { code: 'k7m2p9xa', business_name: 'La Maison Noah', phone_e164: '2348031234567', sequence_step: 1, last_contacted_at: '2026-12-01T09:00:00Z' } as Lead;   // asked the OLD question
  it('is short, asks for ONE thing with ONE example, opens warmly, and has no abstract claim or sales line', () => {
    const t = replyText('both', lead, '2348000000000');
    const body = t.split('Takes 2 minutes')[0]!;
    expect(body.length).toBeLessThan(330); expect((body.match(/"/g) ?? []).length).toBe(2);              // one quoted example
    expect(t).toContain('Thank you La Maison Noah! Those two usually go together.'); expect(t).toContain('writes the reminder for Ngozi');
    expect(t).not.toMatch(/you cannot see|handles both|in one chat|Unbarmore helps|solution|powerful|revolution/i);
    expect(t.endsWith(setupLinkFor(lead, '2348000000000', 'both')!)).toBe(true);                        // the link comes last, on its own after the offer
  });
});

describe('three pains, asked for the kind of shop it is, answered for the question it was sent', () => {
  const mk = (over: Partial<Lead> = {}) => ({ code: 'k7m2p9xa', business_name: 'Ade Pharmacy', phone_e164: '2348031234567', search_query: 'pharmacies in Ibadan', category: 'Pharmacy', city_area: 'Bodija', sequence_step: 0, last_contacted_at: null, ...over }) as Lead;
  it('the first message is signed "Joy from Unbarmore" (changeable), keeps the intro, and asks 3 troubles: daily ones for shops that sell all day, balances and receipts for shops that work on orders', async () => {
    const { renderMessage } = await import('../outreach/scripts.js');
    const none = { verifiedWinClaim: '', batchDeadlineClaim: '' };
    const retail = renderMessage(mk(), 1, none), orders = renderMessage(mk({ business_name: 'Ada Stitches', search_query: 'fashion designers in Ibadan', category: 'Tailor' }), 1, none);
    for (const m of [retail, orders]) { expect(m).toContain('This is Joy from Unbarmore. I found your business on Google Maps in Bodija. Quick question, from one business builder to another:'); expect(m).toContain('In this economy, what is the bigger headache right now?'); expect(m).toMatch(/reply 1, 2 or 3, thank you/i); expect(m).not.toMatch(/[^\x09\x0A\x20-\x7E]/); }
    expect(retail).toContain('1) A customer shows a transfer alert that turns out to be fake\n2) Prices keep going up and you only notice after you sold at the old price\n3) Customers who owe you and are slow to pay');
    expect(orders).toContain('1) Customers who take their work and do not pay the balance\n2) Customers who ask your price and never come back\n3) No proper receipt or invoice to give a customer');
    expect(renderMessage(mk(), 1, { ...none, senderName: 'Tola' })).toContain('This is Tola from Unbarmore.');
    expect(loadOutreachConfig({ OUTREACH_SENDER_NAME: ' Bisi ' }).senderName).toBe('Bisi'); expect(loadOutreachConfig({}).senderName).toBe('Joy');
    expect(renderMessage(mk({ search_query: null, category: null }), 1, none)).toContain('1) A customer shows a transfer alert');      // no search or category recorded: the daily troubles
  });
  it('what 1, 2 and 3 mean depends on the kind of shop it was asked of', async () => {
    const { contentFor } = await import('../outreach/replies.js');
    expect(['1', '2', '3'].map((k) => contentFor(k as '1', mk()))).toEqual(['alert', 'prices', 'debts']);
    expect(['1', '2', '3'].map((k) => contentFor(k as '1', mk({ search_query: 'cake makers in Ikeja', category: 'Bakery' })))).toEqual(['balance', 'asked', 'receipt']);
  });
  it('a shop messaged BEFORE the new question keeps its old meaning (1 profit, 2 owed); a lead not yet sent, or sent after, gets the new one; the date can be set', async () => {
    const { contentFor, questionVersion, questionFromIso } = await import('../outreach/replies.js');
    const before = mk({ sequence_step: 1, last_contacted_at: '2026-12-14T12:00:00Z' }), after = mk({ sequence_step: 1, last_contacted_at: '2026-12-16T12:00:00Z' });
    expect(questionVersion(before)).toBe('old'); expect(questionVersion(after)).toBe('three'); expect(questionVersion(mk())).toBe('three');
    expect(['1', '2'].map((k) => contentFor(k as '1', before))).toEqual(['profit', 'debts']); expect(contentFor('1', after)).toBe('alert');
    expect(questionFromIso({})).toBe(new Date('2026-12-16T00:00:00+01:00').toISOString()); expect(questionFromIso({ OUTREACH_QUESTION_FROM: '2026-12-20' })).toBe(new Date('2026-12-20T00:00:00+01:00').toISOString());
    expect(questionFromIso({ OUTREACH_QUESTION_FROM: 'soon' })).toBe(new Date('2026-12-16T00:00:00+01:00').toISOString());
  });
  it('each answer says the true thing for that pain and links to its own first win; none promises more than the bot does', () => {
    const t = (k: 'alert' | 'prices' | 'balance' | 'asked' | 'receipt') => replyText(k, mk(), '2348000000000');
    expect(t('alert')).toContain('send Unbarmore a photo or screenshot of a transfer alert'); expect(t('alert')).toContain('confirm in your bank app first');
    expect(t('prices')).toContain('"I have 50 lace, cost 15k, selling 20k"'); expect(t('prices')).toContain('warns you if your selling price is now too low');
    expect(t('balance')).toContain('"Ngozi owes me 20k for the gown"'); expect(t('asked')).toContain('"Chinedu asked for 3 bags of rice, I told him 30k each"'); expect(t('asked')).toContain('follow up two days later');
    expect(t('receipt')).toContain('"Sold gown 40k to Ada"'); expect(t('receipt')).toContain('tap Customer Receipt');
    for (const k of ['alert', 'prices', 'balance', 'asked', 'receipt'] as const) expect(t(k), k).not.toMatch(/guarantee|never again|100%|stops? (all )?fraud|no more fake|always catches/i);
  });
  it('REPLY 1 / 2 / 3 gives the answer for the question that shop was sent, by number or by name', async () => {
    await seed(3); await buildDrop(repo, CFG(), NOW);
    leads()[0]!.search_query = 'pharmacies in Ibadan'; leads()[1]!.search_query = 'fashion designers in Ibadan'; leads()[1]!.category = 'Tailor';
    leads()[2]!.sequence_step = 1; leads()[2]!.last_contacted_at = '2026-12-14T12:00:00Z'; leads()[2]!.status = 'active';
    expect(await run('REPLY 1 1')).toContain('transfer alert');
    expect(await run('REPLY 2 2')).toContain('Chinedu asked for 3 bags of rice');
    expect(await run('REPLY 3 1')).toContain('what you actually made');
    expect(parseOperatorCommand('REPLY 3 alert')).toEqual({ t: 'reply', target: '3', key: 'alert' });
    expect(parseOperatorCommand('Ade reply receipt')).toEqual({ t: 'reply', target: 'n:ade', key: 'receipt' });
  });
  it('the three new first wins are real tasks the bot does: alert check, price warning, price-asked follow-up', async () => {
    const { firstWinLines } = await import('../lib/arrival.js');
    expect(firstWinLines('alert', null, null).join('\n')).toContain('Send me a photo or screenshot of a bank transfer alert'); expect(firstWinLines('alert', null, null).join('\n')).toContain('confirm the credit in your bank app');
    expect(firstWinLines('prices', null, null).join('\n')).toContain('_bought 10 lace 17k each_'); expect(firstWinLines('asked', null, null).join('\n')).toContain('Send *INQUIRIES*');
    for (const h of ['alert', 'prices', 'asked'] as const) expect(firstWinLines(h, null, null).join('\n'), h).not.toMatch(/guarantee|never again|100%/i);
  });
});

describe('"none of those": not lost, so the answer is a question, not a goodbye', () => {
  const lead = { code: 'k7m2p9xa', business_name: 'La Maison Noah', phone_e164: '2348031234567' } as Lead;
  it('REPLY none (also neither, nothing) is understood by number or by name', () => {
    for (const w of ['none', 'neither', 'nothing']) expect(parseOperatorCommand(`REPLY 3 ${w}`), w).toEqual({ t: 'reply', target: '3', key: 'none' });
    expect(parseOperatorCommand('La Maison Noah reply none')).toEqual({ t: 'reply', target: 'n:la maison noah', key: 'none' });
  });
  it('asks what really takes their time or money, promises an HONEST answer about whether Unbarmore can help, and does not pitch, link, price, or close the door', () => {
    const t = replyText('none', lead, '2348000000000');
    expect(t).toContain('Thank you La Maison Noah! Good to hear.'); expect(t).toContain('what is the one thing in your business that takes the most time or money every week'); expect(t).toContain('tell you honestly whether Unbarmore can help');
    expect(t.match(/\?/g)).toHaveLength(1);                                                 // ONE question, one clear thing to answer
    expect(t).not.toMatch(/https?:|wa\.me|N\d|free for|14 days|STOP|never message|will not message|goodbye|last message/i); expect(t).not.toMatch(/[^\x09\x0A\x20-\x7E]/);
    expect(acenookReply('none', lead)).toContain('Glad to hear it');
  });
  it('marks them replied but keeps them alive: NOT opted out, so a later answer or a manual follow-up still works', async () => {
    await seed(1); await buildDrop(repo, CFG(), NOW);
    const out = await run('REPLY 1 none');
    expect(out).toContain('what is the one thing in your business'); expect(out).toContain(`/o/${leads()[0]!.code}/none`);
    expect(leads()[0]).toMatchObject({ status: 'replied' }); expect(leads()[0]!.status).not.toBe('opted_out');
    const hop = await tapRoute(`/o/${leads()[0]!.code}/none`); expect(hop.statusCode).toBe(302);
  });
});

describe('"1 and 2" for the question each shop was really sent', () => {
  const ordersLead = { code: 'k7m2p9xa', business_name: 'Woman Eleganté', phone_e164: '2348031234567', search_query: 'fashion designer', category: 'Fashion designer', sequence_step: 1, last_contacted_at: '2026-12-22T09:00:00Z' } as Lead;
  const shopLead = { ...ordersLead, business_name: 'Ade Pharmacy', search_query: 'pharmacy', category: 'Pharmacy' } as Lead;
  const body = (t: string) => t.split('Takes 2 minutes')[0]!;
  it('a shop that works on orders: unpaid balances first, then people who asked the price, short, one example, link to the balances task', () => {
    const t = replyText('both', ordersLead, '2348000000000');
    expect(t).toContain('Thank you Woman Eleganté! Those two often come together. Start with this one: tell Unbarmore who still owes a balance'); expect(t).toContain('It also reminds you about people who asked your price.');
    expect(t).not.toMatch(/profit|transfer alert|Ngozi owes me 15k for the lace/); expect(body(t).length).toBeLessThan(330); expect((body(t).match(/"/g) ?? []).length).toBe(2);
    expect(t.endsWith(setupLinkFor(ordersLead, '2348000000000', 'balance')!)).toBe(true);
  });
  it('a shop that sells: transfer alert first, then rising prices', () => {
    const t = replyText('both', shopLead, '2348000000000'); expect(t).toContain('screenshot of a transfer alert'); expect(t).toContain('It also warns you when a new cost makes your price too low.'); expect(t).not.toMatch(/balance|who asked/);
  });
  it('2 and 3, 1 and 3, and all three: the first chosen one to try, a short line for each of the others', () => {
    expect(replyText('23', ordersLead, null)).toMatch(/Start with this one: tell Unbarmore who asked your price.*It also makes clean receipts/);
    expect(replyText('13', shopLead, null)).toMatch(/Start with this one: send Unbarmore a screenshot of a transfer alert.*It also keeps the list of who owes you/);
    const all = replyText('123', ordersLead, null); expect(all).toContain('Those three often come together'); expect(all).toContain('It also reminds you about people who asked your price. It also makes clean receipts');
  });
  it('a lead asked the OLD question still gets the old "profit and who owes you" answer for 1 and 2', () => {
    const old = { ...shopLead, last_contacted_at: '2026-12-01T09:00:00Z' } as Lead; expect(replyText('both', old, null)).toContain('Those two usually go together'); expect(replyText('123', old, null)).toContain('Those two usually go together');
  });
  it('the drop line typed whole ("REPLY 31 Woman Elegante 1 2") is read as number + name + answer; names match without accents', async () => {
    expect(parseOperatorCommand('Reply 31 Woman Elegante 1 2')).toEqual({ t: 'reply', target: '31', key: 'both', nameCheck: 'woman elegante' });
    const { matchByName } = await import('../outreach/names.js');
    expect(matchByName([ordersLead], 'woman elegante').one).toBe(ordersLead); expect(matchByName([ordersLead], 'ELEGANTÉ').one).toBe(ordersLead);
  });
  it('when the number and the name are different shops, the NAME decides; when neither the name nor number+name exists, nothing is changed', async () => {
    await seed(3); await buildDrop(repo, CFG(), NOW); const [a, b] = leads(); a!.business_name = 'Mama Cee Fabrics'; b!.business_name = 'Woman Eleganté';
    const out = await run('REPLY 1 Woman Elegante 1 2');                               // number 1 is Mama Cee; the name says Woman Eleganté
    expect(out).toContain('Woman Eleganté'); expect(out).not.toContain('Mama Cee'); expect(b!.status).toBe('replied'); expect(a!.status).not.toBe('replied');
    const none = await run('REPLY 1 Nobody Here 1 2'); expect(none).toContain('could not find a shop called "nobody here"'); expect(none).toContain('Nothing was changed');
    const same = await run('REPLY 1 Mama Cee 2'); expect(same).toContain('Mama Cee'); expect(a!.status).toBe('replied');
  });
});


describe('which pain each lead picked is saved (PAINS)', () => {
  const LATER = new Date('2026-12-21T08:00:00Z');          // after the three-pains question began
  const runAt = (t: string, at = LATER) => runOperatorCommand(cmd(t), repo, CFG(), at);

  it('saved by meaning, not by number: a pharmacy answering "1" picked fake transfer alerts; "1 and 3" keeps both, in order', async () => {
    await seed(2); await buildDrop(repo, CFG(), LATER); const [a, b] = leads() as (Lead & { pain_picked?: string; pain_at?: string })[];
    await runAt('REPLY 1 1'); expect(a!.pain_picked).toBe('alert'); expect(a!.pain_at).toBe(LATER.toISOString());
    await runAt('REPLY 2 1 and 3'); expect(b!.pain_picked).toBe('alert,debts');
  });
  it('order-based work: the same "1" means balances not paid', async () => {
    await seed(1); await buildDrop(repo, CFG(), LATER); const a = leads()[0] as Lead & { pain_picked?: string }; a.category = 'Tailor'; a.search_query = 'fashion designers in Bodija Ibadan';
    await runAt('REPLY 1 1'); expect(a.pain_picked).toBe('balance');
  });
  it('a reply that is not a pain (yes, how, price, no) saves nothing', async () => {
    await seed(1); await buildDrop(repo, CFG(), LATER); const a = leads()[0] as Lead & { pain_picked?: string };
    for (const k of ['yes', 'how', 'price']) { await runAt(`REPLY 1 ${k}`); expect(a.pain_picked, k).toBeUndefined(); }
  });
  it('PAINS counts them for shops and order-based work, with percentages and the top pain by kind of business', async () => {
    const { painsText } = await import('../outreach/commands.js');
    const t = painsText([
      { pain_picked: 'alert', search_query: 'pharmacies in Ibadan', category: 'Pharmacy' }, { pain_picked: 'alert,debts', search_query: 'pharmacies in Ibadan', category: 'Pharmacy' },
      { pain_picked: 'prices', search_query: 'provision stores in Ibadan', category: null }, { pain_picked: 'balance', search_query: 'fashion designers in Bodija Ibadan', category: 'Tailor' },
    ]);
    expect(t).toContain('🎯 *Which pain leads picked* (4 answered)');
    expect(t).toContain('*Shops* (3 answered)'); expect(t).toContain('• Fake transfer alerts: 2 (67%)'); expect(t).toContain('• Customers who owe: 1 (33%)');
    expect(t).toContain('*Order-based work* (1 answered)'); expect(t).toContain('• Balances not paid: 1 (100%)');
    expect(t).toContain('• pharmacy and health: Fake transfer alerts (2 of 2)');
    expect(painsText([])).toContain('none saved yet');
  });
  it('PAINS is a command from the prospecting line; replies still work when the saved answer can not be written', async () => {
    expect(parseOperatorCommand('PAINS')).toEqual({ t: 'pains' }); expect(parseOperatorCommand('pain')).toEqual({ t: 'pains' });
    await seed(1); await buildDrop(repo, CFG(), LATER);
    const broken = { ...repo, setPain: async () => { throw new Error('column pain_picked does not exist'); } };
    const out = await runOperatorCommand(cmd('REPLY 1 2'), broken, CFG(), LATER);
    expect(out).toContain('Marked as replied'); expect(leads()[0]!.status).toBe('replied');
  });
});

describe('the clarity question (from 26 Dec 2026): money clarity first, debt last', () => {
  beforeEach(() => { process.env.OUTREACH_CLARITY_FROM = '2026-12-26'; });
  afterEach(() => { process.env.OUTREACH_CLARITY_FROM = '2099-01-01'; });
  const AFTER = new Date('2026-12-27T08:00:00Z');
  const shop = { code: 'k7m2p9xa', business_name: 'Ade Pharmacy', phone_e164: '2348031234567', city_area: 'Bodija', category: 'Pharmacy', search_query: 'pharmacies in Ibadan', sequence_step: 1, last_contacted_at: AFTER.toISOString() } as Lead;
  const tailor = { ...shop, business_name: 'Woman Eleganté', category: 'Tailor', search_query: 'fashion designers in Bodija Ibadan' } as Lead;

  it('the first message asks the approved options, for shops and for order-based work', async () => {
    const { renderMessage } = await import('../outreach/scripts.js');
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(AFTER);
    const fresh = { ...shop, sequence_step: 0, last_contacted_at: null } as Lead;
    const s = renderMessage(fresh, 1, { verifiedWinClaim: '', batchDeadlineClaim: '' });
    expect(s).toContain('1) You sell all day but cannot tell what you actually made\n2) A customer shows a transfer alert that turns out to be fake\n3) Customers who owe you and are slow to pay');
    const o = renderMessage({ ...fresh, category: 'Tailor', search_query: 'fashion designers in Bodija Ibadan' } as Lead, 1, { verifiedWinClaim: '', batchDeadlineClaim: '' });
    expect(o).toContain('1) You are busy all day but cannot tell what you actually made\n2) Customers who ask your price and never come back\n3) Customers who take their work and do not pay the balance');
    vi.useRealTimers();
  });
  it('"1" is now money clarity (the "what you really made" answer and setup link); 2 and 3 follow the new order', async () => {
    const { contentFor, replyText, setupLinkFor } = await import('../outreach/replies.js');
    expect(contentFor('1', shop)).toBe('profit'); expect(contentFor('2', shop)).toBe('alert'); expect(contentFor('3', shop)).toBe('debts');
    expect(contentFor('1', tailor)).toBe('profit'); expect(contentFor('2', tailor)).toBe('asked'); expect(contentFor('3', tailor)).toBe('balance');
    expect(replyText('1', shop, '2348000000000')).toContain('money comes in and you cannot tell what is left');
    expect(decodeURIComponent(setupLinkFor(shop, '2348000000000', '1')!)).toContain('Help me see what I really made');
    expect(replyText('13', shop, null)).toMatch(/Start with this one: send Unbarmore one sale and one expense.*It also keeps the list of who owes you/);
  });
  it('a lead messaged BEFORE 26 Dec keeps the meaning of the question it was sent (1 = fake alerts)', async () => {
    const { contentFor } = await import('../outreach/replies.js');
    const before = { ...shop, last_contacted_at: '2026-12-20T09:00:00Z' } as Lead;
    expect(contentFor('1', before)).toBe('alert'); expect(contentFor('2', before)).toBe('prices');
  });
  it('PAINS counts "1" from the new question as Not knowing the profit', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(AFTER);
    await seed(1); await buildDrop(repo, CFG(), AFTER);
    await runOperatorCommand(cmd('REPLY 1 1'), repo, CFG(), AFTER);
    expect((leads()[0] as Lead & { pain_picked?: string }).pain_picked).toBe('profit');
    vi.useRealTimers();
  });
  it('the date can be moved in Railway (OUTREACH_CLARITY_FROM), a bad value falls back to 26 Dec', async () => {
    const { clarityFromIso } = await import('../outreach/replies.js');
    expect(clarityFromIso({})).toBe(new Date('2026-12-26T00:00:00+01:00').toISOString());
    expect(clarityFromIso({ OUTREACH_CLARITY_FROM: '2027-01-05' })).toBe(new Date('2027-01-05T00:00:00+01:00').toISOString());
    expect(clarityFromIso({ OUTREACH_CLARITY_FROM: 'soon' })).toBe(new Date('2026-12-26T00:00:00+01:00').toISOString());
  });
});

