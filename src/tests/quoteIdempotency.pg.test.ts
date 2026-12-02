/**
 * An invoice request must produce ONE invoice, ONE invoice number and ONE charge however often it is retried or re-run. Production `createQuote`, the REAL usage
 * ledger in PostgreSQL, the invoice row in the fake API's memory (with the same unique operation key migration 026 adds in the real database).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const port = 41000 + Math.floor(Math.random() * 8000);
  (globalThis as { __PORT?: number }).__PORT = port;
  Object.assign(process.env, {
    SUPABASE_URL: `http://127.0.0.1:${port}`, SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'PNID', WHATSAPP_GRAPH_BASE: `http://127.0.0.1:${port}`,
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
    REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
  });
});

import { startFakeApi, type FakeApi } from './helpers/fakeApi.js';
import { pgAvailable, pgRpc, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';
import { createQuote } from '../flows/quotes.js';
import { refundScope, settleScope, __resetLedgerProbe } from '../db/supabase.js';
import { withOpScope } from '../lib/opScope.js';

const port = (globalThis as { __PORT?: number }).__PORT!;
const rnd = () => Math.random().toString(36).slice(2, 10);

describe.skipIf(!pgAvailable())('invoices: one request, one invoice, one charge', () => {
  let pg: ScratchPg; let api: FakeApi; let failUploads = 0;
  const col = (b: string) => pg.sql(`SELECT pdf_receipts_used_this_month FROM businesses WHERE id = '${b}'`).then(Number);
  beforeAll(async () => {
    pg = await startScratchPg();
    api = await startFakeApi({ port, unique: { quotes: ['op_key'] }, defaults: { quotes: { status: 'open' } }, rpc: (n, a) => pgRpc(pg, n, a),
      readTable: async (t, params) => { if (t !== 'usage_ops') return undefined; const where = [...params].filter(([k]) => ['op_key', 'scope'].includes(k)).map(([k, v]) => `${k} = '${v.replace(/^eq\./, '')}'`).join(' AND ');
        return JSON.parse(await pg.sql(`SELECT COALESCE(json_agg(t), '[]') FROM (SELECT * FROM usage_ops ${where ? 'WHERE ' + where : ''} LIMIT 50) t`)); } });
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(typeof input === 'string' || input instanceof URL ? input : (input as Request).url);
      if (failUploads > 0 && url.includes('/storage/v1/object/pdf-receipts') && init?.method === 'POST') { failUploads -= 1; return new Response(JSON.stringify({ message: 'down', statusCode: '500' }), { status: 500, headers: { 'content-type': 'application/json' } }); }
      return realFetch(input, init);
    });
  }, 120_000);
  afterAll(async () => { vi.restoreAllMocks(); await api?.close(); await pg?.stop(); });
  beforeEach(() => { __resetLedgerProbe(); failUploads = 0; });

  async function shop(tier = 'starter_5k') {
    const phone = `23480${Math.floor(10000000 + Math.random() * 89999999)}`;
    const id = await pg.sql(`INSERT INTO businesses (name, owner_phone, subscription_tier) VALUES ('S', '${phone}', '${tier}') RETURNING id`).then((o) => o.split('\n')[0]!);
    return { phone, id, actor: { phone, isStaff: false, user: { id: 'u1', role: 'owner' }, business: { id, name: 'Ada Fabrics', owner_phone: phone, subscription_tier: tier, rc_number: null, logo_url: 'none', pay_details: null } } as never };
  }
  const req = { customer_name: 'Mama Tunde', lines: [{ item_name: 'lace', quantity: 2, unit_price_ngn: 50000 }] } as never;
  const quotes = (b: string) => (api.tables.quotes ?? []).filter((q) => q.business_id === b);

  it('the same request run THREE times (retries / a stalled-job re-run): one invoice, one number, one charge', async () => {
    const s = await shop(); const scope = `msg:${rnd()}`;
    for (let i = 0; i < 3; i++) await withOpScope(scope, () => createQuote(s.actor, req));
    await settleScope(scope);
    expect(quotes(s.id).length).toBe(1); expect(quotes(s.id)[0]!.quote_no).toBe(1); expect(await col(s.id)).toBe(1);
  });
  it('the PDF fails twice then works: still ONE invoice and ONE charge, and no invoice number is burned', async () => {
    const s = await shop(); const scope = `msg:${rnd()}`; failUploads = 2; const seen: number[] = [];
    for (let attempt = 1; attempt <= 3; attempt++) {
      try { await withOpScope(scope, () => createQuote(s.actor, req)); break; } catch { seen.push(await col(s.id)); }
    }
    await settleScope(scope);
    expect(seen).toEqual([1, 1]);                                            // the charge was kept through the failures, not refunded and re-taken
    expect(quotes(s.id).length).toBe(1); expect(quotes(s.id)[0]!.quote_no).toBe(1); expect(await col(s.id)).toBe(1);
  });
  it('the PDF never works: the one charge is given back once, and the saved invoice row is not duplicated by the retries', async () => {
    const s = await shop(); const scope = `msg:${rnd()}`; failUploads = 99;
    for (let attempt = 1; attempt <= 3; attempt++) await withOpScope(scope, () => createQuote(s.actor, req)).catch(() => undefined);
    expect(await col(s.id)).toBe(1); expect(quotes(s.id).length).toBe(1);
    expect(await refundScope(scope)).toBe(1); expect(await refundScope(scope)).toBe(0); expect(await col(s.id)).toBe(0);
    failUploads = 0;
  });
  it('two DIFFERENT requests are two invoices with consecutive numbers', async () => {
    const s = await shop();
    await withOpScope(`msg:${rnd()}`, () => createQuote(s.actor, req)); await withOpScope(`msg:${rnd()}`, () => createQuote(s.actor, req));
    expect(quotes(s.id).map((q) => q.quote_no)).toEqual([1, 2]); expect(await col(s.id)).toBe(2);
  });
  it('two workers running the SAME request at once: one invoice', async () => {
    const s = await shop(); const scope = `msg:${rnd()}`;
    await Promise.all([withOpScope(scope, () => createQuote(s.actor, req)), withOpScope(scope, () => createQuote(s.actor, req))]);
    expect(quotes(s.id).length).toBe(1); expect(await col(s.id)).toBe(1);
  });
});
