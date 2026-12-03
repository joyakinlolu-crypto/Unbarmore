import { describe, expect, it } from 'vitest';
import { isListPhotoCaption, photoToTable } from '../lib/listPhoto.js';
import { readCustomers } from '../lib/customerSheet.js';
import { readProducts } from '../lib/productSheet.js';

describe('photoToTable', () => {
  it('customers become Name / Phone rows the file reader understands, and amounts are only counted', () => {
    const r = photoToTable({ kind: 'customers', rows: [{ name: ' Ada Obi ', phone: '0803 123 4567', amount: '5k' }, { name: 'Femi' }, { name: '   ', phone: '0805' }] });
    expect(r.sawAmounts).toBe(1);
    expect(r.table).toEqual([['Name', 'Phone'], [' Ada Obi ', '0803 123 4567'], ['Femi', '']]);
    expect(readCustomers(r.table).items).toEqual([{ name: 'Ada Obi', phone: expect.stringMatching(/2348031234567|08031234567/) }, { name: 'Femi', phone: null }]);
  });
  it('products become Product / Price / Cost / Quantity rows the product reader understands', () => {
    const r = photoToTable({ kind: 'products', rows: [{ name: 'Lace', price: '15k', cost: '₦9,000', quantity: '10' }] });
    expect(r.table[0]).toEqual(['Product', 'Price', 'Cost', 'Quantity']);
    expect(readProducts(r.table).items[0]).toMatchObject({ name: 'Lace', selling_price_ngn: 15000, cost_price_ngn: 9000, quantity: 10 });
  });
  it('anything else gives nothing', () => expect(photoToTable({ kind: 'other', rows: [{ name: 'x' }] })).toEqual({ kind: 'other', table: [], sawAmounts: 0 }));
});

describe('isListPhotoCaption', () => {
  it.each(['my customers', 'Customers', 'client list', 'price list', 'stock list', 'my notebook', 'Contacts'])('"%s" is a list photo', (c) => expect(isListPhotoCaption(c)).toBe(true));
  it.each(['', undefined, 'Lace 15000', 'Lace for my customers 15,000', 'Ankara 5 yards', 'Imported lace', 'new stock arrived today for all our wonderful customers and clients', 'Honey'])('"%s" is not', (c) => expect(isListPhotoCaption(c as string)).toBe(false));
});
