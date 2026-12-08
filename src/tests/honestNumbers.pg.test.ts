/**
 * Phase 1: honest numbers. On a REAL PostgreSQL with every migration applied:
 *  - a credit sale, two part-payments and an UNDO keep the customer's balance right (existing behaviour must not change);
 *  - "debt payments recorded" (ledger_summary.debt_collected_ngn) counts only confirmed repayments;
 *  - it never moves when the price-update ESTIMATE (businesses.total_value_recovered_ngn) changes, and vice versa.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});
import { pgAvailable, startScratchPg, type ScratchPg } from './helpers/pgScratch.js';
import { moneyBackLine } from '../flows/moneyBack.js';

const run = pgAvailable() ? describe : describe.skip;
let pg: ScratchPg;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const B = id(1), CUST = id(100);
const q = (s: string) => pg.sql(s);
let seq = 2000;

async function record(type: 'sale' | 'debt_repayment', total: number, paid: number): Promise<{ tx: string; batch: string }> {
  const tx = id(++seq), batch = id(++seq);
  await q(`INSERT INTO transactions (id, business_id, batch_id, customer_id, tx_type, category, description, quantity, unit_price_ngn, total_amount_ngn, amount_paid_ngn, payment_method, status, source_channel, transaction_date)
    VALUES ('${tx}','${B}','${batch}','${CUST}','${type}','${type === 'sale' ? 'Sales' : 'Debt Repayment'}','${type === 'sale' ? '1 × Land' : 'Debt repayment'}',1,${total},${total},${paid},'transfer','pending_confirm','whatsapp_text', now())`);
  await q(`SELECT confirm_batch('${batch}')`);
  return { tx, batch };
}
const owed = async () => Number(JSON.parse(await q(`SELECT row_to_json(c) FROM (SELECT outstanding_debt_ngn::float AS d FROM customers WHERE id = '${CUST}') c`)).d);
const summary = async () => JSON.parse(await q(`SELECT row_to_json(s) FROM (SELECT revenue_ngn::float, cash_in_ngn::float, debt_collected_ngn::float FROM ledger_summary('${B}', now() - interval '1 day', now() + interval '1 day')) s`));

beforeAll(async () => {
  pg = await startScratchPg();
  await q(`INSERT INTO businesses (id, name, owner_phone) VALUES ('${B}','Bareeju Farms','2348000000002'); INSERT INTO customers (id, business_id, name) VALUES ('${CUST}','${B}','Ada');`);
}, 120_000);
afterAll(async () => { await pg?.stop(); });

run('recorded debt payments, partial repayments and undo (real PostgreSQL)', () => {
  it('a ₦6,000,000 sale with ₦500,000 paid leaves ₦5,500,000 owed and counts ₦500,000 received, no repayment yet', async () => {
    await record('sale', 6_000_000, 500_000);
    expect(await owed()).toBe(5_500_000);
    expect(await summary()).toMatchObject({ revenue_ngn: 6_000_000, cash_in_ngn: 500_000, debt_collected_ngn: 0 });
  });
  it('two part-payments are each counted once and lower the balance step by step', async () => {
    await record('debt_repayment', 1_000_000, 1_000_000);
    expect(await owed()).toBe(4_500_000);
    const second = await record('debt_repayment', 500_000, 500_000);
    expect(await owed()).toBe(4_000_000);
    expect(await summary()).toMatchObject({ debt_collected_ngn: 1_500_000, cash_in_ngn: 2_000_000 });
    // UNDO of the second one (within 5 minutes): the balance comes back and it stops counting
    expect(await q(`SELECT undo_batch('${second.batch}')`)).toMatch(/t|true/);
    expect(await owed()).toBe(4_500_000);
    expect(await summary()).toMatchObject({ debt_collected_ngn: 1_000_000 });
  });
  it('the price-update ESTIMATE lives in its own column: repayments never touch it, and it never touches debt payments', async () => {
    await q(`UPDATE businesses SET total_value_recovered_ngn = 16000 WHERE id = '${B}'`);
    const row = JSON.parse(await q(`SELECT row_to_json(b) FROM (SELECT total_value_recovered_ngn::float AS m FROM businesses WHERE id = '${B}') b`));
    expect(row.m).toBe(16_000);
    expect((await summary()).debt_collected_ngn).toBe(1_000_000);          // unchanged by the estimate
    const line = moneyBackLine({ debtCollected: (await summary()).debt_collected_ngn, protectedMargin: row.m })!;
    expect(line).toContain('Debt payments recorded: ₦1,000,000');
    expect(line).toContain('Estimated margin protected by your price updates: ₦16,000');
    expect(line).not.toContain('₦1,016,000');
    await record('debt_repayment', 100_000, 100_000);
    const after = JSON.parse(await q(`SELECT row_to_json(b) FROM (SELECT total_value_recovered_ngn::float AS m FROM businesses WHERE id = '${B}') b`));
    expect(after.m).toBe(16_000);                                            // a repayment did not change the estimate
  });
});
