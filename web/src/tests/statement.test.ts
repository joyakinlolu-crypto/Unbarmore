/** The monthly statement, listed line by line like a bank statement: what counts as money in, money out, the running total, and that the PDF is made for short, long and empty months. */
import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

vi.mock('server-only', () => ({}));
import { MAX_STATEMENT_LINES, statementDate, statementLines, type StatementTx } from '@/lib/statementRows';
import { monthlyStatementPdf, type MonthlyStatement } from '@/lib/statementPdf';

const tx = (o: Partial<StatementTx> & { day: string }): StatementTx => ({ tx_type: 'sale', description: '1 × Lace', category: 'Sales', total_amount_ngn: 10000, amount_paid_ngn: 10000, payment_method: 'cash', transaction_date: `2026-12-${o.day}T10:00:00Z`, customers: null, ...o }) as StatementTx;

describe('statement lines', () => {
  const rows = [
    tx({ day: '09', tx_type: 'expense', description: 'Logistics/Dispatch', category: 'Logistics/Dispatch', total_amount_ngn: 6000, amount_paid_ngn: 6000 }),
    tx({ day: '07', description: '1 × Land', total_amount_ngn: 6_000_000, amount_paid_ngn: 500_000, payment_method: 'transfer', customers: { name: 'Ibrahim' } }),
    tx({ day: '08', description: '1 × Gele', total_amount_ngn: 5000, amount_paid_ngn: 0, payment_method: 'credit', customers: { name: 'Kemi' } }),
    tx({ day: '10', tx_type: 'debt_repayment', description: 'Debt repayment — Kemi', total_amount_ngn: 3000, amount_paid_ngn: 3000, customers: { name: 'Kemi' } }),
    tx({ day: '11', tx_type: 'restock', description: '5 × Honey', total_amount_ngn: 20000, amount_paid_ngn: 20000 }),
  ];
  const L = statementLines(rows);
  it('oldest first; a sale counts only what was PAID as money in, and says what is still owed', () => {
    expect(L.lines.map((l) => l.date)).toEqual(['07 Dec 2026', '08 Dec 2026', '09 Dec 2026', '10 Dec 2026', '11 Dec 2026']);
    expect(L.lines[0]).toMatchObject({ moneyIn: 500_000, moneyOut: 0, note: expect.stringContaining('₦5,500,000 still owed') }); expect(L.lines[0]!.details).toContain('Ibrahim');
    expect(L.lines[1]).toMatchObject({ moneyIn: 0, method: 'Credit', note: expect.stringContaining('Nothing paid yet') });
    expect(L.owedOnSales).toBe(5_505_000);
  });
  it('expenses and stock bought are money out (stock is noted as not a cost); a payment from a customer is money in', () => {
    expect(L.lines[2]).toMatchObject({ moneyOut: 6000, details: 'Logistics/Dispatch' });
    expect(L.lines[3]).toMatchObject({ moneyIn: 3000, details: 'Payment received from Kemi' });
    expect(L.lines[4]).toMatchObject({ moneyOut: 20000, details: 'Stock bought: 5 × Honey', note: expect.stringContaining('not a cost') });
  });
  it('the running total is money in minus money out so far, and the totals add up', () => {
    expect(L.lines.map((l) => l.running)).toEqual([500_000, 500_000, 494_000, 497_000, 477_000]);
    expect(L.totalIn).toBe(503_000); expect(L.totalOut).toBe(26_000); expect(L.totalIn - L.totalOut).toBe(L.lines.at(-1)!.running);
  });
  it('an over-payment never counts as more money in than the sale; a negative or missing paid amount counts as nothing', () => {
    expect(statementLines([tx({ day: '01', total_amount_ngn: 5000, amount_paid_ngn: 9000 })]).lines[0]!.moneyIn).toBe(5000);
    expect(statementLines([tx({ day: '01', total_amount_ngn: 5000, amount_paid_ngn: -4 })]).lines[0]!.moneyIn).toBe(0);
  });
  it('an expense described the same as its category is not repeated; a different note is added', () => {
    expect(statementLines([tx({ day: '01', tx_type: 'expense', description: 'Fuel/Diesel', category: 'Fuel/Diesel' })]).lines[0]!.details).toBe('Fuel/Diesel');
    expect(statementLines([tx({ day: '01', tx_type: 'expense', description: 'for the generator', category: 'Fuel/Diesel' })]).lines[0]!.details).toBe('Fuel/Diesel: for the generator');
  });
  it('the Lagos calendar day: late evening UTC is already tomorrow in Lagos', () => { expect(statementDate('2026-12-21T23:30:00Z')).toBe('22 Dec 2026'); });
  it('a very long month lists the first lines and says it was cut', () => {
    const many = Array.from({ length: MAX_STATEMENT_LINES + 5 }, (_v, i) => tx({ day: '05', description: `${i}` }));
    const r = statementLines(many); expect(r.shown).toBe(MAX_STATEMENT_LINES); expect(r.truncated).toBe(true);
  });
  it('an unknown type is left out, never guessed', () => { expect(statementLines([tx({ day: '01', tx_type: 'mystery' as never })]).lines).toEqual([]); });
});

