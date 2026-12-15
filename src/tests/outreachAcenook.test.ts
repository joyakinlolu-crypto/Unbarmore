import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
vi.mock('@supabase/supabase-js', async () => { const { mem } = await import('./helpers/memDbSingleton.js'); return { createClient: () => mem }; });
vi.mock('ioredis', () => ({ Redis: class { on() { return this; } } }));
vi.mock('bullmq', () => ({ Queue: class { add = vi.fn(); upsertJobScheduler = vi.fn(); }, Worker: class { on() { return this; } }, DelayedError: class extends Error {} }));

import { mem } from './helpers/memDbSingleton.js';
import { ACENOOK, acenookReply, renderAcenookMessage } from '../outreach/acenook.js';
import { loadAcenookConfig, loadOutreachConfig, configForCampaign, enabledCampaigns, type OutreachConfig } from '../outreach/config.js';
import { ingestRaw, runIngest } from '../outreach/ingest.js';
import { buildDrop } from '../outreach/queue.js';
import { parseOperatorCommand, runOperatorCommand } from '../outreach/commands.js';
import { maybeOperatorCommand } from '../outreach/jobs.js';
import { messageText, replyFor } from '../outreach/messages.js';
import { supabaseRepo } from '../outreach/repo.js';
import { registerOutreachRoutes } from '../outreach/routes.js';
import type { Lead, RawLead, Segment } from '../outreach/types.js';

const ENV = { OUTREACH_ENABLED: 'true', OUTREACH_OPERATOR_PHONE: '2348090000001', OUTREACH_LINK_BASE: 'https://bot.mybiz.ng', APIFY_API_TOKEN: 'tok', OUTREACH_TARGETS: 'pharmacies in Ibadan', WHATSAPP_DISPLAY_NUMBER: '2348000000000',
  ACENOOK_OUTREACH_ENABLED: 'true', ACENOOK_OPERATOR_PHONE: '08122646008', ACENOOK_TARGETS: 'wedding list packers in Ibadan | both; supermarkets in Ibadan | palm\nherbal stores in Ibadan | honey' };
const UNB = (over: Partial<OutreachConfig> = {}): OutreachConfig => ({ ...loadOutreachConfig(ENV), ...over });
const ACE = (over: Partial<OutreachConfig> = {}): OutreachConfig => ({ ...loadAcenookConfig(ENV), ...over });
const unbRepo = () => supabaseRepo('unbarmore', { scoped: true });
const aceRepo = () => supabaseRepo('acenook', { scoped: true });
const NOW = new Date('2026-12-14T07:30:00Z');
const day = 86_400_000;
let n = 0;
const raw = (name: string): RawLead => { n++; return { business_name: name, category: 'Store', city_area: 'Bodija', raw_phone: `0803 12${String(30000 + n).padStart(5, '0')}`, source_platform: 'google_maps', source_ref: `place${n}`, last_active_signal: null }; };
const codes = () => { let i = 0; return () => `${'abcdefghjkmnpqrstuvwxyz'[n % 23]}${'abcdefghjkmnpqrstuvwxyz'[(n * 7) % 23]}${String(++i + n * 1000).replace(/[01]/g, '2').slice(-6).padStart(6, '2')}`; };
const all = () => (mem.tables.outreach_leads ?? []) as Lead[];
const ofCampaign = (c: string) => all().filter((l) => l.campaign === c);
const named = (name: string) => all().find((l) => l.business_name === name)!;
/** Seeds leads for each campaign through the real ingest path (scoped repos, as when Acenook is switched on). */
async function seedBoth() {
  await ingestRaw([raw('Ade Pharmacy'), raw('Bola Fashion')], unbRepo(), codes());
  await ingestRaw([raw('Jady Gifts'), raw('Mobeth Packers')], aceRepo(), codes(), 'wedding list packers in Ibadan', 'both');
  await ingestRaw([raw('Super Save Mart')], aceRepo(), codes(), 'supermarkets in Ibadan', 'palm');
  await ingestRaw([raw('Herbal Hub')], aceRepo(), codes(), 'herbal stores in Ibadan', 'honey');
}
beforeEach(() => { mem.reset(); n = 0; });
afterEach(() => { delete process.env.ACENOOK_OUTREACH_ENABLED; });

