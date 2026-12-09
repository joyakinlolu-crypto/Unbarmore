import { describe, expect, it } from 'vitest';
import { applyEdit, buildReview, changesOf, nearlySameName, parseReviewCommand, problems, readyLine, renderReview, statusOf, summarise, saveButtonTitle, type CatalogueProduct, type RawRow } from '../lib/catalogueReview.js';

const P = (name: string, stock = 10, cost = 9000, price = 15000, id = `id-${name}`): CatalogueProduct => ({ id, name, name_key: name.toLowerCase(), stock_qty: stock, cost_price_ngn: cost, selling_price_ngn: price });
const R = (name: string, price?: string, cost?: string, quantity?: string, unclear?: boolean): RawRow => ({ name, price, cost, quantity, unclear });
const st = (rv: ReturnType<typeof buildReview>, n: number) => statusOf(rv, rv.rows[n - 1]!);

describe('reading lines into a review', () => {
  it('a product not on the list is NEW and will be added with its stock', () => {
    const rv = buildReview([R('Ankara lace', '15,000', '9k', '20')], []);
    expect(st(rv, 1)).toBe('add');
    expect(rv.rows[0]).toMatchObject({ price: 15000, cost: 9000, qty: 20 });
  });
  it('a product already on the list is EXISTING and its stock is never part of the change list', () => {
    const rv = buildReview([R('Lace', '15000', '9000', '99')], [P('Lace', 10)]);
    expect(st(rv, 1)).toBe('existing');
    expect(changesOf(rv.rows[0]!)).toEqual([]);                                   // same prices: nothing to change, and 99 vs 10 stock is not a "change"
    expect(summarise(rv).saveable).toBe(false);
  });
  it('old and new price side by side, with the percentage', () => {
    const rv = buildReview([R('Lace', '28,000', '9000')], [P('Lace', 10, 9000, 25000)]);
    const [c] = changesOf(rv.rows[0]!);
    expect(c).toMatchObject({ field: 'price', from: 25000, to: 28000, pct: 12, big: false, taken: false });
    expect(renderReview(rv)).toMatch(/price ₦25,000 → ₦28,000 \(\+12%\)/);
    expect(renderReview(rv)).toMatch(/stock stays 10/);
  });
  it('a change of 30% or more is flagged as big', () => {
    const rv = buildReview([R('Lace', '40000')], [P('Lace', 10, 9000, 25000)]);
    expect(changesOf(rv.rows[0]!)[0]).toMatchObject({ big: true, pct: 60 });
    expect(renderReview(rv)).toMatch(/big change/);
  });
  it('a product with no price on file is not a "big change" (nothing to compare to), but it still needs APPLY', () => {
    const rv = buildReview([R('Lace', '15000')], [P('Lace', 10, 0, 0)]);
    expect(changesOf(rv.rows[0]!)[0]).toMatchObject({ big: false, pct: null, taken: false });
  });
  it('a line the reader was unsure of is held, and a number it could not read makes the line unsure', () => {
    const rv = buildReview([R('Hair', '12000', undefined, undefined, true), R('Wig', '12k', 'nine', undefined)], []);
    expect(st(rv, 1)).toBe('held'); expect(st(rv, 2)).toBe('held');
    expect(rv.rows[1]!.cost).toBeUndefined();
  });
  it('cost above price, a very low price and a price far from the rest are held', () => {
    const rv = buildReview([R('Aaa', '5000', '9000'), R('Bbb', '20'), R('Ccc', '10000'), R('Ddd', '12000'), R('Eee', '11000'), R('Fff', '900000')], []);
    expect(problems(rv, rv.rows[0]!)).toContain('cost is MORE than the price');
    expect(problems(rv, rv.rows[1]!).join()).toMatch(/very low/);
    expect(problems(rv, rv.rows[5]!).join()).toMatch(/very different/);
    expect(st(rv, 3)).toBe('add');
  });
  it('a name nearly the same as one on the list is held until the owner says same or new', () => {
    const rv = buildReview([R('Ankara', '8000')], [P('Ankara fabric')]);
    expect(st(rv, 1)).toBe('near-match');
    expect(nearlySameName('Brazillian hair', 'Brazilian hair')).toBe(true);
    expect(nearlySameName('Lace', 'Soap')).toBe(false);
  });
  it('the same name twice on one page: the second is held', () => {
    const rv = buildReview([R('Soap', '500'), R('soap', '600')], []);
    expect(st(rv, 1)).toBe('add'); expect(st(rv, 2)).toBe('duplicate');
  });
  it('the supplier on the page is shown, and nothing says it is saved', () => {
    const rv = buildReview([R('Soap', '500')], [], 'Mama Ngozi Wholesale');
    expect(renderReview(rv)).toMatch(/Supplier on the page: Mama Ngozi Wholesale \(shown here only, not saved\)/);
  });
  it('lines without a readable name are counted, and a page over 40 lines is cut with a clear note', () => {
    const rv = buildReview([R('12'), ...Array.from({ length: 45 }, (_v, i) => R(`Item ${String.fromCharCode(65 + (i % 26))}${'x'.repeat(i % 7)}${i}`, '1000'))], []);
    expect(rv.skippedNoName).toBe(1); expect(rv.rows).toHaveLength(40); expect(rv.beyondCap).toBe(5);
    expect(renderReview(rv)).toMatch(/only checked the first 40 lines/);
  });
  it('even 40 existing products with changes fit in one WhatsApp message', () => {
    const cat = Array.from({ length: 40 }, (_v, i) => P(`Product number ${i}`, 5, 9000, 15000));
    const rv = buildReview(cat.map((p) => R(p.name, '21000', '12000')), cat);
    expect(renderReview(rv).length).toBeLessThanOrEqual(4000);
  });
});

