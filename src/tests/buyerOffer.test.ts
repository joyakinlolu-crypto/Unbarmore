import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});

import { itemKey, looksLikeBuyersOfSale, type SaleBatch, type UnnamedSale } from '../flows/buyerOffer.js';

const line = (over: Partial<UnnamedSale> = {}): UnnamedSale => ({ id: 't1', batch_id: 'b1', description: '5 × Honey (250ml bottle)', quantity: 5, total_amount_ngn: 35000, product_id: 'p1', product_name: 'Honey (250ml bottle)', confirmed_at: new Date().toISOString(), logged_by_user_id: 'u1', ...over });
const batch = (...rows: UnnamedSale[]): SaleBatch => ({ batchId: 'b1', rows, confirmedAt: rows[0]?.confirmed_at ?? '' });
const d = (qty: number, who: string | null, item: string | null = 'Honey (250ml bottle)', type = 'sale') => ({ tx_type: type as 'sale', item_name: item, customer_name: who, quantity: qty });

describe('itemKey: the same item despite size words and brackets', () => {
  it('matches', () => { for (const n of ['Honey', 'honey', 'Honey (250ml bottle)', 'Honey 250ml', 'HONEY BOTTLE']) expect(itemKey(n), n).toBe('honey'); });
  it('does not match a different thing', () => { for (const n of ['Honeycomb', 'Honey Badger Shirt', 'Rice']) expect(itemKey(n), n).not.toBe('honey'); });
  it('is safe on junk', () => { for (const n of ['', null, undefined, '(250ml)', '   ']) expect(itemKey(n as never)).toBe(''); });
});

describe('looksLikeBuyersOfSale (pure)', () => {
  it('the owner\'s case: 3 + 2 of the same item against an unnamed sale of 5', () => {
    expect(looksLikeBuyersOfSale([d(3, 'Segun Obanla'), d(2, 'Mrs Olanrewaju')], batch(line()))?.id).toBe('t1');
  });
  it('one buyer for the whole quantity also counts (5 to Segun)', () => {
    expect(looksLikeBuyersOfSale([d(5, 'Segun Obanla')], batch(line()))?.id).toBe('t1');
  });
  it('a decimal quantity is compared to the cent', () => {
    expect(looksLikeBuyersOfSale([d(1.5, 'Ada', 'Lace'), d(1, 'Femi', 'Lace')], batch(line({ quantity: 2.5, product_name: 'Lace', description: '2.5 × Lace' })))).not.toBeNull();
  });
  it.each([
    ['quantities short', [d(3, 'A'), d(1, 'B')], batch(line())],
    ['quantities over', [d(3, 'A'), d(3, 'B')], batch(line())],
    ['a DIFFERENT product with the same quantities', [d(3, 'A', 'Rice'), d(2, 'B', 'Rice')], batch(line())],
    ['two different products in the new entries', [d(3, 'A', 'Honey'), d(2, 'B', 'Rice')], batch(line())],
    ['a name is missing on one entry', [d(3, 'A'), d(2, null)], batch(line())],
    ['an entry without an item', [d(3, 'A'), d(2, 'B', null)], batch(line())],
    ['an expense among them', [d(3, 'A'), d(2, 'B', 'Honey (250ml bottle)', 'expense')], batch(line())],
    ['no earlier sale', [d(3, 'A'), d(2, 'B')], null],
    ['an earlier batch with two lines', [d(3, 'A'), d(2, 'B')], batch(line(), line({ id: 't2' }))],
    ['an earlier batch with no lines', [d(3, 'A'), d(2, 'B')], batch()],
    ['no new entries at all', [], batch(line())],
  ])('not when: %s', (_n, drafts, sale) => expect(looksLikeBuyersOfSale(drafts as never, sale)).toBeNull());
  it('falls back to the sale\'s own description when the product name is not known', () => {
    expect(looksLikeBuyersOfSale([d(3, 'A'), d(2, 'B')], batch(line({ product_name: null })))?.id).toBe('t1');
    expect(looksLikeBuyersOfSale([d(3, 'A', 'Rice'), d(2, 'B', 'Rice')], batch(line({ product_name: null })))).toBeNull();
  });
});
