import { describe, expect, it } from 'vitest';
import { parseBalanceCommand, statementMessage, lineText } from '../lib/balanceStatement.js';

describe('balance statement', () => {
  it('parses the command forms', () => {
    expect(parseBalanceCommand('BALANCE Mama Tunde')).toEqual({ name: 'Mama Tunde' });
    expect(parseBalanceCommand('balance of mama tunde')).toEqual({ name: 'mama tunde' });
    expect(parseBalanceCommand('statement for Femi')).toEqual({ name: 'Femi' });
    expect(parseBalanceCommand('STATEMENT')).toBeNull();
    expect(parseBalanceCommand('balance')).toBeNull();
    expect(parseBalanceCommand('balance 5000 from Ada')).toBeNull();
  });
  it('shows what is owed and the recent purchases', () => {
    const t = statementMessage({ customer: 'Mama Tunde', business: 'Bareeju Farms', owes: 25000,
      lines: [{ date: '2026-11-10T10:00:00Z', kind: 'sale', text: '3 chicken', total: 45000, paid: 20000 }, { date: '2026-11-12T10:00:00Z', kind: 'payment', text: '', total: 0, paid: 5000 }] });
    expect(t).toContain('Hello Mama'); expect(t).toContain('Bareeju Farms'); expect(t).toContain('3 chicken'); expect(t).toContain('payment received'); expect(t).toContain('Balance to pay: ₦25,000');
  });
  it('says the account is clear when nothing is owed', () => {
    expect(statementMessage({ customer: 'Femi', business: 'X', owes: 0, lines: [] })).toContain('account is clear');
    expect(lineText({ date: '2026-11-10T10:00:00Z', kind: 'sale', text: 'rice', total: 1000, paid: 1000 })).toContain('(paid)');
  });
});
