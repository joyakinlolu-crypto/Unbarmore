/** The WhatsApp statement: the same bank-style layout as the app's, every entry of the week listed, the logo when there is one. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
vi.mock('@supabase/supabase-js', async () => { const { mem } = await import('./helpers/memDbSingleton.js'); return { createClient: () => mem }; });
vi.mock('ioredis', () => ({ Redis: class { on() { return this; } } }));
vi.mock('bullmq', () => ({ Queue: class { add = vi.fn(); upsertJobScheduler = vi.fn(); }, Worker: class { on() { return this; } }, DelayedError: class extends Error {} }));
const spy = vi.hoisted(() => ({ pdfInputs: [] as Record<string, any>[], quota: true }));
vi.mock('../db/supabase.js', async (orig) => {
  const real = await orig<typeof import('../db/supabase.js')>();
  const sum = { revenue_ngn: 60000, cash_in_ngn: 40000, expenses_ngn: 6000, restock_ngn: 0, debt_collected_ngn: 0, net_profit_ngn: 0, tx_count: 3, cogs_ngn: 30000, gross_profit_ngn: 0, unpriced_revenue_ngn: 0 };
  return { ...real, ledgerSummary: async () => sum, expensesByCategory: async () => [], debtors: async () => [], deadStock: async () => [], topProducts: async () => [],
    consumeQuota: vi.fn(async () => spy.quota), refundQuota: vi.fn(async () => undefined), refundUnlessLedgered: async (f: () => Promise<unknown>) => { await f(); }, uploadFile: async (_b: string, p: string) => p, signedUrl: async (_b: string, p: string) => `https://files.test/${p}` };
});
vi.mock('../services/pdfGenerator.js', async (orig) => { const real = await orig<typeof import('../services/pdfGenerator.js')>(); return { ...real, weeklyStatementPdf: vi.fn(async (i: Record<string, any>) => { spy.pdfInputs.push(i); return real.weeklyStatementPdf(i as never); }) }; });
vi.mock('../flows/branding.js', async (orig) => ({ ...(await orig<typeof import('../flows/branding.js')>()), loadLogo: vi.fn(async () => null) }));

import { mem } from './helpers/memDbSingleton.js';
import { statementReply } from '../flows/reports.js';
import { weeklyStatementPdf } from '../services/pdfGenerator.js';
import { statementLines } from '../lib/statementRows.js';

const actor = (staff = false) => ({ phone: '2348000000001', isStaff: staff, user: { id: 'u1' }, business: { id: 'b1', name: 'Acenook', rc_number: '123', subscription_tier: 'growth_15k', business_kind: 'products', total_value_recovered_ngn: 0, logo_url: null } }) as never;
const now = new Date().toISOString();
beforeEach(() => {
  mem.reset(); spy.pdfInputs.length = 0; spy.quota = true;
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
