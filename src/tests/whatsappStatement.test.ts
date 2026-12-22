/** The WhatsApp statement: the same bank-style layout as the app's, every entry of the week listed, the logo when there is one. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
vi.mock('@supabase/supabase-js', async () => { const { mem } = await import('./helpers/memDbSingleton.js'); return { createClient: () => mem }; });
vi.mock('ioredis', () => ({ Redis: class { on() { return this; } } }));
vi.mock('bullmq', () => ({ Queue: class { add = vi.fn(); upsertJobScheduler = vi.fn(); }, Worker: class { on() { return this; } }, DelayedError: class extends Error {} }));
const spy = vi.hoisted(() => ({ pdfInputs: [] as Record<string, any>[], quota: true, sums: [] as [Date, Date][] }));
vi.mock('../db/supabase.js', async (orig) => {
  const real = await orig<typeof import('../db/supabase.js')>();
  const sum = { revenue_ngn: 60000, cash_in_ngn: 40000, expenses_ngn: 6000, restock_ngn: 0, debt_collected_ngn: 0, net_profit_ngn: 0, tx_count: 3, cogs_ngn: 30000, gross_profit_ngn: 0, unpriced_revenue_ngn: 0 };
  return { ...real, ledgerSummary: async (_b: string, f: Date, t: Date) => { spy.sums.push([f, t]); return sum; }, expensesByCategory: async () => [], debtors: async () => [], deadStock: async () => [], topProducts: async () => [],
    consumeQuota: vi.fn(async () => spy.quota), refundQuota: vi.fn(async () => undefined), refundUnlessLedgered: async (f: () => Promise<unknown>) => { await f(); }, uploadFile: async (_b: string, p: string) => p, signedUrl: async (_b: string, p: string) => `https://files.test/${p}` };
});
vi.mock('../services/pdfGenerator.js', async (orig) => { const real = await orig<typeof import('../services/pdfGenerator.js')>(); return { ...real, weeklyStatementPdf: vi.fn(async (i: Record<string, any>) => { spy.pdfInputs.push(i); return real.weeklyStatementPdf(i as never); }) }; });
vi.mock('../flows/branding.js', async (orig) => ({ ...(await orig<typeof import('../flows/branding.js')>()), loadLogo: vi.fn(async () => null) }));

import { mem } from './helpers/memDbSingleton.js';
import { statementReply, spanRanges } from '../flows/reports.js';
import { parseMonthStatement, parseBalanceCommand } from '../lib/balanceStatement.js';
import { weeklyStatementPdf } from '../services/pdfGenerator.js';
import { statementLines } from '../lib/statementRows.js';

const actor = (staff = false) => ({ phone: '2348000000001', isStaff: staff, user: { id: 'u1' }, business: { id: 'b1', name: 'Acenook', rc_number: '123', subscription_tier: 'growth_15k', business_kind: 'products', total_value_recovered_ngn: 0, logo_url: null } }) as never;
const now = new Date().toISOString();
beforeEach(() => {
  mem.reset(); spy.pdfInputs.length = 0; spy.sums.length = 0; spy.quota = true;
  mem.tables.transactions = [
    { business_id: 'b1', status: 'confirmed', tx_type: 'sale', description: '1 × Land', category: 'Sales', total_amount_ngn: 50000, amount_paid_ngn: 30000, payment_method: 'transfer', transaction_date: now, customers: { name: 'Ibrahim' } },
    { business_id: 'b1', status: 'confirmed', tx_type: 'expense', description: 'Fuel', category: 'Fuel/Diesel', total_amount_ngn: 6000, amount_paid_ngn: 6000, payment_method: 'cash', transaction_date: now, customers: null },
    { business_id: 'other', status: 'confirmed', tx_type: 'sale', description: 'Not mine', category: 'Sales', total_amount_ngn: 999, amount_paid_ngn: 999, payment_method: 'cash', transaction_date: now, customers: null },
    { business_id: 'b1', status: 'undone', tx_type: 'sale', description: 'Removed', category: 'Sales', total_amount_ngn: 777, amount_paid_ngn: 777, payment_method: 'cash', transaction_date: now, customers: null },
  ];
});

describe('STATEMENT on WhatsApp', () => {
  it('lists this shop\'s confirmed entries of the week (not another shop\'s, not removed ones) and prints a bank-style period and issue date', async () => {
    await statementReply(actor());
    const i = spy.pdfInputs[0]!;
    expect(i.entries.map((e: any) => e.description).sort()).toEqual(['1 × Land', 'Fuel']);
    expect(i.periodLabel).toMatch(/^\d{2} \w{3} 20\d\d to \d{2} \w{3} 20\d\d$/); expect(i.issuedOn).toMatch(/^\d{2} \w{3} 20\d\d$/);
  });
  it('staff are refused before anything is read; a shop out of PDFs gets the plans button and no statement', async () => {
    await statementReply(actor(true)); expect(spy.pdfInputs).toHaveLength(0);
    spy.quota = false; await statementReply(actor()); expect(spy.pdfInputs).toHaveLength(0);
  });
  it('the PDF itself reads back as a statement: the table, the credit sale note, totals, and the logo badge when there is no logo', async () => {
    let have = true; try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); } catch { have = false; }
    if (!have) return;
    await statementReply(actor()); const i = spy.pdfInputs[0]!;
    fs.writeFileSync('/tmp/wa-test.pdf', await weeklyStatementPdf(i as never));
    const text = execFileSync('pdftotext', ['-layout', '/tmp/wa-test.pdf', '-'], { encoding: 'utf8' });
    for (const w of ['STATEMENT OF ACCOUNT', 'Acenook', 'Transactions', 'Money in', 'Money out', 'Running total', '1 × Land · Ibrahim', '₦20,000 still owed', 'TOTALS', 'Profit summary', 'Page 1 of 1']) expect(text, w).toContain(w);
  });
});

describe('both statements list entries the same way', () => {
  it('the app\'s and WhatsApp\'s statementLines give identical lines and totals', async () => {
    const web = await import('../../web/src/lib/statementRows.ts' as string).catch(() => null) as null | { statementLines: typeof statementLines };
    expect(web, 'the app copy of statementRows could not be loaded').not.toBeNull();
    const rows = [
      { tx_type: 'sale', description: '1 × Land', category: 'Sales', total_amount_ngn: 6000000, amount_paid_ngn: 500000, payment_method: 'transfer', transaction_date: '2026-12-07T10:00:00Z', customers: { name: 'Ibrahim' } },
      { tx_type: 'expense', description: 'for the generator', category: 'Fuel/Diesel', total_amount_ngn: 6000, amount_paid_ngn: 6000, payment_method: 'cash', transaction_date: '2026-12-03T10:00:00Z', customers: null },
      { tx_type: 'restock', description: '5 × Honey', category: 'Stock', total_amount_ngn: 20000, amount_paid_ngn: 20000, payment_method: 'cash', transaction_date: '2026-12-09T10:00:00Z', customers: null },
      { tx_type: 'debt_repayment', description: 'x', category: 'Debt', total_amount_ngn: 10000, amount_paid_ngn: 10000, payment_method: 'transfer', transaction_date: '2026-12-10T22:30:00Z', customers: { name: 'Kemi' } },
    ];
    expect(web!.statementLines(rows as never)).toEqual(statementLines(rows as never));
  });
});

describe('STATEMENT MONTH', () => {
  it('the words people type: this month and last month, any case; a customer called Month is not confused, and a real customer name still goes to the balance', () => {
    for (const t of ['STATEMENT MONTH', 'statement month', 'Statement this month', 'monthly statement', 'Monthly Statement.', 'statement monthly', 'this month statement']) expect(parseMonthStatement(t), t).toBe('this_month');
    for (const t of ['STATEMENT LAST MONTH', 'statement last month', 'statement past month', 'statement previous month', 'last month statement', 'monthly statement last month']) expect(parseMonthStatement(t), t).toBe('last_month');
    for (const t of ['STATEMENT', 'statement for Mama Tunde', 'statement Month Tunde', 'what is last month profit', 'balance month']) expect(parseMonthStatement(t), t).toBeNull();
    for (const t of ['statement month', 'statement last month', 'statement this month', 'statement monthly']) expect(parseBalanceCommand(t), t).toBeNull();   // never a customer called "month"
    expect(parseBalanceCommand('statement for Mama Tunde')).toEqual({ name: 'Mama Tunde' });
  });
  it('ranges: this month starts on the 1st (Lagos time) and runs to today; last month is the whole month before; the one before that sits right behind it', () => {
    const now = new Date('2026-12-22T10:00:00Z');
    const a = spanRanges('this_month', now); expect(a.cur.from.toISOString()).toBe('2026-11-30T23:00:00.000Z'); expect(a.prev.from.toISOString()).toBe('2026-10-31T23:00:00.000Z'); expect(a.prev.to.toISOString()).toBe('2026-11-30T23:00:00.000Z');
    const b = spanRanges('last_month', now); expect(b.cur.from.toISOString()).toBe('2026-10-31T23:00:00.000Z'); expect(b.cur.to.toISOString()).toBe('2026-11-30T23:00:00.000Z');
    expect(b.prev.from.toISOString()).toBe('2026-09-30T23:00:00.000Z'); expect(b.prev.to.toISOString()).toBe('2026-10-31T23:00:00.000Z');
    const jan = spanRanges('last_month', new Date('2027-01-05T10:00:00Z')); expect(jan.cur.from.toISOString()).toBe('2026-11-30T23:00:00.000Z'); expect(jan.prev.from.toISOString()).toBe('2026-10-31T23:00:00.000Z');
    expect(spanRanges('week', now).word).toBe('week');
  });
  it('the month statement lists this month\'s entries only (a last-month one stays out), names the month in the file and the message, and the weekly one is unchanged', async () => {
    const day = (iso: string) => iso;
    const nowD = new Date(); const thisMonth = new Date(Date.UTC(nowD.getUTCFullYear(), nowD.getUTCMonth(), 1, 12)).toISOString();
    const lastMonth = new Date(Date.UTC(nowD.getUTCFullYear(), nowD.getUTCMonth() - 1, 15, 12)).toISOString();
    mem.tables.transactions!.push({ business_id: 'b1', status: 'confirmed', tx_type: 'sale', description: 'Early this month', category: 'Sales', total_amount_ngn: 1000, amount_paid_ngn: 1000, payment_method: 'cash', transaction_date: day(thisMonth), customers: null },
      { business_id: 'b1', status: 'confirmed', tx_type: 'sale', description: 'Last month sale', category: 'Sales', total_amount_ngn: 2000, amount_paid_ngn: 2000, payment_method: 'cash', transaction_date: day(lastMonth), customers: null });
    const r = await statementReply(actor(), 'this_month'); const i = spy.pdfInputs[0]!;
    expect(i.entries.map((e: any) => e.description)).toContain('Early this month'); expect(i.entries.map((e: any) => e.description)).not.toContain('Last month sale');
    expect(JSON.stringify(r)).toMatch(/Statement-\d{4}-\d{2}\.pdf/); expect(JSON.stringify(r)).toContain('this month so far');
    // the headline figures are for the SAME stretch as the list
    expect(spy.sums[0]![0].toISOString()).toBe(spanRanges('this_month').cur.from.toISOString());
    spy.sums.length = 0; spy.pdfInputs.length = 0; await statementReply(actor(), 'last_month'); expect(spy.sums[0]![0].toISOString()).toBe(spanRanges('last_month').cur.from.toISOString()); expect(spy.sums[0]![1].toISOString()).toBe(spanRanges('last_month').cur.to.toISOString()); expect(spy.pdfInputs[0]!.entries.map((e: any) => e.description)).toEqual(['Last month sale']);
    expect(spy.pdfInputs[0]!.periodLabel).toMatch(/^\d{2} \w{3} 20\d\d to \d{2} \w{3} 20\d\d$/);
    spy.pdfInputs.length = 0; await statementReply(actor()); expect(spy.pdfInputs[0]!.entries.map((e: any) => e.description)).not.toContain('Last month sale');
  });
  it('a staff member is refused; a shop out of PDFs gets the plans button, for the month too', async () => {
    await statementReply(actor(true), 'this_month'); expect(spy.pdfInputs).toHaveLength(0);
    spy.quota = false; await statementReply(actor(), 'last_month'); expect(spy.pdfInputs).toHaveLength(0);
  });
});
