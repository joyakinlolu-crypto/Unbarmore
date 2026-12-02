/**
 * The usage ledger (migrations 025 + 026) against REAL PostgreSQL, including concurrent sessions (every call is its own psql process).
 * Establishes: charge once / reuse / settle / refund-once semantics, cap enforcement under concurrency, the stale-charge safety net, privileges,
 * and RECONCILIATION: after any mix of concurrent operations the business counters equal what the ledger says is charged or settled.
 * Mutation checks live in the last block: deliberately broken copies of the functions must be caught by the same reconciliation.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrationSql, pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

describe.skipIf(!pgAvailable())('usage ledger on real PostgreSQL', () => {
  let pg: ScratchPg; let biz = ''; let seq = 0;
  const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const newBiz = async (tier = 'starter_5k', extra = '') => pg.sql(`INSERT INTO businesses (name, owner_phone, subscription_tier ${extra ? ', ' + extra.split('=')[0] : ''}) VALUES ('B${++seq}', 'p${seq}${Date.now()}', '${tier}' ${extra ? ', ' + extra.split('=')[1] : ''}) RETURNING id`).then((o) => o.split('\n')[0]!);
  const consume = (op: string, scope: string, b: string, metric = 'ocr_scans_used_this_month', cap = 100, amt = 1) => `SELECT consume_quota_op(${q(op)}, ${q(scope)}, ${q(b)}, ${q(metric)}, ${cap}, ${amt})`;
  const counter = (b: string, col = 'ocr_scans_used_this_month') => pg.sql(`SELECT ${col} FROM businesses WHERE id = ${q(b)}`).then(Number);
  const state = (op: string) => pg.sql(`SELECT COALESCE((SELECT state FROM usage_ops WHERE op_key = ${q(op)}), 'none')`);
  /** The reconciliation: for this business and metric, the counter must equal the sum of operations the ledger says are charged or settled. */
  const reconcile = async (b: string, metric: string) => {
    const c = await counter(b, metric);
    const l = Number(await pg.sql(`SELECT COALESCE(SUM(amount), 0) FROM usage_ops WHERE business_id = ${q(b)} AND kind = 'quota' AND metric = ${q(metric)} AND state IN ('charged', 'settled')`));
    return { counter: c, ledger: l, ok: c === l };
  };

  beforeAll(async () => { pg = await startScratchPg(); biz = await newBiz(); }, 120_000);
  afterAll(async () => { await pg?.stop(); });

  describe('lifecycle', () => {
    it('charges once, and every retry of the same operation reuses the charge', async () => {
      const b = await newBiz();
      expect(await pg.sql(consume('m1:ocr:1', 'm1', b))).toBe('t');
      expect(await pg.sql(consume('m1:ocr:1', 'm1', b))).toBe('t');         // a retry
      expect(await pg.sql(consume('m1:ocr:1', 'm1', b))).toBe('t');         // a stalled-job re-run
      expect(await counter(b)).toBe(1); expect(await state('m1:ocr:1')).toBe('charged');
    });
    it('a different operation is a different charge', async () => {
      const b = await newBiz(); await pg.sql(consume('a', 's', b)); await pg.sql(consume('b', 's', b));
      expect(await counter(b)).toBe(2);
    });
    it('over the cap: refused, no counter change, and NO ledger row is left behind', async () => {
      const b = await newBiz();
      expect(await pg.sql(consume('c1', 's', b, 'ocr_scans_used_this_month', 1))).toBe('t');
      expect(await pg.sql(consume('c2', 's', b, 'ocr_scans_used_this_month', 1))).toBe('f');
      expect(await counter(b)).toBe(1); expect(await state('c2')).toBe('none');
    });
    it('settle makes the charge final: a later permanent-failure refund of the scope does nothing', async () => {
      const b = await newBiz(); await pg.sql(consume('s1', 'scopeS', b));
      expect(await pg.sql(`SELECT settle_scope('scopeS')`)).toBe('1');
      expect(await pg.sql(`SELECT refund_scope('scopeS')`)).toBe('0');
      expect(await counter(b)).toBe(1); expect(await state('s1')).toBe('settled');
    });
    it('permanent failure refunds exactly once, however often it is called', async () => {
      const b = await newBiz(); await pg.sql(consume('f1', 'scopeF', b)); await pg.sql(consume('f2', 'scopeF', b));
      expect(await counter(b)).toBe(2);
      expect(await pg.sql(`SELECT refund_scope('scopeF')`)).toBe('2');
      expect(await pg.sql(`SELECT refund_scope('scopeF')`)).toBe('0');
      expect(await pg.sql(`SELECT refund_op('f1')`)).toBe('f');
      expect(await counter(b)).toBe(0);
    });
    it('refunding an operation that was never charged does nothing (no negative balance, no phantom credit)', async () => {
      const b = await newBiz();
      expect(await pg.sql(`SELECT refund_op('never-charged')`)).toBe('f'); expect(await pg.sql(`SELECT refund_scope('no-such-scope')`)).toBe('0');
      expect(await counter(b)).toBe(0);
    });
    it('a settled charge is given back only when the caller says so (undoing a confirmed entry)', async () => {
      const b = await newBiz(); await pg.sql(consume('u1', 'sU', b)); await pg.sql(`SELECT settle_scope('sU')`);
      expect(await pg.sql(`SELECT refund_op('u1')`)).toBe('f'); expect(await counter(b)).toBe(1);
      expect(await pg.sql(`SELECT refund_op('u1', TRUE)`)).toBe('t'); expect(await counter(b)).toBe(0);
      expect(await pg.sql(`SELECT refund_op('u1', TRUE)`)).toBe('f'); expect(await counter(b)).toBe(0);
    });
    it('after a permanent-failure refund, asking again for the same operation charges again', async () => {
      const b = await newBiz(); await pg.sql(consume('r1', 'sR', b)); await pg.sql(`SELECT refund_scope('sR')`);
      expect(await counter(b)).toBe(0);
      expect(await pg.sql(consume('r1', 'sR2', b))).toBe('t');
      expect(await counter(b)).toBe(1); expect(await state('r1')).toBe('charged');
    });
    it('a refused re-charge leaves the operation refunded (not charged)', async () => {
      const b = await newBiz(); await pg.sql(consume('x1', 'sX', b, 'ocr_scans_used_this_month', 1)); await pg.sql(`SELECT refund_scope('sX')`);
      await pg.sql(consume('x2', 'sY', b, 'ocr_scans_used_this_month', 1));       // takes the only unit
      expect(await pg.sql(consume('x1', 'sX', b, 'ocr_scans_used_this_month', 1))).toBe('f');
      expect(await state('x1')).toBe('refunded'); expect(await counter(b)).toBe(1);
    });
    it('video credits and template flyers follow the same lifecycle', async () => {
      const b = await newBiz('starter_5k', 'video_credits=2');
      expect(await pg.sql(`SELECT consume_video_credit_op('v1', 'sv', ${q(b)})`)).toBe('t');
      expect(await pg.sql(`SELECT consume_video_credit_op('v1', 'sv', ${q(b)})`)).toBe('t');
      expect(await counter(b, 'video_credits')).toBe(1);
      expect(await pg.sql(`SELECT consume_flyer_op('fl1', 'sv', ${q(b)}, 3, '2026-12')`)).toBe('t');
      expect(await pg.sql(`SELECT consume_flyer_op('fl1', 'sv', ${q(b)}, 3, '2026-12')`)).toBe('t');
      expect(await counter(b, 'flyers_used_this_month')).toBe(1);
      expect(await pg.sql(`SELECT refund_scope('sv')`)).toBe('2');
      expect(await counter(b, 'video_credits')).toBe(2); expect(await counter(b, 'flyers_used_this_month')).toBe(0);
    });
    it('a bought credit cannot be spent when there is none, and leaves no row', async () => {
      const b = await newBiz('starter_5k', 'video_credits=0');
      expect(await pg.sql(`SELECT consume_video_credit_op('vz', 'sz', ${q(b)})`)).toBe('f'); expect(await state('vz')).toBe('none');
    });
    it('settle_scope_keep: settles what the finishing run used and GIVES BACK what an earlier attempt charged for something the finishing run did not need', async () => {
      const b = await newBiz();
      await pg.sql(consume('k:ocr:1', 'msgK', b, 'ocr_scans_used_this_month')); await pg.sql(consume('k:pdf:1', 'msgK', b, 'pdf_receipts_used_this_month')); await pg.sql(consume('k:tx:1', 'msgK', b, 'tx_logged_this_month'));
      expect(await pg.sql(`SELECT settle_scope_keep('msgK', ARRAY['k:pdf:1'])`)).toBe('1');
      expect(await state('k:pdf:1')).toBe('settled'); expect(await state('k:ocr:1')).toBe('refunded'); expect(await state('k:tx:1')).toBe('refunded');
      expect(await counter(b, 'pdf_receipts_used_this_month')).toBe(1); expect(await counter(b)).toBe(0); expect(await counter(b, 'tx_logged_this_month')).toBe(0);
      expect(await pg.sql(`SELECT settle_scope_keep('msgK', ARRAY['k:pdf:1'])`)).toBe('0');          // idempotent: a second call changes nothing
    });
    it('settle_scope_keep with NULL settles everything open; with an empty list it gives everything back; settled charges are never touched', async () => {
      const b = await newBiz(); await pg.sql(consume('n1', 'sN', b)); await pg.sql(consume('n2', 'sN', b));
      expect(await pg.sql(`SELECT settle_scope_keep('sN', NULL)`)).toBe('2'); expect(await counter(b)).toBe(2);
      const b2 = await newBiz(); await pg.sql(consume('e1', 'sE', b2)); await pg.sql(consume('e2', 'sE', b2)); await pg.sql(`SELECT settle_scope('sE')`);
      await pg.sql(consume('e3', 'sE', b2));
      expect(await pg.sql(`SELECT settle_scope_keep('sE', ARRAY[]::TEXT[])`)).toBe('0');
      expect(await state('e1')).toBe('settled'); expect(await state('e3')).toBe('refunded'); expect(await counter(b2)).toBe(2);
    });
    it('THERE IS NO AUTOMATIC REFUND BY AGE: an open charge stays charged however old it is, and no function can be asked to refund by age', async () => {
      const b = await newBiz(); await pg.sql(consume('ancient', 'sA', b));
      await pg.sql(`UPDATE usage_ops SET created_at = NOW() - INTERVAL '400 days' WHERE op_key = 'ancient'`);
      expect(await pg.sql(`SELECT count(*) FROM pg_proc WHERE proname = 'refund_stale_ops'`)).toBe('0');
      expect(await state('ancient')).toBe('charged'); expect(await counter(b)).toBe(1);
    });
  });

  describe('concurrency (each call is its own database session)', () => {
    it('40 sessions charging the SAME operation: charged exactly once', async () => {
      const b = await newBiz();
      const r = await pg.parallel(Array.from({ length: 40 }, () => consume('same-op', 'sC', b)));
      expect(r.every((x) => x.ok && x.out === 't')).toBe(true);
      expect(await counter(b)).toBe(1); expect(await pg.sql(`SELECT count(*) FROM usage_ops WHERE op_key = 'same-op'`)).toBe('1');
    }, 60_000);
    it('40 sessions charging 40 DIFFERENT operations against a cap of 10: exactly 10 succeed and the counter is 10', async () => {
      const b = await newBiz();
      const r = await pg.parallel(Array.from({ length: 40 }, (_, i) => consume(`cap-${i}`, 'sCap', b, 'ocr_scans_used_this_month', 10)));
      expect(r.filter((x) => x.out === 't').length).toBe(10);
      expect(await counter(b)).toBe(10); expect(await pg.sql(`SELECT count(*) FROM usage_ops WHERE business_id = ${q(b)}`)).toBe('10');
    }, 60_000);
    it('refund and settle racing on one scope: whichever wins, the books balance and nothing is refunded twice', async () => {
      for (let round = 0; round < 3; round++) {
        const b = await newBiz();
        await pg.parallel(Array.from({ length: 5 }, (_, i) => consume(`rs${round}-${i}`, `race${round}`, b)));
        await pg.parallel([...Array.from({ length: 10 }, () => `SELECT refund_scope('race${round}')`), ...Array.from({ length: 10 }, () => `SELECT settle_scope('race${round}')`)]);
        const rec = await reconcile(b, 'ocr_scans_used_this_month');
        expect(rec.ok).toBe(true); expect(rec.counter === 0 || rec.counter === 5).toBe(true);   // all refunded or all settled, never half
        expect(await pg.sql(`SELECT count(*) FROM usage_ops WHERE business_id = ${q(b)} AND state = 'charged'`)).toBe('0');
      }
    }, 90_000);
    it('RECONCILIATION after a storm: 60 concurrent charges, retries, settles and refunds across 6 scopes', async () => {
      const b = await newBiz(); const calls: string[] = [];
      for (let s = 0; s < 6; s++) for (let i = 0; i < 6; i++) calls.push(consume(`st${s}-${i}`, `storm${s}`, b), consume(`st${s}-${i}`, `storm${s}`, b));   // every op is charged twice (a retry)
      for (let s = 0; s < 6; s++) calls.push(s % 3 === 0 ? `SELECT settle_scope('storm${s}')` : s % 3 === 1 ? `SELECT refund_scope('storm${s}')` : `SELECT settle_scope_keep('storm${s}', ARRAY['st${s}-0','st${s}-1'])`);
      await pg.parallel(calls);
      const rec = await reconcile(b, 'ocr_scans_used_this_month');
      expect(rec.ok).toBe(true);
      expect(Number(await pg.sql(`SELECT count(*) FROM usage_ops WHERE business_id = ${q(b)}`))).toBe(36);   // 36 logical operations, however many calls
    }, 120_000);
  });

  describe('privileges and migration hygiene', () => {
    it('no new function and not the table is reachable by the public API roles; the service role can call them', async () => {
      const fns = ['usage_op_begin(text,text,uuid,text,text,integer)', 'consume_quota_op(text,text,uuid,text,integer,integer)', 'consume_video_credit_op(text,text,uuid)', 'consume_flyer_op(text,text,uuid,integer,text)', 'refund_op(text,boolean)', 'refund_scope(text)', 'settle_scope(text)', 'settle_scope_keep(text,text[])'];
      for (const f of fns) {
        for (const role of ['anon', 'authenticated']) expect(await pg.sql(`SELECT has_function_privilege('${role}', '${f}', 'EXECUTE')`), `${role} ${f}`).toBe('f');
        expect(await pg.sql(`SELECT has_function_privilege('service_role', '${f}', 'EXECUTE')`)).toBe('t');
      }
      for (const role of ['anon', 'authenticated']) expect(await pg.sql(`SELECT has_table_privilege('${role}', 'usage_ops', 'SELECT')`)).toBe('f');
      expect(await pg.sql(`SELECT relrowsecurity FROM pg_class WHERE relname = 'usage_ops'`)).toBe('t');
    });
    it('both migrations can be run again without error or data loss', async () => {
      const b = await newBiz(); await pg.sql(consume('keep', 'sK', b));
      await pg.sql(migrationSql('025_usage_ledger.sql')); await pg.sql(migrationSql('026_operation_keys.sql'));
      expect(await state('keep')).toBe('charged'); expect(await counter(b)).toBe(1);
    });
    it('operation keys on video_jobs and quotes: duplicates are refused, many NULLs are fine', async () => {
      const b = await newBiz();
      await pg.sql(`INSERT INTO video_jobs (business_id, product_id, raw_image_urls, op_key) SELECT ${q(b)}, p.id, ARRAY['x'], 'vk1' FROM (SELECT id FROM products LIMIT 1) p`).catch(() => undefined);
      await pg.sql(`INSERT INTO products (business_id, name, sku_code) VALUES (${q(b)}, 'P', 'UNB-${seq}')`);
      const ins = (k: string) => `INSERT INTO video_jobs (business_id, product_id, raw_image_urls, op_key) SELECT ${q(b)}, id, ARRAY['x'], ${k} FROM products WHERE business_id = ${q(b)} LIMIT 1`;
      await pg.sql(ins(`'vk1'`)); await pg.sql(ins('NULL')); await pg.sql(ins('NULL'));
      const [dup] = await pg.parallel([ins(`'vk1'`)]); expect(dup!.ok).toBe(false); expect(dup!.out).toMatch(/duplicate key/);
      const qins = (k: string, no: number) => `INSERT INTO quotes (business_id, quote_no, lines, total_ngn, op_key) VALUES (${q(b)}, ${no}, '[]'::jsonb, 100, ${k})`;
      await pg.sql(qins(`'qk1'`, 1)); const [qd] = await pg.parallel([qins(`'qk1'`, 2)]); expect(qd!.ok).toBe(false);
      expect(await pg.sql(`SELECT count(*) FROM video_jobs WHERE business_id = ${q(b)}`)).toBe('3');
    });
    it('ROLLBACK: dropping the ledger leaves the older functions working, and the migration can be re-applied', async () => {
      const b = await newBiz();
      await pg.sql(`DROP FUNCTION settle_scope_keep(TEXT, TEXT[]), settle_scope(TEXT), refund_scope(TEXT), refund_op(TEXT, BOOLEAN), consume_flyer_op(TEXT,TEXT,UUID,INT,TEXT), consume_video_credit_op(TEXT,TEXT,UUID), consume_quota_op(TEXT,TEXT,UUID,TEXT,INT,INT), usage_op_begin(TEXT,TEXT,UUID,TEXT,TEXT,INT); DROP TABLE usage_ops`);
      expect(await pg.sql(`SELECT consume_quota(${q(b)}, 'ocr_scans_used_this_month', 10, 1)`)).toBe('t'); expect(await counter(b)).toBe(1);
      await pg.sql(migrationSql('025_usage_ledger.sql'));
      expect(await pg.sql(consume('after-rb', 'sRB', b))).toBe('t');
    });
  });

  describe('migration 026 rollback', () => {
    it('ROLLBACK of 026 (as documented): the columns and indexes go, old-style rows still work, and it can be applied again', async () => {
      await pg.sql(`DROP INDEX IF EXISTS video_jobs_op_key_uniq; DROP INDEX IF EXISTS quotes_op_key_uniq; ALTER TABLE video_jobs DROP COLUMN IF EXISTS op_key; ALTER TABLE quotes DROP COLUMN IF EXISTS op_key`);
      expect(await pg.sql(`SELECT count(*) FROM information_schema.columns WHERE column_name = 'op_key' AND table_name IN ('video_jobs', 'quotes')`)).toBe('0');
      const b = await newBiz(); await pg.sql(`INSERT INTO quotes (business_id, quote_no, lines, total_ngn) VALUES (${q(b)}, 1, '[]'::jsonb, 100)`);
      await pg.sql(migrationSql('026_operation_keys.sql'));
      expect(await pg.sql(`SELECT count(*) FROM information_schema.columns WHERE column_name = 'op_key' AND table_name IN ('video_jobs', 'quotes')`)).toBe('2');
    });
  });

  describe('MUTATION: deliberately broken ledgers must be caught by the same checks', () => {
    const restore = () => pg.sql(migrationSql('025_usage_ledger.sql'));
    it('M1 a ledger that charges again on reuse (no idempotence) fails "charged once"', async () => {
      await pg.sql(`CREATE OR REPLACE FUNCTION consume_quota_op(p_op TEXT, p_scope TEXT, p_business UUID, p_metric TEXT, p_cap INT, p_amount INT DEFAULT 1) RETURNS BOOLEAN LANGUAGE sql AS $$ SELECT consume_quota(p_business, p_metric, p_cap, p_amount) $$`);
      try { const b = await newBiz(); await pg.sql(consume('mm1', 's', b)); await pg.sql(consume('mm1', 's', b)); expect(await counter(b)).toBe(2); } finally { await restore(); }
    });
    it('M2 a refund_scope that ignores the state fails "refund exactly once" and reconciliation', async () => {
      await pg.sql(`CREATE OR REPLACE FUNCTION refund_op(p_op TEXT, p_from_settled BOOLEAN DEFAULT FALSE) RETURNS BOOLEAN LANGUAGE plpgsql AS $$ DECLARE r usage_ops%ROWTYPE; BEGIN SELECT * INTO r FROM usage_ops WHERE op_key = p_op; IF NOT FOUND THEN RETURN FALSE; END IF; PERFORM refund_quota(r.business_id, r.metric, r.amount); RETURN TRUE; END $$`);
      try { const b = await newBiz(); await pg.sql(consume('mm2', 'sM2', b)); await pg.sql(`SELECT refund_scope('sM2')`); await pg.sql(`SELECT refund_op('mm2')`); expect(await counter(b)).toBe(0);
        const b2 = await newBiz(); await pg.sql(consume('mm2b', 'sM2b', b2)); await pg.sql(`SELECT settle_scope('sM2b')`); await pg.sql(`SELECT refund_scope('sM2b')`); await pg.sql(`SELECT refund_op('mm2b')`);
        expect((await reconcile(b2, 'ocr_scans_used_this_month')).ok).toBe(false);          // a settled charge was refunded: the books no longer balance
      } finally { await restore(); }
    });
    it('M3 a consume without the row lock lets concurrent sessions double-charge one operation', async () => {
      await pg.sql(`CREATE OR REPLACE FUNCTION usage_op_begin(p_op TEXT, p_scope TEXT, p_business UUID, p_kind TEXT, p_metric TEXT, p_amount INT) RETURNS TEXT LANGUAGE plpgsql AS $$ BEGIN IF EXISTS (SELECT 1 FROM usage_ops WHERE op_key = p_op) THEN RETURN 'reuse'; END IF; PERFORM pg_sleep(0.2); INSERT INTO usage_ops (op_key, scope, business_id, kind, metric, amount, state) VALUES (p_op, p_scope, p_business, p_kind, p_metric, p_amount, 'charged') ON CONFLICT (op_key) DO NOTHING; RETURN 'new'; END $$`);
      try { const b = await newBiz(); await pg.parallel(Array.from({ length: 8 }, () => consume('mm3', 's', b))); expect(await counter(b)).toBeGreaterThan(1); } finally { await restore(); }
    }, 60_000);
    it('M4 a ledger that keeps a row after a refused charge fails the "no row left behind" check', async () => {
      await pg.sql(`CREATE OR REPLACE FUNCTION consume_quota_op(p_op TEXT, p_scope TEXT, p_business UUID, p_metric TEXT, p_cap INT, p_amount INT DEFAULT 1) RETURNS BOOLEAN LANGUAGE plpgsql AS $$ DECLARE r TEXT; BEGIN r := usage_op_begin(p_op, p_scope, p_business, 'quota', p_metric, p_amount); IF r = 'reuse' THEN RETURN TRUE; END IF; RETURN consume_quota(p_business, p_metric, p_cap, p_amount); END $$`);
      try { const b = await newBiz(); await pg.sql(consume('mm4a', 's', b, 'ocr_scans_used_this_month', 1)); await pg.sql(consume('mm4b', 's', b, 'ocr_scans_used_this_month', 1)); expect(await state('mm4b')).not.toBe('none'); expect((await reconcile(b, 'ocr_scans_used_this_month')).ok).toBe(false); } finally { await restore(); }
    });
    it('M5 a settle that does not exclude refunded rows resurrects them and breaks reconciliation', async () => {
      await pg.sql(`CREATE OR REPLACE FUNCTION settle_scope(p_scope TEXT) RETURNS INT LANGUAGE plpgsql AS $$ DECLARE n INT; BEGIN UPDATE usage_ops SET state = 'settled' WHERE scope = p_scope; GET DIAGNOSTICS n = ROW_COUNT; RETURN n; END $$`);
      try { const b = await newBiz(); await pg.sql(consume('mm5', 'sM5', b)); await pg.sql(`SELECT refund_scope('sM5')`); await pg.sql(`SELECT settle_scope('sM5')`); expect((await reconcile(b, 'ocr_scans_used_this_month')).ok).toBe(false); } finally { await restore(); }
    });
  });
});
