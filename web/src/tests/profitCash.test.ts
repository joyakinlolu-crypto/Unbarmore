import { describe, expect, it } from 'vitest';
import { profitFromRow, profitLabel, profitPhrase } from '@/lib/profit';

describe('web profit counts money received', () => {
  const row = { revenue_ngn: '6000000', cash_in_ngn: '500000', debt_collected_ngn: '0', expenses_ngn: '0', restock_ngn: '0', cogs_ngn: '4000000', unpriced_revenue_ngn: '0' };
  it('land sale: ₦500k in of ₦6M sold', () => {
    const v = profitFromRow(row);
    expect(v.inHand).toBe(500_000); expect(v.owed).toBe(5_500_000);
    expect(profitLabel(v)).toBe('Profit so far'); expect(profitPhrase(v)).toBe('₦166,667');
  });
  it('fully paid reads as before', () => {
    const v = profitFromRow({ ...row, cash_in_ngn: '6000000' });
    expect(profitLabel(v)).toBe('Profit'); expect(profitPhrase(v)).toBe('₦2,000,000');
  });
});