describe('what the owner can type', () => {
  it('parses the commands, and ignores ordinary messages', () => {
    expect(parseReviewCommand('FIX 3 price 18k')).toEqual({ t: 'fix', n: 3, field: 'price', value: '18k' });
    expect(parseReviewCommand('fix 3 sell ₦18,000')).toMatchObject({ field: 'price', value: '₦18,000' });
    expect(parseReviewCommand('Fix 2 name Brazilian hair')).toMatchObject({ field: 'name', value: 'Brazilian hair' });
    expect(parseReviewCommand('remove 4, 5 and 6')).toEqual({ t: 'remove', ns: [4, 5, 6] });
    expect(parseReviewCommand('OK 5')).toEqual({ t: 'ok', ns: [5] });
    expect(parseReviewCommand('apply all')).toEqual({ t: 'apply', ns: 'all', what: 'both' });
    expect(parseReviewCommand('APPLY 3 price')).toEqual({ t: 'apply', ns: [3], what: 'price' });
    expect(parseReviewCommand('same 6')).toEqual({ t: 'same', ns: [6] });
    expect(parseReviewCommand('show')).toEqual({ t: 'show' });
    for (const t of ['ok', 'remove', 'Sold 3 lace 15k', 'I will remove the lace', 'apply', 'fix it', 'new']) expect(parseReviewCommand(t)).toBeNull();
  });
});

