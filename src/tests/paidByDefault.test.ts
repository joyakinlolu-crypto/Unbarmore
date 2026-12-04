import { describe, expect, it } from 'vitest';
import { paidByDefault } from '../lib/paidByDefault.js';

const sale = (amount: number, paid: number, pm = 'unknown') => ({ type: 'sale', item_name: 'Cord Lace', quantity: 4, amount_ngn: amount, amount_paid_ngn: paid, payment_method: pm }) as any;
const SPOKEN = 'I sold 4 yards of cord lace at the rate of 20,000. Another 3 yards for 10,500.';

describe('a sale nobody called credit is paid', () => {
  it('turns the model\'s paid 0 into paid in full', () => {
    const out = paidByDefault([sale(20000, 0), sale(10500, 0)], SPOKEN);
    expect(out.map((l) => l.amount_paid_ngn)).toEqual([20000, 10500]);
  });
  it.each(['Femi owes me 20k for lace', 'sold lace 20k balance 5k', 'sold lace 20k on credit', 'she will pay later', 'sold lace 20k, part payment'])(
    'leaves it unpaid when the owner says "%s"', (t) => {
      expect(paidByDefault([sale(20000, 0)], t)[0].amount_paid_ngn).toBe(0);
    });
  it('keeps a real part payment and an explicit credit method', () => {
    expect(paidByDefault([sale(50000, 30000)], 'sold lace 50k')[0].amount_paid_ngn).toBe(30000);
    expect(paidByDefault([sale(20000, 0, 'credit')], 'sold lace 20k')[0].amount_paid_ngn).toBe(0);
  });
  it('never touches expenses or restocks', () => {
    const e = { type: 'expense', quantity: 1, amount_ngn: 5000, amount_paid_ngn: 0, payment_method: 'cash' } as any;
    expect(paidByDefault([e], 'fuel 5k')[0].amount_paid_ngn).toBe(0);
  });
});