describe('the Acenook settings', () => {
  it('reads its own variables: number (0812... becomes 234812...), searches with their product line, a slower start and its own $3 limit', () => {
    const c = ACE();
    expect(c).toMatchObject({ campaign: 'acenook', enabled: true, operatorPhone: '2348122646008', batchSize: 15, monthlyCapUsd: 3, verifiedWinClaim: '', batchDeadlineClaim: '' });
    expect(c.targets).toEqual(['wedding list packers in Ibadan', 'supermarkets in Ibadan', 'herbal stores in Ibadan']);
    expect(c.segments).toEqual({ 'wedding list packers in Ibadan': 'both', 'supermarkets in Ibadan': 'palm', 'herbal stores in Ibadan': 'honey' });
    expect(loadAcenookConfig({ ...ENV, ACENOOK_TARGETS: 'caterers in Ibadan' }).segments).toEqual({ 'caterers in Ibadan': 'both' });      // no product named: both
  });
  it('is OFF unless its own switch is on, and never takes Unbarmore\'s number', () => {
    expect(loadAcenookConfig({ ...ENV, ACENOOK_OUTREACH_ENABLED: undefined }).enabled).toBe(false);
    const same = loadAcenookConfig({ ...ENV, ACENOOK_OPERATOR_PHONE: '2348090000001' });
    expect(same.enabled).toBe(false); expect(same.operatorPhone).toBeNull();
    expect(enabledCampaigns(ENV).map((c) => c.campaign)).toEqual(['unbarmore', 'acenook']);
    expect(enabledCampaigns({ ...ENV, ACENOOK_OUTREACH_ENABLED: 'false' }).map((c) => c.campaign)).toEqual(['unbarmore']);
    expect(loadOutreachConfig(ENV)).toMatchObject({ campaign: 'unbarmore', segments: {} });
  });
  it('picks the right settings for a lead\'s campaign; unknown or missing means Unbarmore', () => {
    expect(configForCampaign('acenook', ENV).campaign).toBe('acenook'); expect(configForCampaign('unbarmore', ENV).campaign).toBe('unbarmore');
    expect(configForCampaign(undefined, ENV).campaign).toBe('unbarmore'); expect(configForCampaign('zzz', ENV).campaign).toBe('unbarmore');
  });
});

