/** Migration 040 (MY BILLS payments) on a REAL PostgreSQL with every migration applied: a payment is an ordinary expense, counted once, and Undo works. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';

const run = pgAvailable() ? describe : describe.skip;
let pg: ScratchPg;
const A = '00000000-0000-4000-8000-0000000000a9', BILL = '00000000-0000-4000-8000-0000000000b9', OCC = '00000000-0000-4000-8000-0000000000c9';
const q = (s: string) => pg.sql(s);
let seq = 500;
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const summary = async () => JSON.parse(await q(`SELECT row_to_json(s) FROM ledger_summary('${A}', now() - interval '30 days', now() + interval '1 day') s`));
/** A pending expense (the way the bot creates it), optionally linked to the bill period, then confirmed. */
async function pay(amount: number, link: boolean): Promise<{ tx: string; batch: string }> {
  const tx = uid(++seq), batch = uid(++seq);
  await q(`INSERT INTO transactions (id, business_id, batch_id, tx_type, category, description, quantity, unit_price_ngn, total_amount_ngn, amount_paid_ngn, payment_method, status, source_channel${link ? ', recurring_occurrence_id' : ''})
    VALUES ('${tx}','${A}','${batch}','expense','Rent/Utilities','Shop rent',1,${amount},${amount},${amount},'transfer','pending_confirm','whatsapp_text'${link ? `,'${OCC}'` : ''})`);
  await q(`SELECT confirm_batch('${batch}')`);
  return { tx, batch };
}
const linkedSum = async () => Number(await q(`SELECT COALESCE(SUM(total_amount_ngn), 0) FROM transactions WHERE recurring_occurrence_id = '${OCC}' AND status = 'confirmed' AND tx_type = 'expense'`));

beforeAll(async () => {
  pg = await startScratchPg();
  await q(`INSERT INTO businesses (id, name, owner_phone) VALUES ('${A}','Bareeju Farms','2348000000021');
    INSERT INTO recurring_bills (id, business_id, name, expected_amount_ngn, frequency, next_due_date, anchor_day, category) VALUES ('${BILL}','${A}','Shop rent',600000,'yearly','2027-03-01',1,'Rent/Utilities');
    INSERT INTO recurring_occurrences (id, bill_id, business_id, due_date, expected_amount_ngn) VALUES ('${OCC}','${BILL}','${A}','2027-03-01',600000);`);
}, 120_000);
afterAll(async () => { await pg?.stop(); });

run('recurring_occurrences and the payment link (migration 040)', () => {
  it('one row per bill period', async () => { await expect(q(`INSERT INTO recurring_occurrences (bill_id, business_id, due_date, expected_amount_ngn) VALUES ('${BILL}','${A}','2027-03-01',1)`)).rejects.toThrow(/duplicate key|unique/i); });
  it('refuses a zero amount and an unknown status', async () => {
    await expect(q(`INSERT INTO recurring_occurrences (bill_id, business_id, due_date, expected_amount_ngn) VALUES ('${BILL}','${A}','2028-03-01',0)`)).rejects.toThrow(/check/i);
    await expect(q(`INSERT INTO recurring_occurrences (bill_id, business_id, due_date, expected_amount_ngn, status) VALUES ('${BILL}','${A}','2028-03-01',5,'paid')`)).rejects.toThrow(/check/i);
  });
  it('every ordinary expense and sale keeps a NULL link; only a bill payment carries one', async () => {
    const plain = await pay(1000, false);
    expect((await q(`SELECT recurring_occurrence_id IS NULL FROM transactions WHERE id = '${plain.tx}'`)).trim()).toBe('t');
  });
  it('a payment is counted ONCE: a linked expense moves the ledger by exactly its amount, the same as an unlinked one', async () => {
    const before = await summary();
    await pay(250000, true);
    const linked = await summary();
    expect(Number(linked.expenses_ngn) - Number(before.expenses_ngn)).toBe(250000);
    const mid = await summary(); await pay(250000, false);
    expect(Number(await summary().then((s) => s.expenses_ngn)) - Number(mid.expenses_ngn)).toBe(250000);          // identical effect with or without the link
    expect(await linkedSum()).toBe(250000);
  });
  it('the balance is what is left after the CONFIRMED linked payments (part paid, then paid in full)', async () => {
    expect(600000 - (await linkedSum())).toBe(350000);
    await pay(350000, true);
    expect(600000 - (await linkedSum())).toBe(0);
  });
  it('Undo of a payment takes it out of the ledger AND out of what the bill counts as paid', async () => {
    const p = await pay(100000, true);
    const before = await summary(); const paid = await linkedSum();
    await q(`SELECT undo_batch('${p.batch}')`);
    const after = await summary();
    expect(Number(before.expenses_ngn) - Number(after.expenses_ngn)).toBe(100000);
    expect(paid - (await linkedSum())).toBe(100000);
  });
  it('a bill and its periods change no report number (profit is exactly what was recorded)', async () => {
    const s1 = JSON.stringify(await summary());
    await q(`UPDATE recurring_bills SET expected_amount_ngn = 9999999 WHERE id = '${BILL}'; UPDATE recurring_occurrences SET closed = true, status = 'skipped' WHERE id = '${OCC}'`);
    expect(JSON.stringify(await summary())).toBe(s1);
    await q(`UPDATE recurring_bills SET expected_amount_ngn = 600000 WHERE id = '${BILL}'; UPDATE recurring_occurrences SET closed = false, status = 'open' WHERE id = '${OCC}'`);
  });
  it('removing a period never removes the expense: the link just becomes empty', async () => {
    const before = await summary();
    await q(`DELETE FROM recurring_occurrences WHERE id = '${OCC}'`);
    expect(JSON.stringify(await summary())).toBe(JSON.stringify(before));
    expect(await q(`SELECT count(*) FROM transactions WHERE recurring_occurrence_id IS NOT NULL`)).toMatch(/^\s*0/);
    await q(`INSERT INTO recurring_occurrences (id, bill_id, business_id, due_date, expected_amount_ngn) VALUES ('${OCC}','${BILL}','${A}','2027-03-01',600000)`);
  });
  it('tracking_from defaults to today, and row security is on', async () => {
    expect((await q(`SELECT tracking_from = CURRENT_DATE FROM recurring_bills WHERE id = '${BILL}'`)).trim()).toBe('t');
    expect(await q(`SELECT relrowsecurity FROM pg_class WHERE relname = 'recurring_occurrences'`)).toMatch(/t/);
  });
  it('can be run twice', async () => { await q(fs.readFileSync(new URL('../../supabase/migrations/040_my_bills_payments.sql', import.meta.url), 'utf8')); });
});
