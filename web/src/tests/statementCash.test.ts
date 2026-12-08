import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import { monthlyStatementPdf } from '@/lib/statementPdf';

const base = { businessName: 'Bareeju Farms', rcNumber: null, monthLabel: 'November 2026', expenses: 0, restock: 0, categories: [], topProducts: [], debtors: [], cogs: 4_000_000, unpriced: 0 };
const textOf = async (over: Record<string, number>) => {
  const buf = await monthlyStatementPdf({ ...base, revenue: 6_000_000, netProfit: 2_000_000, cashIn: 500_000, debtCollected: 0, ...over });
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'stmt-')), 's.pdf'); writeFileSync(f, buf);
  return execFileSync('pdftotext', ['-layout', f, '-'], { encoding: 'utf8' });
};
const hasPdftotext = (() => { try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); return true; } catch { return false; } })();

describe.skipIf(!hasPdftotext)('the PDF statement counts money received', () => {
  it('land sale: received first, the rest owed, profit on the paid part only', async () => {
    const t = await textOf({});
    expect(t).toMatch(/Money received\s+₦500,000/);
    expect(t).toMatch(/Sold on credit, still owed\s+₦5,500,000/);
    expect(t).toMatch(/Profit so far \(money received only\)\s+₦166,667/);
    expect(t).not.toMatch(/Net profit\s+₦2,000,000/);
  });
  it('a fully paid month reads as before', async () => {
    const t = await textOf({ cashIn: 6_000_000 });
    expect(t).toMatch(/Sales \(revenue\)\s+₦6,000,000/);
    expect(t).toMatch(/Net profit\s+₦2,000,000/);
    expect(t).not.toMatch(/still owed/);
  });
});
