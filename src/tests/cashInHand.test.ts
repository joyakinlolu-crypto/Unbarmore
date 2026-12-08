import { describe, expect, it } from 'vitest';
import { dayLine, profitBlock, profitPhrase, profitView, receivedPhrase } from '../lib/profit.js';

// The land sale: sold ₦6,000,000, only the ₦500,000 deposit has come in. Cost ₦4,000,000.
const land = { revenue_ngn: 6_000_000, cash_in_ngn: 500_000, debt_collected_ngn: 0, expenses_ngn: 0, restock_ngn: 0, net_profit_ngn: 0, cogs_ngn: 4_000_000, unpriced_revenue_ngn: 0 };

describe('money in hand, not money promised', () => {
  it('headline is what was received; the rest is still owed', () => {
    const v = profitView(land);
    expect(v.inHand).toBe(500_000);
    expect(v.owed).toBe(5_500_000);
    expect(receivedPhrase(v)).toBe('Received ₦500,000 · ₦5,500,000 still owed (sold ₦6,000,000)');
  });
  it('profit counts only the paid share', () => {
    // 500k paid of 6M: cost share 4M*(1/12)=333,333; profit so far ≈ 166,667, never 2,000,000
    const v = profitView(land);
    expect(v.profitInHand).toBe(166_667);
    expect(profitPhrase(v)).toBe('₦166,667');
    expect(dayLine(land)).toContain('Profit so far *₦166,667*');
    expect(dayLine(land)).not.toMatch(/Sales ₦6,000,000/);
  });
  it('fully paid sales read exactly as before', () => {
    const paid = { ...land, cash_in_ngn: 6_000_000 };
    expect(dayLine(paid)).toContain('Sales ₦6,000,000');
    expect(profitPhrase(profitView(paid))).toBe('₦2,000,000');
  });
  it('old debts paid today count as money received, not as sales', () => {
    const v = profitView({ ...land, revenue_ngn: 100_000, cash_in_ngn: 150_000, debt_collected_ngn: 50_000, cogs_ngn: 60_000 });
    expect(v.inHand).toBe(150_000);
    expect(v.owed).toBe(0);
    expect(receivedPhrase(v)).toBe('Received ₦150,000 (sold ₦100,000)');
  });
  it('the profit answer shows sold / received / still owed', () => {
    const t = profitBlock('Today', land).join('\n');
    expect(t).toContain('Sold: ₦6,000,000');
    expect(t).toContain('Money received: ₦500,000');
    expect(t).toContain('Still owed to you from these sales: ₦5,500,000');
    expect(t).toContain('Profit so far: ₦166,667');
    expect(t.match(/Money received/g)).toHaveLength(1);
  });
  it('an old database without cash_in treats sales as paid (no change)', () => {
    const { cash_in_ngn, debt_collected_ngn, ...old } = land; void cash_in_ngn; void debt_collected_ngn;
    expect(profitView(old).owed).toBe(0);
  });
});
