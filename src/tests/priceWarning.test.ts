import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});

import { matchProduct, priceWarningText, sellsAtManyPrices, PRICE_TOO_HIGH, PRICE_TOO_LOW } from '../flows/priceWarning.js';

const P = (name: string, price: number | null) => ({ name, name_key: name.toLowerCase(), selling_price_ngn: price });

describe('priceWarningText: only when a price is far from the usual one', () => {
  it('the owner\'s case: ₦3,500 (the COST) against a usual ₦7,000', () => {
    const w = priceWarningText('Honey (250ml bottle)', 3500, 7000)!;
    expect(w).toMatch(/usually sells at ₦7,000/); expect(w).toMatch(/₦3,500/); expect(w).toMatch(/Edit/);
  });
  it('a normal discount or small rise is silent; the edges are inclusive', () => {
    for (const price of [7000, 6500, 5500, 4200, 7000 * PRICE_TOO_LOW, 7000 * PRICE_TOO_HIGH, 11000]) expect(priceWarningText('Honey', price, 7000), String(price)).toBeNull();
  });
  it('far too low, or far too high (an extra zero), warns', () => {
    for (const price of [4199, 3500, 100, 11201, 70000]) expect(priceWarningText('Honey', price, 7000), String(price)).not.toBeNull();
  });
  it('no usual price or no price: nothing to say', () => {
    for (const [p, u] of [[0, 7000], [3500, 0], [NaN, 7000], [3500, NaN], [-1, 7000]] as const) expect(priceWarningText('Honey', p, u)).toBeNull();
  });
});

describe('matchProduct: exactly one product, or none (never a guess)', () => {
  const honey = [P('Honey', 7000)];
  it('matches the same product despite size words, brackets, case and plurals of the unit', () => {
    for (const n of ['Honey', 'honey', 'Honey (250ml bottle)', 'Honey 250ml', 'Honey Bottle', 'HONEY']) expect(matchProduct(n, honey)?.price, n).toBe(7000);
  });
  it('a different product is not matched', () => {
    for (const n of ['Honeycomb', 'Rice', 'Lace', 'Honey Badger Shirt']) expect(matchProduct(n, honey), n).toBeNull();
  });
  it('two sizes of the same product: the size in the line decides; no size means no guess', () => {
    const two = [P('Honey 250ml', 7000), P('Honey 500ml', 12000)];
    expect(matchProduct('Honey (250ml bottle)', two)?.price).toBe(7000);
    expect(matchProduct('Honey 500ml', two)?.price).toBe(12000);
    expect(matchProduct('Honey', two)).toBeNull();
    expect(matchProduct('Honey 1L', two)).toBeNull();
  });
  it('products with no known price are ignored', () => {
    expect(matchProduct('Honey', [P('Honey', 0)])).toBeNull(); expect(matchProduct('Honey', [P('Honey', null)])).toBeNull();
  });
  it('empty or junk input is safe', () => {
    for (const n of ['', '   ', '(250ml)', 'the', null as never, undefined as never]) expect(matchProduct(n, honey)).toBeNull();
    expect(matchProduct('Honey', [])).toBeNull();
  });
});

describe('sellsAtManyPrices: graded stock under one name is not a typo', () => {
  it('her cord lace: five different per-yard prices', () => expect(sellsAtManyPrices([4000, 5375, 3500, 4000, 3875])).toBe(true));
  it('one price, two prices, or tiny wobble is not graded', () => {
    expect(sellsAtManyPrices([7000])).toBe(false);
    expect(sellsAtManyPrices([7000, 3500])).toBe(false);
    expect(sellsAtManyPrices([7000, 7050, 7100, 7000])).toBe(false);
  });
});