describe('the Acenook messages', () => {
  const lead = (seg: Segment | null, over: Partial<Lead> = {}) => ({ code: 'k7m2p9xa', business_name: 'Jady Gifts', city_area: 'Bodija', phone_e164: '2348031234567', segment: seg, ...over }) as Lead;
  it('the first message: who we are, what we supply for THAT product line, ONE easy question, no price, no link', () => {
    const honey = renderAcenookMessage(lead('honey'), 1), palm = renderAcenookMessage(lead('palm'), 1), both = renderAcenookMessage(lead('both'), 1);
    expect(honey).toContain('This is Acenook.'); expect(honey).toContain('I found your business on Google Maps in Bodija.'); expect(honey).toContain('Oyin Ado premium honey, straight from our beehives with nothing mixed in'); expect(honey).not.toContain('EPO'); expect(honey).toContain('do your customers ask for honey that is not mixed with sugar?'); expect(honey).toContain('1) Yes, they do\n2) Not really, but please send me the price');
    expect(palm).toContain('NAFDAC approved EPO palm oil in ready packs, with no foul smell'); expect(palm).not.toMatch(/honey|beehive/i); expect(palm).toContain('do your customers complain about palm oil that smells when they cook?'); expect(palm).toContain('1) Yes, they do\n2) Not really, but please send me the price');
    expect(both).toContain('Oyin Ado premium honey, straight from our beehives with nothing mixed in, and NAFDAC approved EPO palm oil with no foul smell'); expect(both).toContain('do you include honey or palm oil in the packages or gifts you prepare'); expect(lead(null).segment).toBeNull(); expect(renderAcenookMessage(lead(null), 1)).toContain('NAFDAC approved EPO palm oil');
    for (const m of [honey, palm, both]) { expect(m).not.toMatch(/N\d|₦|https?:|www\./); expect(m).toMatch(/reply 1 or 2, thank you/i); }
  });
  it('the follow-ups end with the STOP line and stay short; the second names delivery', () => {
    for (const seg of ['honey', 'palm', 'both'] as const) for (const step of [2, 3] as const) expect(renderAcenookMessage(lead(seg), step)).toContain("Reply STOP and I won't message you again.");
    expect(renderAcenookMessage(lead('both'), 2)).toContain('Delivery is N2,000 within Ibadan');
    expect(renderAcenookMessage(lead('both'), 3)).toContain('cross Jady Gifts off the list');
  });
  it('the answers state exactly the facts given: prices, pack sizes, NAFDAC number as printed, delivery fees, no minimum', () => {
    const palm = acenookReply('1', lead('palm')), honey = acenookReply('2', lead('honey')), both = acenookReply('price', lead('both'));
    expect(palm).toContain('NAFDAC approved (No: SWZ-OG-01-1221-387L) and with no foul smell'); expect(palm).toContain('one pack is N40,000'); expect(palm).toContain('12 x 1 litre, 6 x 2 litres or 4 x 3 litres'); expect(palm).toContain('Each pack is 12 litres'); expect(palm).not.toMatch(/honey|unadulterated|beehive/i);
    expect(honey).toContain('premium honey, unadulterated and straight from our beehives with nothing mixed in: 250ml is N7,000 and 500ml is N12,000'); expect(honey).not.toContain('EPO'); expect(honey).not.toContain('NAFDAC');
    expect(both).toContain('N40,000'); expect(both).toContain('N12,000');
    for (const t of [palm, honey, both]) { expect(t).toContain('N2,000 within Ibadan'); expect(t).toContain('N10,000 to your door or N5,000 to a motor park'); expect(t).toContain('There is no minimum order'); expect(t).toContain('how to pay'); }
    expect(ACENOOK.nafdac).toBe('SWZ-OG-01-1221-387L');
  });
  it('plain text only, and only what the owner stated: no emoji, no naira sign, no "best" or discount or deadline, no place of origin, palm oil may say it has no foul smell and nothing stronger, and each product carries only ITS own claim', () => {
    for (const seg of ['honey', 'palm', 'both', null] as const) {
      const texts = [1, 2, 3].map((s) => renderAcenookMessage(lead(seg), s as 1 | 2 | 3));
      for (const k of ['1', '2', 'both', 'customers', 'fine', 'yes', 'who', 'how', 'price', 'no', 'nudge'] as const) texts.push(acenookReply(k, lead(seg)));
      for (const t of texts) { expect(t).not.toMatch(/[^\x09\x0A\x20-\x7E]/); expect(t).not.toMatch(/100%|best |guarantee|limited|hurry|discount|only \d+ left|from Ibadan|made in|organic|certified|lab[- ]tested|odou?r[- ]free|smell[- ]free|scent|fragran|fresh/i); }
      for (const t of [renderAcenookMessage(lead('honey'), 1), acenookReply('1', lead('honey')), acenookReply('nudge', lead('honey')), renderAcenookMessage(lead('honey'), 2)]) expect(t).not.toMatch(/smell|odou?r/i);                                      // the smell claim belongs to the palm oil only
      for (const t of [renderAcenookMessage(lead('palm'), 1), acenookReply('1', lead('palm')), acenookReply('nudge', lead('palm'))]) expect(t).not.toMatch(/honey|unadulterated|premium|beehive/i);
      for (const t of [renderAcenookMessage(lead('honey'), 1), acenookReply('1', lead('honey')), acenookReply('nudge', lead('honey'))]) expect(t).not.toMatch(/palm|NAFDAC/i);
    }
  });
  it('the dispatch gives each campaign its own voice', () => {
    const l = lead('palm'); expect(messageText(ACE(), l, 1)).toContain('Acenook'); expect(messageText(UNB(), l, 1)).toContain('bigger headache');
    expect(replyFor(ACE(), '1', l)).toContain('N40,000'); expect(replyFor(UNB(), 'profit', l)).toContain('send Unbarmore one sale');
  });
});