describe('editing a review', () => {
  const base = () => buildReview([R('Lace', '28000', '9000'), R('Gold chain', '5', '3'), R('Soap', '500'), R('Ankara', '8000')], [P('Lace', 10, 9000, 25000), P('Ankara fabric')]);
  it('FIX changes one field, marks the line checked, and a held line becomes addable', () => {
    const rv = base();
    expect(st(rv, 2)).toBe('held');
    expect(applyEdit(rv, { t: 'fix', n: 2, field: 'price', value: '5000' })[0]).toMatch(/price is now ₦5,000/);
    applyEdit(rv, { t: 'fix', n: 2, field: 'cost', value: '3000' });
    expect(st(rv, 2)).toBe('add');
  });
  it('FIX stock is refused for a product already on the list', () => {
    const rv = base();
    expect(applyEdit(rv, { t: 'fix', n: 1, field: 'stock', value: '99' })[0]).toMatch(/I do not change its stock \(10\)/);
    expect(rv.rows[0]!.qty).toBeUndefined();
  });
  it('FIX with a value that is not a number changes nothing', () => {
    const rv = base();
    expect(applyEdit(rv, { t: 'fix', n: 3, field: 'price', value: 'cheap' })[0]).toMatch(/could not read/);
    expect(rv.rows[2]!.price).toBe(500);
  });
  it('REMOVE takes a line out and it no longer counts', () => {
    const rv = base();
    applyEdit(rv, { t: 'remove', ns: [3] });
    expect(st(rv, 3)).toBe('removed'); expect(summarise(rv).add).toBe(0);
    expect(applyEdit(rv, { t: 'remove', ns: [9] })[0]).toMatch(/no line 9/);
  });
  it('a price change is NOT applied until APPLY, and FIX of an existing price resets the approval', () => {
    const rv = base();
    expect(summarise(rv).priceChanges).toBe(0); expect(summarise(rv).waitingChanges).toBe(1);
    applyEdit(rv, { t: 'apply', ns: [1], what: 'both' });
    expect(summarise(rv).priceChanges).toBe(1); expect(summarise(rv).saveable).toBe(true);
    applyEdit(rv, { t: 'fix', n: 1, field: 'price', value: '29000' });
    expect(rv.rows[0]!.takePrice).toBe(false);
    applyEdit(rv, { t: 'apply', ns: [1], what: 'both' });
    applyEdit(rv, { t: 'keep', ns: [1] });
    expect(summarise(rv).priceChanges).toBe(0);
  });
  it('APPLY ALL accepts the small changes and leaves the big ones for APPLY n', () => {
    const rv = buildReview([R('Lace', '26000'), R('Hair', '60000')], [P('Lace', 1, 0, 25000), P('Hair', 1, 0, 30000)]);
    const msg = applyEdit(rv, { t: 'apply', ns: 'all', what: 'both' });
    expect(rv.rows[0]!.takePrice).toBe(true); expect(rv.rows[1]!.takePrice).toBe(false);
    expect(msg.join('\n')).toMatch(/1 big change was NOT applied/);
    applyEdit(rv, { t: 'apply', ns: [2], what: 'price' });
    expect(rv.rows[1]!.takePrice).toBe(true);
  });
  it('APPLY on a line that needs a check is refused until it is checked', () => {
    const rv = buildReview([R('Lace', '280000', undefined, undefined, true)], [P('Lace', 1, 0, 25000)]);
    expect(applyEdit(rv, { t: 'apply', ns: [1], what: 'both' })[0]).toMatch(/needs a check first/);
    expect(rv.rows[0]!.takePrice).toBe(false);
    applyEdit(rv, { t: 'ok', ns: [1] });
    applyEdit(rv, { t: 'apply', ns: [1], what: 'both' });
    expect(rv.rows[0]!.takePrice).toBe(true);
  });
  it('SAME makes a look-alike the existing product (stock untouched); NEW adds it as a new product', () => {
    const rv = base();
    applyEdit(rv, { t: 'same', ns: [4] });
    expect(st(rv, 4)).toBe('existing');
    const rv2 = base();
    applyEdit(rv2, { t: 'new', ns: [4] });
    expect(st(rv2, 4)).toBe('add');
  });
  it('FIX name re-checks the corrected name against the list', () => {
    const rv = base();
    applyEdit(rv, { t: 'fix', n: 4, field: 'name', value: 'ankara  FABRIC' }, [P('Ankara fabric')]);
    expect(st(rv, 4)).toBe('existing');
  });
  it('the Save button and ready line say exactly what will be saved', () => {
    const rv = base();
    applyEdit(rv, { t: 'fix', n: 2, field: 'price', value: '5000' }); applyEdit(rv, { t: 'fix', n: 2, field: 'cost', value: '3000' });
    applyEdit(rv, { t: 'apply', ns: [1], what: 'both' });
    const s = summarise(rv);
    expect(saveButtonTitle(s)).toBe('✅ Add 2 · 1 change');
    expect(saveButtonTitle(s).length).toBeLessThanOrEqual(20);
    expect(readyLine(rv)).toMatch(/2 new \+ 1 price\/cost change/); expect(readyLine(rv)).toMatch(/1 held/);
    expect(readyLine(rv)).toMatch(/Stock of products already on your list is never changed/);
  });
});
