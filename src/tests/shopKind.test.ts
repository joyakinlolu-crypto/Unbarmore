import { describe, expect, it } from 'vitest';
import { isServiceShop, kindHint, shopKind } from '../lib/shopKind.js';

describe('service mode: who counts as a service shop', () => {
  it('only a shop that said "services"', () => {
    expect(isServiceShop({ business_kind: 'services' })).toBe(true);
    for (const k of ['products', 'both', null, undefined, '', 'other']) expect(isServiceShop({ business_kind: k as never })).toBe(false);
    expect(isServiceShop(null)).toBe(false);
    expect(isServiceShop({})).toBe(false);            // never asked / migration 031 not run: everything stays as before
  });
  it('reads the three kinds and nothing else', () => {
    expect(shopKind({ business_kind: 'both' })).toBe('both');
    expect(shopKind({ business_kind: 'weird' })).toBeNull();
  });
  it('tells the AI that supplies for a service are an expense, not a restock', () => {
    expect(kindHint('services')).toMatch(/EXPENSE, never a restock/);
    expect(kindHint('services')).toMatch(/Never ask for stock/);
    expect(kindHint('both')).toMatch(/EXPENSE/);
    expect(kindHint('products')).toBe('');
    expect(kindHint(null)).toBe('');
  });
});
