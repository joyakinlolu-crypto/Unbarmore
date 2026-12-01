/** The 48-hour monitoring snapshot (80_monitoring_readonly.sql): read-only, counts only, and it reports what it should on seeded data and on a database without 024-027. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { migrationSql, pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const rd = (p: string) => readFileSync(path.resolve(p), 'utf8');
const mon = rd('supabase/staging/80_monitoring_readonly.sql');
const parts = [1, 2, 3, 4].map((n) => rd(`supabase/staging/10_bootstrap_${n}_of_4.sql`));
const dbs: ScratchPg[] = [];
afterAll(async () => { for (const d of dbs) await d.stop(); });
const run = async (pg: ScratchPg): Promise<any> => JSON.parse(await pg.sql(`BEGIN READ ONLY; ${mon} COMMIT;`));
const B = '00000000-0000-4000-8000-0000000000d1';

describe.skipIf(!pgAvailable())('48-hour monitoring snapshot', () => {
  it('is one read-only statement with no change verbs anywhere (comments included)', () => {
    expect(mon).not.toMatch(/\b(insert|update|delete|create|alter|drop|truncate|grant|revoke)\b/i);
    const code = mon.split('\n').filter((l) => !l.startsWith('--')).join('\n').replace(/'(?:[^']|'')*'/g, "''");
    expect((code.match(/;/g) ?? []).length).toBe(1);
  });
  it('works on a database WITHOUT 024-026 (missing parts are null, not an error)', async () => {
    const pg = await startScratchPg({ migrations: [] }); dbs.push(pg);
    for (const p of parts) await pg.sql(p);
    await pg.sql(`DROP TABLE web_sessions CASCADE`);                     // like a database where 027 is not applied
    const r = await run(pg);
    expect(r['LEDGER (charges for videos, flyers and quota)'].unresolved_charges_older_than_6_h__must_be_0).toBeNull();
    expect(r['WEBSITE LOGINS'].active_device_sessions).toBeNull();
    expect(r.VIDEOS.last_24h_by_status).toEqual({});
  });
  it('reports seeded problems: stuck charges, stuck videos, near-duplicate records, and only counts (no names or numbers)', async () => {
    const pg = await startScratchPg({ migrations: [] }); dbs.push(pg);
    for (const p of parts) await pg.sql(p);
    for (const f of ['024_processed_messages_claimed_by.sql', '025_usage_ledger.sql', '026_operation_keys.sql']) await pg.sql(migrationSql(f));
    await pg.sql(`INSERT INTO businesses (id, name, owner_phone) VALUES ('${B}', 'Private Shop Name', '2348077770000');
      INSERT INTO usage_ops (op_key, scope, business_id, kind, state, created_at) VALUES ('o1','s1','${B}','quota','charged', now() - interval '40 minutes'), ('o2','s2','${B}','quota','charged', now() - interval '7 hours'), ('o3','s3','${B}','quota','settled', now());
      UPDATE usage_ops SET review_at = now() WHERE op_key = 'o2';
      INSERT INTO processed_messages (wa_message_id, claimed_by) VALUES ('m1','tok'), ('m2', NULL);
      INSERT INTO video_jobs (business_id, status, raw_image_urls, created_at) VALUES ('${B}', 'queued', ARRAY['x'], now() - interval '45 minutes'), ('${B}', 'completed', ARRAY['x'], now());
      INSERT INTO transactions (business_id, batch_id, tx_type, description, total_amount_ngn, amount_paid_ngn, status) VALUES
        ('${B}', gen_random_uuid(), 'sale', 'lace 2 yards', 5000, 5000, 'confirmed'), ('${B}', gen_random_uuid(), 'sale', 'lace 2 yards', 5000, 5000, 'confirmed'),
        ('${B}', gen_random_uuid(), 'sale', 'different thing', 7000, 7000, 'confirmed');`);
    const text = await pg.sql(`BEGIN READ ONLY; ${mon} COMMIT;`); const r = JSON.parse(text);
    const L = r['LEDGER (charges for videos, flyers and quota)'];
    expect(L).toMatchObject({ unresolved_charges_older_than_30_min__should_be_0_or_flagged: 2, unresolved_charges_older_than_6_h__must_be_0: 1, waiting_for_a_person_to_reconcile: 1 });
    expect(L.last_24h_by_state).toEqual({ charged: 2, settled: 1 });
    expect(r['INBOUND MESSAGES']).toMatchObject({ messages_seen_last_24h: 2, handled_by_the_new_bot_last_24h: 1 });
    expect(r.VIDEOS.stuck_queued_or_processing_older_than_30_min__should_be_0).toBe(1);
    const D = r['DUPLICATE RECORDS (a heuristic: same shop, type, amount and description within 2 minutes, from different messages)'];
    expect(D.suspected_duplicate_records_last_48h).toBe(2);              // the two identical "lace" sales, each counted once; the different one is not
    expect(text).not.toMatch(/Private Shop Name|2348077770000|lace/);
  });
});
