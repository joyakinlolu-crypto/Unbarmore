import { describe, expect, it } from 'vitest';
import { eveningLines, owedFromToday, type EveningFacts } from '../lib/evening.js';

const base: EveningFacts = { shop: 'Acenook', sold: 0, received: 0, oldDebtsPaid: 0, spent: 0, profit: null, costsMissing: false, basis: 'true', split: { restock: 50, reserve: 20, pay: 30 }, entriesWaiting: 0, manyWaiting: false };
const text = (f: Partial<EveningFacts>) => eveningLines({ ...base, ...f }).join('\n');

describe('the 9 PM money check, in plain words', () => {
  it('the ₦6M land sale with ₦500,000 paid: sold, received and still-owed are three separate lines, and no profit is promised', () => {
    const t = text({ sold: 6_000_000, received: 500_000, costsMissing: true, profit: 6_000_000 });
    expect(t).toContain('Sold today: *₦6,000,000*');
    expect(t).toContain('Money you received: *₦500,000*');
    expect(t).toContain('Still owed to you from today: *₦5,500,000*');
    expect(t).not.toMatch(/up to ₦|Profit \*|Set-aside/);
    expect(t).toMatch(/I can't calculate your actual profit yet/); expect(t).toMatch(/lace costs me 15k/);
    expect(t).not.toMatch(/put aside from today/i);
  });

  it('everything paid and costs known: profit, and the put-aside split from money really in hand', () => {
    const t = text({ sold: 100_000, received: 100_000, spent: 20_000, profit: 30_000 });
    expect(t).toContain("Profit on today's sales: *₦30,000*"); expect(t).not.toMatch(/Still owed/);
    expect(t).toMatch(/Before you sleep, put aside from today's ₦30,000 profit/); expect(t).toMatch(/Restock: \*₦15,000\*/); expect(t).toMatch(/SET ASIDE 50\/20\/30/);
  });

  it('part unpaid with costs known: shows the profit but says only part has come in, and holds the put-aside until the rest is paid', () => {
    const t = text({ sold: 100_000, received: 40_000, profit: 30_000 });
    expect(t).toContain('Still owed to you from today: *₦60,000*');
    expect(t).toMatch(/Only ₦40,000 of today's sales has come in/); expect(t).toMatch(/Put money aside when the rest is paid/);
    expect(t).not.toMatch(/Restock: \*/);
  });

  it('old debts paid today are shown as such and are NOT counted as today\'s sales being paid', () => {
    const t = text({ sold: 50_000, received: 80_000, oldDebtsPaid: 30_000, profit: 10_000 });
    expect(t).toContain('Money you received: *₦80,000* (₦30,000 of it was an old debt paid)');
    expect(t).not.toMatch(/Still owed/);
    expect(owedFromToday({ sold: 50_000, received: 50_000, oldDebtsPaid: 0 })).toBe(0);
    expect(owedFromToday({ sold: 50_000, received: 80_000, oldDebtsPaid: 30_000 })).toBe(0);
    expect(owedFromToday({ sold: 50_000, received: 20_000, oldDebtsPaid: 0 })).toBe(30_000);
    expect(owedFromToday({ sold: 10_000, received: 90_000, oldDebtsPaid: 0 })).toBe(0);                  // never negative
    // an old debt of ₦30,000 was paid today AND only ₦20,000 of today's ₦50,000 sales: the ₦30,000 coming in must not hide what today's sales still owe
    expect(owedFromToday({ sold: 50_000, received: 50_000, oldDebtsPaid: 30_000 })).toBe(30_000);
    expect(text({ sold: 50_000, received: 50_000, oldDebtsPaid: 30_000, profit: 10_000 })).toContain('Still owed to you from today: *₦30,000*');
  });

  it('waiting entries: short and plain, with the plural right', () => {
    expect(text({ sold: 1000, received: 1000, profit: 100, entriesWaiting: 1 })).toMatch(/1 entry is waiting\. Tap ✅ \*Confirm\*\. Until you do, it is not counted\./);
    const many = text({ sold: 1000, received: 1000, profit: 100, entriesWaiting: 3, manyWaiting: true });
    expect(many).toMatch(/3 entries are waiting.*they are not counted/s); expect(many).toMatch(/Confirm the latest one now/);
  });

  it('an old database without costs shows money in minus money out (as recorded), never a profit or a balance', () => {
    const t = text({ basis: 'cash', sold: 90_000, spent: 10_000, received: 90_000 });
    expect(t).toContain('Money in minus money out (as recorded) today: *₦80,000*'); expect(t).toContain('This is not your bank or cash balance.'); expect(t).not.toMatch(/Profit|Cash left/);
  });

  it('every message ends with the drawer-count line, in simple words, and none of the old jargon is left', () => {
    const t = text({ sold: 100_000, received: 100_000, profit: 30_000 });
    expect(t).toMatch(/Count the cash with you and send \*COUNT\* and the amount, like \*COUNT 85000\*/); expect(t).not.toMatch(/drawer/i);
    for (const jargon of ['Set-aside', 'Cash-in-hand check', 'reserve', 'basis']) expect(t, jargon).not.toContain(jargon);
  });
});
