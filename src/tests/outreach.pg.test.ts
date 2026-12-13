/** Migration 042 (outreach leads and runs) on a REAL PostgreSQL with every migration applied. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const run = pgAvailable() ? describe : describe.skip;
let pg: ScratchPg;
const q = (s: string) => pg.sql(s);
let n = 0;
const lead = (over: Record<string, string> = {}) => {
  const i = ++n;
  const v = { code: `abcde${String(i).padStart(3, '2')}`.slice(0, 8), name: `Shop ${i}`, phone: `23480312${String(30000 + i)}`, ...over };
  return q(`INSERT INTO outreach_leads (code, business_name, phone_e164${over.extraCols ? ', ' + over.extraCols : ''}) VALUES ('${v.code}','${v.name}','${v.phone}'${over.extraVals ? ', ' + over.extraVals : ''})`);
};
beforeAll(async () => { pg = await startScratchPg(); }, 120_000);
afterAll(async () => { await pg?.stop(); });

run('outreach_leads (migration 042)', () => {
  it('a new lead starts queued at step 0 with an unknown WhatsApp state', async () => {
    await lead({ code: 'k7m2p9xa', phone: '2348031234567' });
    expect(JSON.parse(await q(`SELECT row_to_json(l) FROM (SELECT status, sequence_step, is_whatsapp_valid, source_platform FROM outreach_leads WHERE code = 'k7m2p9xa') l`))).toEqual({ status: 'queued', sequence_step: 0, is_whatsapp_valid: null, source_platform: 'google_maps' });
  });
  it('a phone number can only be queued once, and a code can only be used once', async () => {
    await expect(lead({ code: 'zzzzzz22', phone: '2348031234567' })).rejects.toThrow(/duplicate key|unique/i);
    await expect(lead({ code: 'k7m2p9xa', phone: '2348031234568' })).rejects.toThrow(/duplicate key|unique/i);
  });
  it('refuses anything that is not a 234 + 10 digit number, and codes that are not 8 lowercase letters or digits', async () => {
    for (const bad of ['08031234567', '+2348031234567', '23480312345', '2348031234567890', '234803123456a']) await expect(lead({ code: 'qqqqqq22', phone: bad }), bad).rejects.toThrow(/check/i);
    for (const bad of ['SHORT', 'ABCDEFGH', 'abcd efg', 'abcdefg1', 'abcdefghi']) await expect(lead({ code: bad, phone: '2348031230001' }), bad).rejects.toThrow(/check/i);
  });
  it('refuses an unknown status, step, source, or drop step', async () => {
    await expect(lead({ code: 'rrrrrr22', phone: '2348031230002', extraCols: 'status', extraVals: "'sent'" })).rejects.toThrow(/check/i);
    await expect(lead({ code: 'rrrrrr23', phone: '2348031230003', extraCols: 'sequence_step', extraVals: '4' })).rejects.toThrow(/check/i);
    await expect(lead({ code: 'rrrrrr24', phone: '2348031230004', extraCols: 'source_platform', extraVals: "'tiktok'" })).rejects.toThrow(/check/i);
    await expect(lead({ code: 'rrrrrr25', phone: '2348031230005', extraCols: 'dropped_step', extraVals: '0' })).rejects.toThrow(/check/i);
  });
  it('accepts every status the engine uses', async () => {
    let i = 0;
    for (const s of ['queued', 'active', 'replied', 'converted', 'opted_out', 'no_whatsapp', 'completed']) await lead({ code: `ssssss${'abcdefg'[i]}${'abcdefg'[i]}`, phone: `23480312${40000 + i++}`, extraCols: 'status', extraVals: `'${s}'` });
  });
  it('the same place found twice is one lead (same source and place id); no place id means no such limit', async () => {
    await lead({ code: 'pppppaab', phone: '2348031250001', extraCols: 'source_ref', extraVals: "'ChIJabc'" });
    await expect(lead({ code: 'pppppaac', phone: '2348031250002', extraCols: 'source_ref', extraVals: "'ChIJabc'" })).rejects.toThrow(/duplicate key|unique/i);
    await lead({ code: 'pppppaad', phone: '2348031250003' }); await lead({ code: 'pppppaae', phone: '2348031250004' });
  });
  it('deleting a business or user that a lead converted into keeps the lead (the link is just cleared)', async () => {
    await q(`INSERT INTO businesses (id, name, owner_phone) VALUES ('00000000-0000-4000-8000-0000000000f1','Test','2348031260001')`);
    await lead({ code: 'cccccc22', phone: '2348031260002', extraCols: 'status, converted_business_id', extraVals: `'converted', '00000000-0000-4000-8000-0000000000f1'` });
    await q(`DELETE FROM businesses WHERE id = '00000000-0000-4000-8000-0000000000f1'`);
    expect(JSON.parse(await q(`SELECT row_to_json(l) FROM (SELECT status, converted_business_id FROM outreach_leads WHERE code = 'cccccc22') l`))).toEqual({ status: 'converted', converted_business_id: null });
  });
  it('row security is on for both tables and the public roles have no access', async () => {
    for (const t of ['outreach_leads', 'outreach_runs']) {
      expect(await q(`SELECT relrowsecurity FROM pg_class WHERE relname = '${t}'`)).toMatch(/t/);
      expect((await q(`SELECT has_table_privilege('anon', '${t}', 'SELECT')`)).trim()).toBe('f');
    }
  });
  it('runs: cost is recorded and summed for the month', async () => {
    await q(`INSERT INTO outreach_runs (query, usd, status) VALUES ('pharmacies in Ibadan', 0.1234, 'SUCCEEDED'), ('salons in Ikeja', 0.2, 'SUCCEEDED')`);
    expect(Number(await q(`SELECT sum(usd) FROM outreach_runs WHERE started_at >= date_trunc('month', now())`))).toBeCloseTo(0.3234, 4);
  });
  it('can be run twice', async () => { await q(fs.readFileSync(new URL('../../supabase/migrations/042_outreach_leads.sql', import.meta.url), 'utf8')); });
});

run('search_query (migration 043)', () => {
  it('leads can remember which search found them; older leads simply have none', async () => {
    await lead({ code: 'sssssaab', phone: '2348031270001', extraCols: 'search_query', extraVals: "'fashion designers in Bodija Ibadan'" });
    await lead({ code: 'sssssaac', phone: '2348031270002' });
    expect(JSON.parse(await q(`SELECT json_agg(search_query ORDER BY code) FROM outreach_leads WHERE code IN ('sssssaab', 'sssssaac')`))).toEqual(['fashion designers in Bodija Ibadan', null]);
  });
  it('can be run twice', async () => { await q(fs.readFileSync(new URL('../../supabase/migrations/043_outreach_search_query.sql', import.meta.url), 'utf8')); });
});

run('campaigns (migration 044)', () => {
  const sql044 = () => fs.readFileSync(new URL('../../supabase/migrations/044_outreach_campaigns.sql', import.meta.url), 'utf8');
  it('every lead and run saved before it becomes "unbarmore"; a new lead can name its campaign and product line', async () => {
    await lead({ code: 'cmpaaa22', phone: '2348031290001' });
    await lead({ code: 'cmpaaa23', phone: '2348031290002', extraCols: 'campaign, segment', extraVals: "'acenook', 'honey'" });
    expect(JSON.parse(await q(`SELECT json_agg(json_build_array(campaign, segment) ORDER BY code) FROM outreach_leads WHERE code IN ('cmpaaa22', 'cmpaaa23')`))).toEqual([['unbarmore', null], ['acenook', 'honey']]);
    await q(`INSERT INTO outreach_runs (query, usd, status) VALUES ('old search', 0.1, 'SUCCEEDED')`);
    expect(await q(`SELECT campaign FROM outreach_runs WHERE query = 'old search'`)).toBe('unbarmore');
  });
  it('accepts only honey, palm or both as a product line', async () => {
    await expect(lead({ code: 'cmpaaa24', phone: '2348031290003', extraCols: 'segment', extraVals: "'cement'" })).rejects.toThrow(/check/i);
    for (const [i, seg] of ['honey', 'palm', 'both'].entries()) await lead({ code: `cmpbbb2${i + 2}`, phone: `234803129010${i}`, extraCols: 'segment', extraVals: `'${seg}'` });
  });
  it('a phone number stays unique ACROSS campaigns', async () => {
    await expect(lead({ code: 'cmpaaa25', phone: '2348031290002', extraCols: 'campaign', extraVals: "'unbarmore'" })).rejects.toThrow(/duplicate key|unique/i);
  });
  it('can be run twice', async () => { await q(sql044()); });
});
