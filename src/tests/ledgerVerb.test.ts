import { describe, expect, it } from 'vitest';
import { looksLikeLedgerEntry } from '../lib/ledgerVerb.js';
import { parseVideoCaption } from '../lib/videoCaption.js';

describe('looksLikeLedgerEntry: a sale or expense is a record, a product description is not', () => {
  it.each([
    'Sold 5 cases of 250ml honey at 7k each', 'sold 2 bags rice 30k cash', 'SOLD 3 lace 50k', 'I sold 3 honey today', 'we sold 10 cartons',
    'bought 10 cartons of milk for 45k', 'I bought fuel 5k', 'paid 5k for fuel', 'spent 2k on transport', 'collected 10k from Mama Tunde', 'received 20k transfer',
    'restocked 20 bags', 'Mama Tunde paid 5k', 'Mama Tunde owes me 25k', 'she owed 3000', 'expense fuel 2k',
    'I sell 3 honey 7k each', 'I buy 10 cartons 45k', 'I don sell 5 bag rice 30k', 'i don buy fuel 5k', 'Just sold 2 gowns 30k', 'I have sold 2 gowns',
  ])('YES: %s', (t) => expect(looksLikeLedgerEntry(t)).toBe(true));

  it.each([
    'Honey 250ml, 7k', 'Ankara gown, 15k, delivery 2k', 'Cord lace, 17,500 for 5 yards, Yoruba', 'Soldier boots 12k', 'Buy one get one free dress 8k',
    'Salt and pepper set 3k', 'Sell your old phone 5k', 'Pay on delivery available, honey 7k', 'Receive guests dress 9k', 'flyer Oyin Ado 7k',
    'Paid-up members card', 'Owner special honey', '', '   ', 'hello', 'Oyin Ado',
  ])('NO: %s', (t) => expect(looksLikeLedgerEntry(t)).toBe(false));

  it('is safe on nonsense input', () => {
    for (const v of [null, undefined, 123 as never, 'x'.repeat(5000) + ' sold 2 7k']) expect(looksLikeLedgerEntry(v as never)).toBe(false);
  });

  it('every message it flags would otherwise have been misread as a product (the bug), and genuine captions still parse as captions', () => {
    expect(parseVideoCaption('Sold 5 cases of 250ml honey at 7k each')).toMatchObject({ price: 7000 });   // the old behaviour that started a video
    expect(parseVideoCaption('Honey 250ml, 7k')).toMatchObject({ name: 'Honey 250ml', price: 7000 });      // still a video caption
  });
});