describe('two campaigns, one database: nothing is mixed', () => {
  it('each campaign sees only its own leads, counts, drop and drop numbers', async () => {
    await seedBoth();
    expect(ofCampaign('unbarmore')).toHaveLength(2); expect(ofCampaign('acenook')).toHaveLength(4);
    expect(ofCampaign('acenook').map((l) => l.segment).sort()).toEqual(['both', 'both', 'honey', 'palm']);
    expect((await unbRepo().funnel()).total).toBe(2); expect((await aceRepo().funnel()).total).toBe(4);
    const u = await buildDrop(unbRepo(), UNB(), NOW), a = await buildDrop(aceRepo(), ACE(), NOW);
    expect(u.leads.map((l) => l.business_name).sort()).toEqual(['Ade Pharmacy', 'Bola Fashion']);
    expect(a.leads.map((l) => l.business_name).sort()).toEqual(['Herbal Hub', 'Jady Gifts', 'Mobeth Packers', 'Super Save Mart']);
    expect(u.leads.map((l) => l.drop_no)).toEqual([1, 2]); expect(a.leads.map((l) => l.drop_no)).toEqual([1, 2, 3, 4]);      // each drop numbers from 1
    expect(a.text).toContain('Acenook outreach drop'); expect(a.text).not.toMatch(/Road to 1,000|setup link/); expect(u.text).not.toContain('Acenook');
    expect(a.text).toContain('ORDERED 3');
  });
  it('codes and drop numbers belong to a campaign: the other campaign\'s operator cannot touch them', async () => {
    await seedBoth(); await buildDrop(unbRepo(), UNB(), NOW); await buildDrop(aceRepo(), ACE(), NOW);
    expect(await unbRepo().byCode(named('Jady Gifts').code)).toBeNull(); expect((await aceRepo().byCode(named('Jady Gifts').code))?.business_name).toBe('Jady Gifts');
    expect((await aceRepo().byCodeAny(named('Ade Pharmacy').code))?.business_name).toBe('Ade Pharmacy');           // the tap links look in ALL campaigns
    expect((await unbRepo().byDropNo('2026-12-14', 1))?.campaign).toBe('unbarmore'); expect((await aceRepo().byDropNo('2026-12-14', 1))?.campaign).toBe('acenook');
  });
  it('a number already held by one campaign is never queued by the other', async () => {
    await ingestRaw([{ ...raw('Ade Pharmacy'), raw_phone: '0803 123 4567' }], unbRepo(), codes());
    const r = await ingestRaw([{ ...raw('Ade Pharmacy Again'), raw_phone: '0803 123 4567' }], aceRepo(), codes(), 'x', 'palm');
    expect(r).toMatchObject({ known: 1, added: 0 }); expect(all()).toHaveLength(1);
  });
  it('an Unbarmore signup never converts an Acenook lead, even with the same phone', async () => {
    process.env.ACENOOK_OUTREACH_ENABLED = 'true';
    await seedBoth(); const jady = named('Jady Gifts'); const ade = named('Ade Pharmacy');
    const { createBusiness } = await import('../db/supabase.js');
    await createBusiness(jady.phone_e164, 'Jady Gifts', 'Jady'); await createBusiness(ade.phone_e164, 'Ade Pharmacy', 'Ade');
    expect(named('Jady Gifts').status).toBe('queued'); expect(named('Ade Pharmacy').status).toBe('converted');
  });
  it('spend, searches and cooldowns are counted per campaign', async () => {
    mem.tables.outreach_runs = [
      { id: 'r1', query: 'pharmacies in Ibadan', usd: 1.5, status: 'SUCCEEDED', started_at: NOW.toISOString(), campaign: 'unbarmore' },
      { id: 'r2', query: 'supermarkets in Ibadan', usd: 0.4, status: 'SUCCEEDED', started_at: NOW.toISOString(), campaign: 'acenook' },
    ];
    const since = new Date(NOW.getTime() - day).toISOString();
    expect(await unbRepo().monthSpendUsd(since)).toBeCloseTo(1.5); expect(await aceRepo().monthSpendUsd(since)).toBeCloseTo(0.4);
    expect([...(await unbRepo().lastRunByQuery()).keys()]).toEqual(['pharmacies in Ibadan']); expect([...(await aceRepo().lastRunByQuery()).keys()]).toEqual(['supermarkets in Ibadan']);
  });
  it('with Acenook switched off the original engine runs exactly as before: no campaign filter, no campaign column written', async () => {
    const plain = supabaseRepo('unbarmore', { scoped: false });
    await ingestRaw([raw('Old Style')], plain, codes());
    expect(all()[0]).not.toHaveProperty('campaign'); expect((await plain.funnel()).total).toBe(1);
  });
});

