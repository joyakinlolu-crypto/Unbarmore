/**
 * Confirming and undoing a ledger entry (the "logged transaction" allowance) through the REAL production functions and the REAL ledger in PostgreSQL.
 * The entry itself lives in the fake API's memory; the charge, settle, refund and the cap live in the database.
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
vi.mock('../flows/insights.js', () => ({ todayLine: async () => '📊 Today: …', periodRange: () => ({ from: new Date(), to: new Date() }), daysSince: () => 0 }));
vi.mock('../services/googleSheets.js', () => ({ appendLedgerRows: async () => undefined }));

import { startFakeApi, type FakeApi } from './helpers/fakeApi.js';
import { pgAvailable, pgRpc, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';
import { confirmAndRespond, undoAndRespond } from '../flows/ledger.js';
import { refundScope, settleScope, __resetLedgerProbe } from '../db/supabase.js';
import { withOpScope } from '../lib/opScope.js';

const port = (globalThis as { __PORT?: number }).__PORT!;
const rnd = () => Math.random().toString(36).slice(2, 10);

describe.skipIf(!pgAvailable())('transaction allowance lifecycle (real PostgreSQL ledger)', () => {
  let pg: ScratchPg; let api: FakeApi; let confirmBehaviour: (batch: string) => number | Error = () => 1; let undoResult = true;
  const col = (b: string) => pg.sql(`SELECT tx_logged_this_month FROM businesses WHERE id = '${b}'`).then(Number);
  const state = (op: string) => pg.sql(`SELECT COALESCE((SELECT state FROM usage_ops WHERE op_key = '${op}'), 'none')`);

  beforeAll(async () => {
    pg = await startScratchPg();
    const forward = /_op$|_scope$|stale_ops$|^consume_quota$|^refund_quota$/;
    api = await startFakeApi({ port, rpc: async (n, a) => {
      if (n === 'confirm_batch') { const r = confirmBehaviour(String(a.p_batch_id)); if (r instanceof Error) return { __httpError: { status: 500, body: { code: 'XX000', message: r.message } } }; if (r > 0) api.tables.transactions?.filter((t) => t.batch_id === a.p_batch_id).forEach((t) => { t.status = 'confirmed'; }); return r; }
      if (n === 'undo_batch') { api.tables.transactions?.filter((t) => t.batch_id === a.p_batch_id).forEach((t) => { t.status = 'undone'; }); return undoResult; }
      return forward.test(n) ? pgRpc(pg, n, a) : null;
    }, readTable: async (t, params) => { if (t !== 'usage_ops') return undefined; const where = [...params].filter(([k]) => ['op_key', 'scope'].includes(k)).map(([k, v]) => `${k} = '${v.replace(/^eq\./, '')}'`).join(' AND ');
      return JSON.parse(await pg.sql(`SELECT COALESCE(json_agg(t), '[]') FROM (SELECT * FROM usage_ops ${where ? 'WHERE ' + where : ''} LIMIT 50) t`)); } });
  }, 120_000);
  afterAll(async () => { await api?.close(); await pg?.stop(); });
  beforeEach(() => { __resetLedgerProbe(); confirmBehaviour = () => 1; undoResult = true; api.rpcCalls.length = 0; vi.spyOn(console, 'error').mockImplementation(() => undefined); vi.spyOn(console, 'warn').mockImplementation(() => undefined); });

  async function entry() {
    const phone = `23480${Math.floor(10000000 + Math.random() * 89999999)}`;
    const biz = await pg.sql(`INSERT INTO businesses (name, owner_phone, subscription_tier) VALUES ('S', '${phone}', 'free_limited') RETURNING id`).then((o) => o.split('\n')[0]!);
    const batchId = `batch-${rnd()}`;
    const row = { id: `t-${rnd()}`, business_id: biz, batch_id: batchId, status: 'pending_confirm', source_channel: 'whatsapp_text', tx_type: 'sale', description: 'lace', quantity: 1, unit_price_ngn: 5000, total_amount_ngn: 5000, amount_paid_ngn: 5000, payment_method: 'cash', logged_by_user_id: 'u1', transaction_date: new Date().toISOString(), created_at: new Date().toISOString(), product_id: null, customer_id: null, customers: null };
    api.tables.transactions = [...(api.tables.transactions ?? []), row];
    const actor = { phone, isStaff: false, user: { id: 'u1', role: 'owner', full_name: 'Ada' }, business: { id: biz, name: 'Ada Fabrics', owner_phone: phone, subscription_tier: 'free_limited', tx_logged_this_month: 0, rc_number: null, total_value_recovered_ngn: 0, google_sheet_id: null, logo_url: 'none' } } as never;
    return { phone, biz, batchId, row, actor, op: `batch:${batchId}:tx`, scope: `msg:${rnd()}` };
  }
  const run = <T>(scope: string, fn: () => Promise<T>) => withOpScope(scope, fn);

  it('confirm: charged once, then SETTLED when the message finishes', async () => {
    const e = await entry();
    await run(e.scope, () => confirmAndRespond(e.actor, e.batchId)); await settleScope(e.scope);
    expect(await col(e.biz)).toBe(1); expect(await state(e.op)).toBe('settled');
  });
  it('the database errors on the first attempts and works on the 3rd: ONE charge, kept across the failures, never refunded and re-charged', async () => {
    const e = await entry(); let calls = 0; const seen: number[] = [];
    confirmBehaviour = () => { calls += 1; return calls < 3 ? new Error('db blip') : 1; };
    for (let attempt = 1; attempt <= 3; attempt++) {
      try { await run(e.scope, () => confirmAndRespond(e.actor, e.batchId)); break; } catch { seen.push(await col(e.biz)); }
    }
    await settleScope(e.scope);
    expect(seen).toEqual([1, 1]); expect(await col(e.biz)).toBe(1); expect(await state(e.op)).toBe('settled');
    expect(api.rpcCalls.filter((c) => /^refund/.test(c.name)).length).toBe(0);
  });
  it('it never works: kept through the retries, given back ONCE when the message fails for good', async () => {
    const e = await entry(); confirmBehaviour = () => new Error('db down');
    for (let attempt = 1; attempt <= 3; attempt++) await run(e.scope, () => confirmAndRespond(e.actor, e.batchId)).catch(() => undefined);
    expect(await col(e.biz)).toBe(1);
    expect(await refundScope(e.scope)).toBe(1); expect(await refundScope(e.scope)).toBe(0);
    expect(await col(e.biz)).toBe(0); expect(await state(e.op)).toBe('refunded');
  });
  it('a double tap: two confirmations at once share ONE charge, and the one that lost the race does not refund the winner', async () => {
    const e = await entry(); let first = true;
    confirmBehaviour = () => { if (first) { first = false; return 1; } return 0; };            // the second confirm finds it already confirmed
    await Promise.all([run(e.scope, () => confirmAndRespond(e.actor, e.batchId)), run(`${e.scope}-b`, () => confirmAndRespond(e.actor, e.batchId))]);
    await settleScope(e.scope); await settleScope(`${e.scope}-b`);
    expect(await col(e.biz)).toBe(1);
  });
  it('lost the race and nobody confirmed it (the entry was cancelled in between): the charge is for nothing and goes back at once', async () => {
    const e = await entry(); confirmBehaviour = () => 0;
    await run(e.scope, () => confirmAndRespond(e.actor, e.batchId)); await settleScope(e.scope);
    expect(await col(e.biz)).toBe(0); expect(await state(e.op)).toBe('refunded');
  });
  it('UNDO of a confirmed entry gives the unit back, once, even though it was settled', async () => {
    const e = await entry();
    await run(e.scope, () => confirmAndRespond(e.actor, e.batchId)); await settleScope(e.scope);
    expect(await col(e.biz)).toBe(1);
    await run(`undo-${e.scope}`, () => undoAndRespond(e.actor, e.batchId)); await run(`undo2-${e.scope}`, () => undoAndRespond(e.actor, e.batchId));
    expect(await col(e.biz)).toBe(0); expect(await state(e.op)).toBe('refunded');
  });
  it('the monthly cap (60 on the free plan) still stops the 61st entry', async () => {
    const e = await entry();
    await pg.sql(`UPDATE businesses SET tx_logged_this_month = 60 WHERE id = '${e.biz}'`);
    const r = await run(e.scope, () => confirmAndRespond(e.actor, e.batchId));
    expect(JSON.stringify(r.toPayload())).toMatch(/limit|free|upgrade|Starter/i);
    expect(await col(e.biz)).toBe(60);
  });
});
