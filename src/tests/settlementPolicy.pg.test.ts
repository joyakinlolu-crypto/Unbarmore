/**
 * THE SETTLEMENT POLICY: unresolved charges stay charged; settlement is retried idempotently; a charge is refunded only when NON-COMPLETION IS ESTABLISHED;
 * ambiguous ones wait for a person; delivered work is never refunded because settlement was late.
 *
 * REAL: PostgreSQL (the ledger SQL), Redis (the pending queue), BullMQ (job states are the evidence), the production reconciler, failure handlers and worker code.
 * FAKE: the HTTP API in front of the database, which can be switched OFF (503) to simulate a Supabase outage of any length (helpers/fakeApi.ts `down`).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const port = 41000 + Math.floor(Math.random() * 8000);
  (globalThis as { __PORT?: number }).__PORT = port;
  Object.assign(process.env, {
    SUPABASE_URL: `http://127.0.0.1:${port}`, SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'PNID', WHATSAPP_GRAPH_BASE: `http://127.0.0.1:${port}`,
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x', ADMIN_PHONE: '2348099999999',
    REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379', QUEUE_NAMESPACE: `t-policy-${Math.random().toString(36).slice(2, 8)}`,
  });
  delete process.env.OPS_ALERT_PHONE;
});

import { UnrecoverableError, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { startFakeApi, type FakeApi } from './helpers/fakeApi.js';
import { pgAvailable, pgRpc, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';
import { inboundQueue } from '../lib/queues.js';
import { PENDING_KEY, queueLedgerAction, settleScopeSafely, refundScopeSafely, __ledgerActionsRedis } from '../lib/ledgerActions.js';
import { reconcileOpenCharges } from '../jobs/ledgerReconcile.js';
import { runInScope } from '../lib/opScope.js';
import { consumeQuota, __resetLedgerProbe } from '../db/supabase.js';
import { onInboundFailed, onImageBatchFailed } from '../workers/messageWorker.js';
import { classifyFailure } from '../lib/failureKind.js';
import { __test as cron } from '../jobs/cronJobs.js';

const port = (globalThis as { __PORT?: number }).__PORT!;
const redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
const rnd = () => Math.random().toString(36).slice(2, 10);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!pgAvailable())('settlement policy (real PostgreSQL + Redis + BullMQ)', () => {
  let pg: ScratchPg; let api: FakeApi; let down = false; const failSends = new Set<string>(); const owners = new Map<string, Record<string, unknown>>();
  const workers: Worker[] = [];
  const q = (v: string) => `'${v.replace(/'/g, "''")}'`;
  const col = (b: string, c = 'pdf_receipts_used_this_month') => pg.sql(`SELECT ${c} FROM businesses WHERE id = ${q(b)}`).then(Number);
  const state = (op: string) => pg.sql(`SELECT COALESCE((SELECT state FROM usage_ops WHERE op_key = ${q(op)}), 'none')`);
  const reviewed = (scope: string) => pg.sql(`SELECT COALESCE(bool_and(review_at IS NOT NULL), false) FROM usage_ops WHERE scope = ${q(scope)}`);
  const refundCalls = () => api.rpcCalls.filter((c) => /^refund/.test(c.name)).length;
  const backdate = (scope: string, hours: number) => pg.sql(`UPDATE usage_ops SET created_at = NOW() - INTERVAL '${hours} hours' WHERE scope = ${q(scope)}`);

  async function shop(tier = 'starter_5k') {
    const phone = `23480${Math.floor(10000000 + Math.random() * 89999999)}`;
    const id = await pg.sql(`INSERT INTO businesses (name, owner_phone, subscription_tier) VALUES ('S', '${phone}', '${tier}') RETURNING id`).then((o) => o.split('\n')[0]!);
    const now = new Date().toISOString();
    const business = { id, name: 'Ada Fabrics', owner_phone: phone, subscription_tier: tier, created_at: now, trial_ends_at: now, subscription_expires_at: now, logo_url: 'none', videos_used_this_month: 0, video_credits: 0, ceo_reports_used_this_month: 0 };
    owners.set(phone, { id: `u-${id}`, business_id: id, phone_number: phone, full_name: 'Ada', role: 'owner', is_active: true, businesses: business });
    return { phone, id, business };
  }
  /** An open charge for `scope`, made through the production charge function inside the scope. */
  async function charge(s: { id: string; business: Record<string, unknown> }, scope: string) {
    __resetLedgerProbe();
    return runInScope(scope, () => consumeQuota(s.business as never, 'pdf_receipts_used_this_month'));
  }
  // alerts are raised in the background (they never block the work): wait briefly for them to land in the owner's missed-alerts queue
  const alertsQueued = async () => { let n = 0; for (let i = 0; i < 40 && n === 0; i++) { n = await redis.llen('alerts:missed'); if (!n) await sleep(50); } return n; };

  beforeAll(async () => {
    pg = await startScratchPg();
    api = await startFakeApi({ port, unique: { video_jobs: ['op_key'], quotes: ['op_key'], outbound_log: ['business_id', 'kind', 'period_key'] }, failSendsTo: failSends, defaults: { video_jobs: { status: 'queued' }, quotes: { status: 'open' } }, down: () => down,
      owner: (p) => owners.get(p) ?? null, rpc: (n, a) => (n === 'reset_monthly_usage' ? null : pgRpc(pg, n, a)),
      writeTable: async (method, t, params, body) => {
        if (t !== 'usage_ops' || method !== 'PATCH') return false;
        const b = body as { review_at?: string; review_note?: string }; const where = [...params].filter(([k, v]) => ['scope', 'state'].includes(k) && v.startsWith('eq.')).map(([k, v]) => `${k} = '${v.slice(3)}'`);
        if (params.get('review_at') === 'is.null') where.push('review_at IS NULL');
        await pg.sql(`UPDATE usage_ops SET review_at = '${b.review_at}', review_note = '${String(b.review_note ?? '').replace(/'/g, "''")}' WHERE ${where.join(' AND ') || 'false'}`); return true;
      },
      readTable: async (t, params) => { if (t !== 'usage_ops') return undefined; const where = [...params].filter(([k, v]) => ['op_key', 'scope', 'state'].includes(k) && v.startsWith('eq.')).map(([k, v]) => `${k} = '${v.slice(3)}'`).join(' AND ');
        const lt = params.get('created_at')?.startsWith('lt.') ? ` AND created_at < '${params.get('created_at')!.slice(3)}'` : ''; const nul = params.get('review_at') === 'is.null' ? ' AND review_at IS NULL' : '';
        return JSON.parse(await pg.sql(`SELECT COALESCE(json_agg(t), '[]') FROM (SELECT * FROM usage_ops WHERE true ${where ? 'AND ' + where : ''}${lt}${nul} ORDER BY created_at LIMIT 500) t`)); } });
  }, 120_000);
  afterAll(async () => { for (const w of workers) await w.close(true); await api?.close(); await pg?.stop(); await inboundQueue.close(); await redis.quit(); await __ledgerActionsRedis().quit(); });
  beforeEach(async () => { await pg.sql(`UPDATE usage_ops SET state = 'refunded' WHERE state = 'charged'`); down = false; __resetLedgerProbe(); api.sent.length = 0; api.rpcCalls.length = 0; await redis.del(PENDING_KEY, 'alerts:missed', 'alerts:log', ...(await redis.keys('alert:d:*')), ...(await redis.keys('alert:hour:*'))); vi.spyOn(console, 'error').mockImplementation(() => undefined); vi.spyOn(console, 'warn').mockImplementation(() => undefined); });

  describe('Supabase unavailable for an extended period', () => {
    it('finished work cannot be settled: the settlement is QUEUED (job does not fail, work is not re-run), stays charged through repeated failed reconciliations, and is applied when the database returns', async () => {
      const s = await shop(); const scope = `msg:${rnd()}`;
      await charge(s, scope); expect(await col(s.id)).toBe(1);
      down = true;
      expect(await settleScopeSafely(scope, [`${scope}:q:pdf_receipts_used_this_month:1`])).toBe('queued');          // no throw: the job finishes
      for (let i = 0; i < 4; i++) { const r = await reconcileOpenCharges(); expect(r.applied).toBe(0); expect(r.stillPending).toBe(1); await sleep(50); }   // the outage goes on
      down = false;
      expect(await state(`${scope}:q:pdf_receipts_used_this_month:1`)).toBe('charged'); expect(await col(s.id)).toBe(1);            // stayed charged, never refunded
      const r = await reconcileOpenCharges();
      expect(r.applied).toBe(1); expect(await state(`${scope}:q:pdf_receipts_used_this_month:1`)).toBe('settled'); expect(await col(s.id)).toBe(1);
      expect(refundCalls()).toBe(0);
      expect((await reconcileOpenCharges()).applied).toBe(0);                                                         // idempotent: nothing left to do
      expect(await redis.hlen(PENDING_KEY)).toBe(0);
    }, 60_000);

    it('"an outage of many hours" changes nothing: delayed settlement still settles, it never refunds delivered work', async () => {
      const s = await shop(); const scope = `msg:${rnd()}`;
      await charge(s, scope); down = true; await settleScopeSafely(scope, [`${scope}:q:pdf_receipts_used_this_month:1`]);
      const raw = JSON.parse((await redis.hget(PENDING_KEY, scope))!); raw.at = Date.now() - 20 * 3600_000; await redis.hset(PENDING_KEY, scope, JSON.stringify(raw));
      await backdate(scope, 20);                                                                                       // …after 20 hours
      down = false; await reconcileOpenCharges();
      expect(await state(`${scope}:q:pdf_receipts_used_this_month:1`)).toBe('settled'); expect(await col(s.id)).toBe(1); expect(refundCalls()).toBe(0);
    }, 60_000);

    it('a refund that cannot be written during an outage is queued and applied afterwards, once', async () => {
      const s = await shop(); const scope = `msg:${rnd()}`; await charge(s, scope);
      down = true; expect(await refundScopeSafely(scope)).toBe('queued'); down = false;
      expect(await col(s.id)).toBe(1);
      await reconcileOpenCharges(); await reconcileOpenCharges();
      expect(await col(s.id)).toBe(0); expect(refundCalls()).toBe(1);
    }, 60_000);

    it('if delivery AND settlement are both queued for one scope, delivered work wins', async () => {
      const s = await shop(); const scope = `msg:${rnd()}`; await charge(s, scope);
      await queueLedgerAction(scope, 'settle', null); await queueLedgerAction(scope, 'refund');
      expect(JSON.parse((await redis.hget(PENDING_KEY, scope))!).action).toBe('settle');
      await reconcileOpenCharges(); expect(await col(s.id)).toBe(1); expect(refundCalls()).toBe(0);
    });

    it('database AND Redis both unavailable: the settlement throws (the job retries; the work is idempotent), and nothing is refunded', async () => {
      const s = await shop(); const scope = `msg:${rnd()}`; await charge(s, scope);
      down = true; const r = __ledgerActionsRedis(); const orig = r.hget.bind(r); (r as unknown as { hget: unknown }).hget = async () => { throw new Error('redis down'); };
      try { await expect(settleScopeSafely(scope, null)).rejects.toThrow(/could not settle or queue/); } finally { (r as unknown as { hget: unknown }).hget = orig; down = false; }
      expect(await col(s.id)).toBe(1); expect(refundCalls()).toBe(0);
    }, 60_000);
  });

  describe('refund ONLY when non-completion is established (evidence), otherwise ambiguous = stays charged + alert', () => {
    const addJobWith = async (id: string, how: 'completed' | 'failed' | 'stalled' | 'active' | 'delayed') => {
      const jobId = `wa-${id}`;
      if (how === 'delayed') { await inboundQueue.add('msg', { x: 1 } as never, { jobId, delay: 3_600_000 }); return; }
      let release: () => void = () => undefined; const gate = new Promise<void>((r) => { release = r; });
      const w = new Worker(inboundQueue.name, async () => { if (how === 'failed') throw new Error('boom'); if (how === 'stalled') throw new UnrecoverableError('job stalled more than allowable limit'); if (how === 'active') await gate; }, { connection: { url: process.env.REDIS_URL } as never });
      workers.push(w); if (how === 'active') w.on('closing', () => release());
      await inboundQueue.add('msg', { x: 1 } as never, { jobId, attempts: 1 });
      const t0 = Date.now(); while (Date.now() - t0 < 10000) { const st = await (await inboundQueue.getJob(jobId))?.getState(); if (st === (how === 'stalled' ? 'failed' : how)) break; await sleep(50); }
      if (how !== 'active') await w.close(true);
    };
    const openFor = async (how: Parameters<typeof addJobWith>[1] | 'none') => { const s = await shop(); const id = rnd(); const scope = `msg:${id}`; await charge(s, scope); await backdate(scope, 5); if (how !== 'none') await addJobWith(id, how); return { s, scope }; };

    it('the message job COMPLETED (settlement was lost): settled, not refunded, however old', async () => { const { s, scope } = await openFor('completed'); await reconcileOpenCharges(); expect(await col(s.id)).toBe(1); expect(refundCalls()).toBe(0); expect(await pg.sql(`SELECT count(*) FROM usage_ops WHERE scope = ${q(scope)} AND state = 'settled'`)).toBe('1'); });
    it('the message job FAILED by throwing (non-completion established): refunded', async () => { const { s } = await openFor('failed'); await reconcileOpenCharges(); expect(await col(s.id)).toBe(0); });
    it('the job was ABANDONED after its worker kept dying (stalled): AMBIGUOUS: stays charged, marked for review, administrator alerted, not refunded', async () => {
      const { s, scope } = await openFor('stalled'); const r = await reconcileOpenCharges();
      expect(r.ambiguous).toEqual([scope]); expect(await col(s.id)).toBe(1); expect(refundCalls()).toBe(0); expect(await reviewed(scope)).toBe('t');
      expect(await alertsQueued()).toBeGreaterThanOrEqual(1);
    }, 30_000);
    it('no trace of the job at all: AMBIGUOUS, stays charged', async () => { const { s, scope } = await openFor('none'); expect((await reconcileOpenCharges()).ambiguous).toEqual([scope]); expect(await col(s.id)).toBe(1); expect(refundCalls()).toBe(0); });
    it('the job is still waiting (delayed): left alone (not settled, not refunded, not flagged)', async () => { const { s, scope } = await openFor('delayed'); const r = await reconcileOpenCharges(); expect(r.waiting).toBe(1); expect(await col(s.id)).toBe(1); expect(refundCalls()).toBe(0); expect(await reviewed(scope)).toBe('f'); });
    it('a young open charge (under 30 minutes) is not even looked at', async () => { const s = await shop(); const scope = `msg:${rnd()}`; await charge(s, scope); const r = await reconcileOpenCharges(); expect(r.ambiguous).toEqual([]); expect(r.waiting + r.settled + r.refunded).toBe(0); });
    it('an ambiguous charge is raised ONCE (not every five minutes), and a person can settle or refund it with the documented SQL', async () => {
      const a = await openFor('none'); await reconcileOpenCharges(); expect(await alertsQueued()).toBeGreaterThanOrEqual(1);
      const again = await reconcileOpenCharges(); expect(again.ambiguous).toEqual([]);                                       // already marked: not re-flagged
      await pg.sql(`SELECT refund_scope(${q(a.scope)})`); expect(await col(a.s.id)).toBe(0);
      const b = await openFor('none'); await reconcileOpenCharges(); await pg.sql(`SELECT settle_scope(${q(b.scope)})`); expect(await col(b.s.id)).toBe(1);
    }, 30_000);
    it('VIDEO evidence: completed → settle, failed (cancelled) → refund, still rendering → wait, unknown → ambiguous', async () => {
      const mk = async (status: string | null) => { const s = await shop(); const vid = rnd(); const scope = `video:${vid}`;
        await pg.sql(`SELECT consume_quota_op('${scope}:incl', '${scope}', ${q(s.id)}, 'videos_used_this_month', 15, 1)`); await backdate(scope, 5);
        if (status) (api.tables.video_jobs ??= []).push({ id: vid, business_id: s.id, status }); return { s, scope }; };
      const done = await mk('completed'), failed = await mk('failed'), running = await mk('processing'), unknown = await mk(null);
      const r = await reconcileOpenCharges();
      expect(await col(done.s.id, 'videos_used_this_month')).toBe(1); expect(await col(failed.s.id, 'videos_used_this_month')).toBe(0);
      expect(await col(running.s.id, 'videos_used_this_month')).toBe(1); expect(await col(unknown.s.id, 'videos_used_this_month')).toBe(1);
      expect(r.ambiguous).toContain(unknown.scope); expect(r.waiting).toBeGreaterThanOrEqual(1);
    }, 30_000);
  });

  describe('retry-path changes: a charge for something the finishing run did not need is NOT settled', () => {
    it('attempt 1 charged a scan and failed; attempt 2 delivered something else: the scan is given back, the delivered feature settled', async () => {
      const s = await shop(); const scope = `msg:${rnd()}`; __resetLedgerProbe();
      await runInScope(scope, async () => { await consumeQuota(s.business as never, 'ocr_scans_used_this_month'); throw new Error('Gemini 503'); }).catch(() => undefined);   // attempt 1
      expect(await col(s.id, 'ocr_scans_used_this_month')).toBe(1);
      const { touched } = await runInScope(scope, async () => consumeQuota(s.business as never, 'pdf_receipts_used_this_month'));                                         // attempt 2: a different path
      await settleScopeSafely(scope, touched);
      expect(await col(s.id, 'ocr_scans_used_this_month')).toBe(0); expect(await col(s.id)).toBe(1);
      expect(await pg.sql(`SELECT string_agg(state, ',' ORDER BY op_key) FROM usage_ops WHERE scope = ${q(scope)}`)).toBe('refunded,settled');
    });
    it('when the finishing run uses the SAME charge it is reused and settled (the common case): nothing is refunded', async () => {
      const s = await shop(); const scope = `msg:${rnd()}`; __resetLedgerProbe();
      await runInScope(scope, async () => { await consumeQuota(s.business as never, 'pdf_receipts_used_this_month'); throw new Error('upload failed'); }).catch(() => undefined);
      const { touched } = await runInScope(scope, async () => consumeQuota(s.business as never, 'pdf_receipts_used_this_month'));
      await settleScopeSafely(scope, touched);
      expect(await col(s.id)).toBe(1); expect(refundCalls()).toBe(0);
    });
    it('a run that used nothing gives back everything an earlier attempt charged', async () => {
      const s = await shop(); const scope = `msg:${rnd()}`; __resetLedgerProbe();
      await runInScope(scope, async () => { await consumeQuota(s.business as never, 'pdf_receipts_used_this_month'); throw new Error('x'); }).catch(() => undefined);
      const { touched } = await runInScope(scope, async () => 'answered from memory'); await settleScopeSafely(scope, touched);
      expect(await col(s.id)).toBe(0);
    });
  });

  describe('failure handlers decide by WHY the job failed', () => {
    const job = (scope: string, phone: string) => ({ id: 'j1', data: { msg: { id: scope.slice(4), from: phone, type: 'text' }, phone }, attemptsMade: 3, opts: { attempts: 3 } }) as never;
    it('the work threw on its last attempt → refunded; the customer is told', async () => {
      const s = await shop(); const scope = `msg:${rnd()}`; await charge(s, scope);
      await onInboundFailed(job(scope, s.phone), new Error('upload failed'));
      expect(await col(s.id)).toBe(0); expect(api.sent.some((m) => m.to === s.phone && /couldn.t process that/.test(JSON.stringify(m.body)))).toBe(true);
    });
    it('BullMQ GAVE UP because the worker kept dying → NOT refunded (it may have been delivered), marked for review, neutral message', async () => {
      const s = await shop(); const scope = `msg:${rnd()}`; await charge(s, scope);
      await onInboundFailed(job(scope, s.phone), new UnrecoverableError('job stalled more than allowable limit'));
      expect(await col(s.id)).toBe(1); expect(refundCalls()).toBe(0); expect(await reviewed(scope)).toBe('t');
      expect(api.sent.some((m) => m.to === s.phone && /could not confirm/.test(JSON.stringify(m.body)))).toBe(true);
    });
    it('"finished but could not be settled" → NOT refunded and no apology (the customer was served)', async () => {
      const s = await shop(); const scope = `msg:${rnd()}`; await charge(s, scope);
      const err = new Error('x'); err.name = 'SettlementUnavailableError';
      await onInboundFailed(job(scope, s.phone), err);
      expect(await col(s.id)).toBe(1); expect(refundCalls()).toBe(0); expect(api.sent.filter((m) => m.to === s.phone).length).toBe(0);
    });
    it('a photo-batch job BullMQ gave up on → not refunded, slot freed, neutral message', async () => {
      const s = await shop(); const batch = rnd(); await charge(s, `batch:${batch}`);
      await redis.rpush(`img_inflight:${s.phone}`, '{"mediaId":"a"}'); await redis.hset(`img_inflight_meta:${s.phone}`, 'owner', 'jx', 'batch', batch, 'at', String(Date.now()));
      await onImageBatchFailed({ id: 'jx', data: { phone: s.phone }, attemptsMade: 1, opts: { attempts: 3 }, getState: async () => 'failed' } as never, new UnrecoverableError('job stalled more than allowable limit'));
      expect(await col(s.id)).toBe(1); expect(refundCalls()).toBe(0); expect(await redis.exists(`img_inflight:${s.phone}`)).toBe(0);
      await waitForSend(s.phone, /could not confirm/);
    });
    it('classification: only "the work threw" is non-completion', () => {
      expect(classifyFailure(new Error('boom'))).toBe('not_completed');
      expect(classifyFailure(new UnrecoverableError('job stalled more than allowable limit'))).toBe('ambiguous');
      expect(classifyFailure(Object.assign(new Error('x'), { name: 'SettlementUnavailableError' }))).toBe('settlement');
    });
    const waitForSend = async (phone: string, re: RegExp) => { const t0 = Date.now(); while (!api.sent.some((m) => m.to === phone && re.test(JSON.stringify(m.body)))) { if (Date.now() - t0 > 10000) throw new Error('no message'); await sleep(50); } };
  });

  describe('the weekly report charge is in the ledger', () => {
    const bizRow = (s: { business: Record<string, unknown> }) => ({ ...s.business, referral_wallet_ngn: 0, studio_theme: 'clean_minimalist', tx_logged_this_month: 0, pdf_receipts_used_this_month: 0, ocr_scans_used_this_month: 0 });
    it('sent: charged once and settled; a second run of the same week neither charges nor sends again', async () => {
      const s = await shop(); api.tables.businesses = [bizRow(s)];
      await cron.sundayCeo();
      expect(api.sent.filter((m) => m.to === s.phone && m.body.type === 'template').length).toBe(1);
      expect(await col(s.id, 'ceo_reports_used_this_month')).toBe(1); expect(await pg.sql(`SELECT string_agg(state, ',') FROM usage_ops WHERE business_id = ${q(s.id)}`)).toBe('settled');
      await cron.sundayCeo();
      expect(api.sent.filter((m) => m.to === s.phone && m.body.type === 'template').length).toBe(1); expect(await col(s.id, 'ceo_reports_used_this_month')).toBe(1);
    }, 60_000);
    it('the send FAILS: the allowance is given back, the week\'s claim is released, and a later re-run delivers it with exactly one charge', async () => {
      const s = await shop(); api.tables.businesses = [bizRow(s)]; failSends.add(s.phone);
      await cron.sundayCeo();                                                              // the send throws inside the shop's own try/catch
      expect(api.sent.filter((m) => m.to === s.phone).length).toBe(0);
      expect(await col(s.id, 'ceo_reports_used_this_month')).toBe(0);                      // the allowance came back
      expect((api.tables.outbound_log ?? []).filter((r) => r.business_id === s.id).length).toBe(0);   // the week is not lost
      failSends.delete(s.phone);
      await cron.sundayCeo();                                                              // a person re-runs it
      expect(api.sent.filter((m) => m.to === s.phone && m.body.type === 'template').length).toBe(1);
      expect(await col(s.id, 'ceo_reports_used_this_month')).toBe(1); expect(await pg.sql(`SELECT string_agg(state, ',') FROM usage_ops WHERE business_id = ${q(s.id)}`)).toBe('settled');   // ONE ledger row: refunded after the failed send, re-armed and settled by the re-run
    }, 60_000);
    it('the allowance is used up (a trial shop already had its one report): nothing is charged, nothing is sent', async () => {
      const s = await shop('trial'); await pg.sql(`UPDATE businesses SET ceo_reports_used_this_month = 1 WHERE id = ${q(s.id)}`); api.tables.businesses = [bizRow(s)];
      await cron.sundayCeo();
      expect(api.sent.filter((m) => m.to === s.phone).length).toBe(0); expect(await col(s.id, 'ceo_reports_used_this_month')).toBe(1);
    }, 60_000);
  });
});