describe('searching for Acenook', () => {
  it('saves each lead with its campaign and the product line of the search, on its OWN budget', async () => {
    mem.tables.outreach_runs = [{ id: 'r1', query: 'pharmacies in Ibadan', usd: 4.9, status: 'SUCCEEDED', started_at: NOW.toISOString(), campaign: 'unbarmore' }];       // Unbarmore has spent almost all of ITS $5
    const run = vi.fn(async () => ({ items: [{ title: 'Super Save', phone: '0803 555 0101', address: 'Ring Road, Ibadan', placeId: 'p1', categoryName: 'Supermarket' }], status: 'SUCCEEDED', usd: 0.12, runId: 'ar1' }));
    const r = await runIngest({ cfg: ACE(), repo: aceRepo(), now: NOW, run: run as never });
    expect(r).toMatchObject({ ran: true, query: 'wedding list packers in Ibadan', found: 1, added: 1 });
    expect(r.spentThisMonth).toBeCloseTo(0.12);                                         // Acenook's own month, not Unbarmore's $4.90
    expect(ofCampaign('acenook')).toHaveLength(1);
    expect(ofCampaign('acenook')[0]).toMatchObject({ campaign: 'acenook', segment: 'both', search_query: 'wedding list packers in Ibadan', business_name: 'Super Save' });
    expect(ofCampaign('unbarmore')).toHaveLength(0);
    expect(mem.tables.outreach_runs!.filter((x) => x.campaign === 'acenook')).toHaveLength(1);
  });
  it('stops at its own $3 limit, while Unbarmore (with its own $5) can still search', async () => {
    mem.tables.outreach_runs = [{ id: 'r1', query: 'supermarkets in Ibadan', usd: 2.95, status: 'SUCCEEDED', started_at: NOW.toISOString(), campaign: 'acenook' }];
    const run = vi.fn(async () => ({ items: [], status: 'SUCCEEDED', usd: 0.01, runId: 'x' }));
    expect(await runIngest({ cfg: ACE(), repo: aceRepo(), now: NOW, run: run as never })).toMatchObject({ ran: false, reason: expect.stringMatching(/cap|limit|budget|month/i) });
    expect(await runIngest({ cfg: UNB(), repo: unbRepo(), now: NOW, run: run as never })).toMatchObject({ ran: true });
  });
  it('says which variable holds the searches when there are none', async () => {
    expect(await runIngest({ cfg: ACE({ targets: [] }), repo: aceRepo(), now: NOW })).toMatchObject({ ran: false, reason: expect.stringContaining('ACENOOK_TARGETS') });
  });
});

