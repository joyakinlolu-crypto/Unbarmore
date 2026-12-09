/**
 * WEEKLY report against a REAL PostgreSQL (all migrations applied) with hand-built fixtures. Every expected number below was counted by hand from the
 * fixture list in the comments, not copied from the program's output. The report code is the production code (fetchData + buildReport + formatReport);
 * only the reader is swapped: production reads through Supabase, the test reads through psql with the same column lists and filters.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});

import { pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';
import { fetchData, formatReport, type Query, type Reader } from '../flows/weekly.js';
import { buildReport } from '../lib/weekly.js';

const NOW = Date.parse('2026-12-09T11:00:00Z');   // Wednesday, 12:00 Nigerian time. Weeks (Monday starts): 23 Nov, 30 Nov, 7 Dec.
const ADMIN = '2348099999999';
const q = (v: string) => `'${v.replace(/'/g, "''")}'`;

describe.skipIf(!pgAvailable())('WEEKLY report on real PostgreSQL', () => {
  let pg: ScratchPg;
  const ids: Record<string, string> = {};
  const writes: string[] = [];

  /** Same contract as the production reader, but straight to PostgreSQL. SELECT only: anything else fails the test. */
  const reader: Reader = async (qr: Query) => {
    const where: string[] = [];
    if (qr.ids) where.push(`${qr.ids.col} IN (${qr.ids.values.map(q).join(',') || 'NULL'})`);
    if (qr.since) where.push(`${qr.since.col} >= ${q(qr.since.iso)}`);
    if (qr.eq) where.push(`${qr.eq[0]} = ${q(qr.eq[1])}`);
    const sql = `SELECT COALESCE(json_agg(t), '[]'::json) FROM (SELECT ${qr.cols} FROM ${qr.table}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}) t`;
    writes.push(sql);
    return JSON.parse(await pg.sql(sql));
  };

  async function biz(key: string, o: { phone: string; created: string; name?: string; tier?: string; expires?: string; source?: string; referredBy?: string; about?: string; heard?: string; kind?: string }) {
    const created = new Date(o.created);
    const id = await pg.sql(`INSERT INTO businesses (name, owner_phone, subscription_tier, created_at, trial_ends_at, subscription_expires_at, signup_source, referred_by_business_id, about_business, heard_from, business_kind)
      VALUES (${q(o.name ?? 'Shop ' + key)}, ${q(o.phone)}, ${q(o.tier ?? 'trial')}, ${q(created.toISOString())}, ${q(new Date(created.getTime() + 14 * 86_400_000).toISOString())},
              ${q(o.expires ?? new Date(created.getTime() + 14 * 86_400_000).toISOString())}, ${o.source ? q(o.source) : 'NULL'}, ${o.referredBy ? q(ids[o.referredBy]!) : 'NULL'},
              ${o.about ? q(o.about) : 'NULL'}, ${o.heard ? q(o.heard) : 'NULL'}, ${o.kind ? q(o.kind) : 'NULL'}) RETURNING id`).then((s) => s.split('\n')[0]!);
    ids[key] = id;
  }
  const tx = (key: string, type: string, status: string, at: string) => pg.sql(
    `INSERT INTO transactions (business_id, tx_type, description, total_amount_ngn, amount_paid_ngn, status, created_at, confirmed_at)
     VALUES (${q(ids[key]!)}, ${q(type)}, 'x', 1000, 1000, ${q(status)}, ${q(at)}, ${status === 'confirmed' ? q(at) : 'NULL'})`);
  const pay = (key: string, type: string, ref: string, amount: number, at: string, status: string, processed: boolean) => pg.sql(
    `INSERT INTO billing_events (paystack_reference, business_id, event_type, amount_ngn, status, raw_payload, processed_at, created_at)
     VALUES (${q(ref)}, ${q(ids[key]!)}, ${q(type)}, ${amount}, ${q(status)}, '{}', ${processed ? q(at) : 'NULL'}, ${q(at)})`);

  beforeAll(async () => {
    pg = await startScratchPg();
    // ── Week of 23 Nov ─────────────────────────────────────────────────────────────
    await biz('B1', { phone: '2348011110001', created: '2026-11-24T09:00:00Z', source: 'fb-flyer', about: 'lace', tier: 'starter_5k', expires: '2027-01-01T00:00:00Z' });
    await biz('B2', { phone: '2348011110002', created: '2026-11-25T09:00:00Z', source: 'fb-flyer' });
    await biz('B3', { phone: '2348011110003', created: '2026-11-26T10:00:00Z', source: 'lcci', name: 'My Business' });
    await biz('B4', { phone: '2348011110004', created: '2026-11-29T22:59:00Z', heard: 'a friend', tier: 'growth_15k', expires: '2026-12-05T00:00:00Z' });   // Sunday 23:59 Nigerian time
    await biz('B13', { phone: '2348011110013', created: '2026-11-27T10:00:00Z', source: 'wa', tier: 'free_limited' });
    // ── Week of 30 Nov ────────────────────────────────────────────────────────────
    await biz('B5', { phone: '2348011110005', created: '2026-12-01T10:00:00Z', referredBy: 'B1' });
    await biz('B6', { phone: '2348011110006', created: '2026-12-02T10:00:00Z', source: 'fb-debt' });
    await biz('B7', { phone: '2348011110007', created: '2026-12-03T10:00:00Z', source: 'status', kind: 'products' });
    await biz('B8', { phone: '2348011110008', created: '2026-12-04T10:00:00Z', source: 'status' });
    await biz('B14', { phone: '2348011110014', created: '2026-12-03T10:00:00Z', source: 'friend', tier: 'growth_15k', expires: '2027-01-01T00:00:00Z' });   // granted, never paid
    // ── Week of 7 Dec ─────────────────────────────────────────────────────────────
    await biz('B10', { phone: '2348011110010', created: '2026-12-06T23:30:00Z', source: 'radio' });   // Sunday in UTC, Monday 00:30 in Nigeria
    // ── Never counted ─────────────────────────────────────────────────────────────
    await biz('B9', { phone: '2348011110009', created: '2026-10-01T10:00:00Z', source: 'fb-flyer', tier: 'starter_5k', expires: '2027-01-01T00:00:00Z' });   // before the window; only its payment counts
    await biz('B11', { phone: '2349000000123', created: '2026-12-08T10:00:00Z', source: 'lcci' });      // fake test range
    await biz('B12', { phone: ADMIN, created: '2026-12-08T11:00:00Z', source: 'lcci' });                // the admin's own number

    // Entries
    for (const t of ['sale', 'sale', 'expense']) await tx('B1', t, 'confirmed', '2026-11-24T12:00:00Z');          // 3 within 7 days  → activated (2+ entries)
    await tx('B2', 'expense', 'confirmed', '2026-11-25T12:00:00Z');                                              // 1 within 7 days
    await tx('B2', 'sale', 'confirmed', '2026-12-04T12:00:00Z');                                                 // day 9: outside the 7 days
    await tx('B5', 'sale', 'pending_confirm', '2026-12-01T12:00:00Z'); await tx('B5', 'sale', 'pending_confirm', '2026-12-01T12:01:00Z');   // told us, never confirmed
    await tx('B8', 'sale', 'undone', '2026-12-04T12:00:00Z');                                                    // only undone
    await tx('B10', 'sale', 'confirmed', '2026-12-07T08:00:00Z'); await tx('B10', 'expense', 'confirmed', '2026-12-07T08:05:00Z');            // 2 entries on day 1
    await tx('B11', 'sale', 'confirmed', '2026-12-08T12:00:00Z'); await tx('B11', 'sale', 'confirmed', '2026-12-08T12:01:00Z');               // test number: must not show anywhere
    // Videos, flyers, debts
    await pg.sql(`INSERT INTO video_jobs (business_id, status, raw_image_urls, created_at) VALUES (${q(ids.B4!)}, 'completed', ARRAY['a'], '2026-12-01T10:00:00Z'), (${q(ids.B7!)}, 'failed', ARRAY['a'], '2026-12-04T10:00:00Z')`);
    await pg.sql(`INSERT INTO ai_usage (business_id, day, kind, calls) VALUES (${q(ids.B7!)}, '2026-12-04', 'ai_poster', 1), (${q(ids.B8!)}, '2026-12-04', 'photo_cleanup', 1)`);
    await pg.sql(`INSERT INTO customers (business_id, name, debt_since, outstanding_debt_ngn, created_at) VALUES (${q(ids.B6!)}, 'Femi', '2026-12-02T10:00:00Z', 14000, '2026-12-02T11:00:00Z'), (${q(ids.B1!)}, 'Walk-in', NULL, 0, '2026-11-24T10:00:00Z')`);
    // Payments (charge.success + processed = a subscription; charge.success unprocessed = boost / videos; other events and failed charges are ignored)
    await pay('B1', 'charge.success', 'r1', 10000, '2026-11-30T12:00:00Z', 'success', true);
    await pay('B4', 'charge.success', 'r2', 25000, '2026-12-01T12:00:00Z', 'success', true);
    await pay('B9', 'charge.success', 'r3', 10000, '2026-12-02T12:00:00Z', 'success', true);
    await pay('B13', 'charge.success', 'r4', 10000, '2026-11-29T10:00:00Z', 'success', true);
    await pay('B11', 'charge.success', 'r5', 5000, '2026-12-03T12:00:00Z', 'success', true);       // fake number: excluded
    await pay('B7', 'charge.success', 'r6', 1000, '2026-12-05T12:00:00Z', 'success', false);       // boost: "other"
    await pay('B2', 'charge.failed', 'r7', 10000, '2026-12-05T12:00:00Z', 'failed', false);        // not a charge.success: ignored
    await pay('B1', 'subscription.create', 'r8', 0, '2026-11-30T12:00:01Z', 'active', false);      // ignored
  }, 180_000);
  afterAll(async () => { await pg?.stop(); });

  const run = async (weeks = 3) => { const { data } = await fetchData(reader, NOW, weeks); return buildReport(data, NOW, { weeks, adminPhone: ADMIN }); };

  it('reads only: every query sent to the database is a SELECT', async () => {
    await run();
    expect(writes.length).toBeGreaterThan(5);
    for (const s of writes) expect(s).toMatch(/^SELECT /);
  });

  it('signups by week and source (hand count)', async () => {
    const r = await run();
    expect(r.weeks).toEqual(['2026-11-23', '2026-11-30', '2026-12-07']);
    expect(r.total.signups).toBe(11);                    // B1-B8, B10, B13, B14. B9 is before the window, B11 fake, B12 admin
    expect(r.excluded).toBe(2);                          // B11, B12
    expect(r.byWeek['2026-11-23']!.signups).toBe(5);     // B1 B2 B3 B4 B13 (B4 was 23:59 Sunday in Nigeria)
    expect(r.byWeek['2026-11-30']!.signups).toBe(5);     // B5 B6 B7 B8 B14
    expect(r.byWeek['2026-12-07']!.signups).toBe(1);     // B10: Sunday in UTC but Monday in Nigeria
    expect(r.matrix['fb-flyer']).toEqual({ '2026-11-23': 2, '2026-11-30': 0, '2026-12-07': 0 });
    expect(r.matrix['status']).toEqual({ '2026-11-23': 0, '2026-11-30': 2, '2026-12-07': 0 });
    expect(r.matrix['referral']!['2026-11-30']).toBe(1); // B5: no tag, referred
    expect(r.matrix['direct']!['2026-11-23']).toBe(1);   // B4: no tag, no referrer
    expect(r.matrix['radio']!['2026-12-07']).toBe(1);
    expect(r.sources.sort()).toEqual(['direct', 'fb-debt', 'fb-flyer', 'friend', 'lcci', 'radio', 'referral', 'status', 'wa'].sort());
    expect(r.sources).not.toContain('lcci-fake');
    expect(r.bySource['lcci']!.signups).toBe(1);          // B3 only: the fake and admin lcci shops are gone
  });

  it('registration completion is a proxy, shown separately', async () => {
    const r = await run();
    expect(r.total.named).toBe(10);                      // everyone except B3 ("My Business")
    expect(r.total.answered).toBe(2);                    // B1 (about) and B7 (kind). B4 only has "heard from": a campaign tag fills that in on arrival, so it is not an answer
    expect(r.total.registered).toBe(10);                 // named, or said what they sell: B3 has neither
  });

  it('activation (2+ confirmed entries within 7 days, or a finished video, or an AI flyer) and each component', async () => {
    const r = await run(); const t = r.total;
    expect(t.activated).toBe(4);                         // B1 entries, B4 video, B7 flyer, B10 entries
    expect(t.entry2).toBe(2);                            // B1 (3), B10 (2). B2 has 1 inside the 7 days, its 2nd is on day 9
    expect(t.anyEntry).toBe(3);                          // B1, B2, B10
    expect(t.sale).toBe(2); expect(t.expense).toBe(3);   // sale: B1, B10 · expense: B1, B2, B10
    expect(t.debt).toBe(1);                              // B6 (B1's walk-in has no debt)
    expect(t.videoDone).toBe(1);                         // B4. B7's video failed
    expect(t.poster).toBe(1);                            // B7. B8's photo_cleanup is not a flyer
    expect(r.byWeek['2026-11-23']!.activated).toBe(2);   // B1, B4
    expect(r.byWeek['2026-11-30']!.activated).toBe(1);   // B7
    expect(r.byWeek['2026-12-07']!.activated).toBe(1);   // B10
    expect(t.open).toBe(4);                              // still inside their 7 days: B7, B8, B14 (3 Dec/4 Dec) and B10
  });

  it('attempted but never confirmed', async () => {
    const t = (await run()).total;
    expect(t.waiting).toBe(1);                           // B5: two entries still waiting for Confirm
    expect(t.undoneOnly).toBe(1);                        // B8
    expect(t.videoTriedNotDone).toBe(1);                 // B7
  });

  it('trial, paying, plan split, lapsed, conversion, revenue', async () => {
    const r = await run(); const t = r.total;
    expect(t.trialStarts).toBe(11);
    expect(t.trialEnded).toBe(2);                        // B1 (ended 8 Dec 09:00) and B2 (ended 9 Dec 09:00); everyone else is still inside 14 days
    expect(t.paidEver).toBe(3);                          // B1, B4, B13 (B9 is not in the window)
    expect(formatReport(r).join('\n')).toMatch(/Trial conversion: 1 of 2 whose trial has ended \(50%\)/);
    expect(t.convertedOfEnded).toBe(1);                  // B1 only: trial ended and paid
    expect(t.payingNow).toBe(2);                         // B1 (Starter), B4 (Growth)
    expect(t.starter).toBe(1); expect(t.growth).toBe(1);
    expect(t.inGrace).toBe(1);                           // B4: paid tier, expiry 5 Dec has passed
    expect(t.lapsed).toBe(1);                            // B13: paid, now free
    expect(t.granted).toBe(1);                           // B14: Growth with no payment is NOT a paying business
    expect(t.revenue).toBe(45000);                       // B1 10,000 + B4 25,000 + B13 10,000
    expect(r.collected['2026-11-23']).toEqual({ subscription: 10000, payments: 1, other: 0 });   // B13 on Sunday 29 Nov
    expect(r.collected['2026-11-30']).toEqual({ subscription: 45000, payments: 3, other: 1000 }); // B1 + B4 + B9 (older shop) ; boost 1,000 from B7
    expect(r.collected['2026-12-07']).toEqual({ subscription: 0, payments: 0, other: 0 });
    expect(r.collectedTotal).toBe(55000);                // the fake-number 5,000, the failed charge and subscription.create are all left out
    expect(r.otherTotal).toBe(1000);
  });

  it('the narrower window drops older weeks', async () => {
    const r = await run(1);
    expect(r.weeks).toEqual(['2026-12-07']); expect(r.total.signups).toBe(1);
  });

  it('a long window still fits one WhatsApp text, newest weeks first', async () => {
    const r = await run(26); const text = formatReport(r).join('\n');
    expect(text.length).toBeLessThanOrEqual(4096);
    expect(text).toMatch(/older weeks? left out/);
    expect(text.indexOf('Week of 7 Dec')).toBeGreaterThan(-1);
  });

  it('prints the report (sample output)', async () => {
    const text = formatReport(await run()).join('\n');
    expect(text).toMatch(/PROXY|proxy/); expect(text).toMatch(/Cannot be measured reliably/); expect(text.length).toBeLessThan(4000);
    (globalThis as { __SAMPLE?: string }).__SAMPLE = text;
    await import('node:fs').then((fs) => fs.writeFileSync('/tmp/weekly-sample.txt', text));
  });
});