const base: MonthlyStatement = { businessName: 'Acenook', rcNumber: null, monthLabel: 'December 2026', revenue: 100000, expenses: 6000, restock: 0, netProfit: 40000, cashIn: 100000, debtCollected: 0, cogs: 50000, unpriced: 0, categories: [], topProducts: [], debtors: [], periodLabel: '01 Dec 2026 to 21 Dec 2026', issuedOn: '21 Dec 2026' };
const pages = (b: Buffer) => (b.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
// a real 2×2 PNG (so pdfkit can embed it)
const LOGO = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
describe('the logo on the statement', () => {
  const images = (b: Buffer) => (b.toString('latin1').match(/\/Subtype \/Image/g) ?? []).length;
  it('a business that has a logo gets it on the statement; one that has not gets none (just its name)', async () => {
    expect(images(await monthlyStatementPdf({ ...base, entries: [], logo: LOGO }))).toBeGreaterThan(0);
    expect(images(await monthlyStatementPdf({ ...base, entries: [] }))).toBe(0);
    expect(images(await monthlyStatementPdf({ ...base, entries: [], logo: null }))).toBe(0);
  });
  it('a file that is not an image never stops the statement: it is made with the name only', async () => {
    const b = await monthlyStatementPdf({ ...base, entries: [tx({ day: '03' })], logo: Buffer.from('not an image at all') });
    expect(b.subarray(0, 4).toString()).toBe('%PDF'); expect(images(b)).toBe(0);
  });
});

describe('the PDF', () => {
  it('is made for an empty month, a short month and a long month (more pages, never an error)', async () => {
    const empty = await monthlyStatementPdf({ ...base, entries: [] }); expect(empty.subarray(0, 4).toString()).toBe('%PDF'); expect(pages(empty)).toBe(1);
    const short = await monthlyStatementPdf({ ...base, entries: [tx({ day: '03' }), tx({ day: '04', tx_type: 'expense', description: 'Fuel', category: 'Fuel/Diesel', total_amount_ngn: 5000 })] }); expect(pages(short)).toBe(1);
    const long = await monthlyStatementPdf({ ...base, entries: Array.from({ length: 300 }, (_v, i) => tx({ day: '05', description: `${i + 1} × Lace`, customers: { name: 'A customer with a rather long name indeed' } })) }); expect(pages(long)).toBeGreaterThan(4);
  });
  it('lists every line, the totals, and "Page 1 of N" on each page (read back from the PDF text)', async () => {
    let have = true; try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); } catch { have = false; }
    if (!have) return;
    const buf = await monthlyStatementPdf({ ...base, entries: [tx({ day: '03', description: '1 × Land', total_amount_ngn: 6_000_000, amount_paid_ngn: 500_000, customers: { name: 'Ibrahim' } })] });
    fs.writeFileSync('/tmp/stmt-test.pdf', buf);
    const text = execFileSync('pdftotext', ['-layout', '/tmp/stmt-test.pdf', '-'], { encoding: 'utf8' });
    for (const w of ['STATEMENT OF ACCOUNT', 'Acenook', '01 Dec 2026 to 21 Dec 2026', 'Transactions', 'Money in', 'Money out', 'Running total', '1 × Land · Ibrahim', '₦5,500,000 still owed', 'TOTALS', 'Page 1 of 1', 'Not an audited statement']) expect(text, w).toContain(w);
  });
});