describe('the Acenook operator commands', () => {
  const OP_A = '2348122646008', OP_U = '2348090000001';
  const hook = (phone: string, text: string) => maybeOperatorCommand(phone, text, ENV, async () => undefined);
  const as = (cfg: OutreachConfig, text: string) => runOperatorCommand(parseOperatorCommand(text)!, cfg.campaign === 'acenook' ? aceRepo() : unbRepo(), cfg, NOW);
  it('REPLY 1 gives the price message for that lead\'s product line, with a short tap link, and marks them replied', async () => {
    await seedBoth(); await buildDrop(aceRepo(), ACE(), NOW);
    const out = await as(ACE(), 'REPLY Super Save 1');          // by name: the drop is a fair share from each search, so numbers are not in creation order
    expect(out).toContain('Super Save Mart'); expect(out).toContain('NAFDAC approved (No: SWZ-OG-01-1221-387L)'); expect(out).not.toMatch(/honey/i);
    expect(out).toContain(`https://bot.mybiz.ng/o/${named('Super Save Mart').code}/1`);
    expect(named('Super Save Mart').status).toBe('replied');
  });
  it('ORDERED counts an order and stops follow-ups; it is for the Acenook number only', async () => {
    await seedBoth(); await buildDrop(aceRepo(), ACE(), NOW);
    expect(await as(ACE(), 'ORDERED Mobeth')).toContain('marked as ordered'); expect(await as(ACE(), 'Herbal Hub ordered')).toContain('marked as ordered');
    expect(ofCampaign('acenook').filter((l) => l.status === 'converted').map((l) => l.business_name).sort()).toEqual(['Herbal Hub', 'Mobeth Packers']);
    expect(await as(UNB(), 'ORDERED 1')).toContain('for the Acenook number'); expect(ofCampaign('unbarmore').every((l) => l.status === 'queued')).toBe(true);
    const stats = await as(ACE(), 'OUTREACH STATS');
    expect(stats).toContain('Acenook outreach stats'); expect(stats).toContain('Ordered 2'); expect(stats).not.toMatch(/Road to 1,000|After signup/);
    expect(await as(ACE(), 'OUTREACH HELP')).toContain('ORDERED 3');
  });
  it('each number runs only its own campaign: names, codes and numbers of the other one are "not found"', async () => {
    await seedBoth(); await buildDrop(unbRepo(), UNB(), NOW); await buildDrop(aceRepo(), ACE(), NOW);
    expect(await hook(OP_A, 'Jady replied')).toContain('marked as replied'); expect(named('Jady Gifts').status).toBe('replied');
    expect(await hook(OP_U, 'Jady replied')).toContain('could not find'); expect(await hook(OP_A, 'Ade replied')).toContain('could not find');
    expect(named('Ade Pharmacy').status).toBe('queued');
    expect(await hook(OP_U, `REPLIED ${named('Mobeth Packers').code}`)).toContain('Nothing changed'); expect(named('Mobeth Packers').status).toBe('queued');
    expect(await hook(OP_A, 'DROP')).toContain('Acenook outreach drop'); expect(await hook(OP_U, 'DROP')).not.toContain('Acenook');
    expect(await hook('2348031234567', 'Jady replied')).toBeNull();
  });
});

describe('the tap links answer in the right voice', () => {
  const app = async (cfgFor: (c?: string) => OutreachConfig) => { const a = Fastify(); registerOutreachRoutes(a, { repo: unbRepo(), cfg: cfgFor, now: () => NOW }); await a.ready(); return a; };
  const CHROME = 'Mozilla/5.0 (Linux; Android 13) Chrome/120 Mobile Safari/537.36';
  const text = (loc: unknown) => decodeURIComponent(String(loc).split('?text=')[1]!);
  it('/o/<code> and /o/<code>/<answer> use the lead\'s own campaign', async () => {
    await seedBoth(); const a = await app((c) => (c === 'acenook' ? ACE() : UNB()));
    const jady = named('Jady Gifts'), ade = named('Ade Pharmacy');
    const first = await a.inject({ method: 'GET', url: `/o/${jady.code}`, headers: { 'user-agent': CHROME } });
    expect(first.statusCode).toBe(302); expect(text(first.headers.location)).toBe(renderAcenookMessage(jady, 1));
    const answer = await a.inject({ method: 'GET', url: `/o/${jady.code}/2`, headers: { 'user-agent': CHROME } });
    expect(text(answer.headers.location)).toBe(acenookReply('2', jady));
    const unb = await a.inject({ method: 'GET', url: `/o/${ade.code}`, headers: { 'user-agent': CHROME } });
    expect(text(unb.headers.location)).toContain('bigger headache');
  });
  it('a lead whose campaign is switched off is a plain 404, and the other campaign still works', async () => {
    await seedBoth(); const a = await app((c) => (c === 'acenook' ? ACE({ enabled: false }) : UNB()));
    expect((await a.inject({ method: 'GET', url: `/o/${named('Jady Gifts').code}`, headers: { 'user-agent': CHROME } })).statusCode).toBe(404);
    expect((await a.inject({ method: 'GET', url: `/o/${named('Jady Gifts').code}/1`, headers: { 'user-agent': CHROME } })).statusCode).toBe(404);
    expect((await a.inject({ method: 'GET', url: `/o/${named('Ade Pharmacy').code}`, headers: { 'user-agent': CHROME } })).statusCode).toBe(302);
  });
});

describe('the wrong market (event halls, planners, caterers) never becomes a lead', () => {
  it('knows halls, venues, planners, caterers, restaurants and hotels by Maps category or by name, and keeps shops that sell the goods', async () => {
    const { isWrongMarket } = await import('../outreach/acenook.js');
    for (const [name, cat] of [['Grand Palace', 'Event venue'], ['Royal Banquet', 'Banquet hall'], ['Tola Events', null], ['Dee Planners', 'Event planner'], ['Mama Cee', 'Caterer'], ['Taste Hub', 'Restaurant'], ['Lakeview', 'Hotel'], ['Joy Decorations', 'Party decorator'], ['Mega Hall Ibadan', 'Store'], ['The Lounge', null]] as const) expect(isWrongMarket(name, cat), `${name} / ${cat}`).toBe(true);
    for (const [name, cat] of [['Shoprite Ibadan', 'Supermarket'], ['Bola Provisions', 'Grocery store'], ['Green Life', 'Health food store'], ['Ade Gifts', 'Gift shop'], ['Herbal Care', 'Herbal medicine store'], ['Foodstuff Plaza', 'Wholesaler'], ['Challenge Mart', 'Convenience store'], ['Marshall Stores', 'Store'], ['Oyin Foods', 'Food products supplier']] as const) expect(isWrongMarket(name, cat), `${name} / ${cat}`).toBe(false);
  });
  it('a search result with halls in it saves only the right kind of business, and says how many it left out', async () => {
    const mk = (title: string, categoryName: string, phone: string, placeId: string) => ({ title, categoryName, phone, placeId, city: 'Ibadan' });
    const run = vi.fn(async () => ({ items: [mk('Grand Palace Hall', 'Event venue', '0803 111 0001', 'p1'), mk('Dee Planners', 'Event planner', '0803 111 0002', 'p2'), mk('Mama Cee Catering', 'Caterer', '0803 111 0003', 'p3'), mk('Bola Provisions', 'Grocery store', '0803 111 0004', 'p4'), mk('Green Life', 'Health food store', '0803 111 0005', 'p5')], status: 'SUCCEEDED', usd: 0.1, runId: 'r' }));
    const r = await runIngest({ cfg: ACE(), repo: aceRepo(), now: NOW, run: run as never });
    expect(r).toMatchObject({ ran: true, found: 5, added: 2, blocked: 3 });
    expect(ofCampaign('acenook').map((l) => l.business_name).sort()).toEqual(['Bola Provisions', 'Green Life']);
    const { describeSearch } = await import('../outreach/jobs.js');
    expect(describeSearch(r, 3, 'ACENOOK_TARGETS')).toContain('3 were the wrong kind of business');
  });
  it('Unbarmore\'s searches are never filtered this way (a hall is a fine place to find a shop owner for a different product)', async () => {
    const r = await ingestRaw([{ ...raw('Grand Palace Hall'), category: 'Event venue' }], unbRepo(), codes());
    expect(r.added).toBe(1); expect(r.blocked).toBeUndefined(); expect(UNB().blockPattern).toBeNull();
  });
  it('ACENOOK_BLOCK_EXTRA adds more words to keep out', async () => {
    const { isWrongMarket } = await import('../outreach/acenook.js');
    const c = loadAcenookConfig({ ...ENV, ACENOOK_BLOCK_EXTRA: 'school, clinic' });
    expect(isWrongMarket('Bright School', 'Primary school', c.blockPattern!)).toBe(true); expect(isWrongMarket('City Clinic', null, c.blockPattern!)).toBe(true); expect(isWrongMarket('Bola Provisions', 'Grocery store', c.blockPattern!)).toBe(false);
  });
  it('the Acenook drop shows each shop\'s Maps category, so a wrong kind is seen at a glance; the Unbarmore drop is unchanged', async () => {
    await ingestRaw([{ ...raw('Bola Provisions'), category: 'Grocery store' }], aceRepo(), codes(), 'provision stores in Ibadan', 'palm');
    await ingestRaw([{ ...raw('Ade Fabrics'), category: 'Fabric store' }], unbRepo(), codes());
    expect((await buildDrop(aceRepo(), ACE(), NOW)).text).toMatch(/Bola Provisions · Grocery store · Bodija/);
    expect((await buildDrop(unbRepo(), UNB(), NOW)).text).not.toContain('Fabric store');
  });
});
