import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});

/* A tiny in-memory Supabase: tables of rows, supporting the few query shapes records.ts uses. */
const store = vi.hoisted(() => ({
  customers: [] as Record<string, any>[], products: [] as Record<string, any>[], businesses: [] as Record<string, any>[], seq: 0, failBulk: false, log: [] as string[], failUpdate: false, throwUpdate: false, keep: new Set<string>(), onInsert: null as null | (() => void),
}));
vi.mock('../db/supabase.js', () => {
  const table = (name: 'customers' | 'products' | 'businesses') => {
    const filters: ((r: any) => boolean)[] = [];
    let op: 'select' | 'update' | 'delete' | 'insert' = 'select'; let patch: any = null;
    const run = () => {
      const rows = store[name].filter((r) => filters.every((f) => f(r)));
      if (op === 'update' && store.throwUpdate) throw new Error('db down');
      if (op === 'update' && store.failUpdate) return { data: null, error: { message: 'boom' } } as any;
      if (op === 'update') rows.forEach((r) => Object.assign(r, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined))));
      if (op === 'delete' && rows.some((r) => store.keep.has(r.id))) return { data: null, error: { code: '23503', message: 'in use' } } as any;
      if (op === 'delete') store[name] = store[name].filter((r) => !rows.includes(r));
      if (op === 'insert') { store.onInsert?.(); store.log.push(`insert ${[patch].flat().length}`); if (store.failBulk && [patch].flat().length > 1) return { data: null, error: { code: '23505', message: 'dup' } } as any; const made = [patch].flat().map((p) => ({ id: `${name[0]}${++store.seq}`, name_key: String(p.name).trim().replace(/\s+/g, ' ').toLowerCase(), outstanding_debt_ngn: 0, debt_since: null, debt_due_date: null, ...p })); store[name].push(...made); return { data: made, error: null }; }
      return { data: rows, error: null };
    };
    const q: any = {
      limit: () => q, select: () => q, insert: (rows: any[]) => { op = 'insert'; patch = rows; return q; }, update: (p: any) => { op = 'update'; patch = p; return q; }, delete: () => { op = 'delete'; return q; },
      eq: (c: string, v: any) => { filters.push((r) => r[c] === v); return q; },
      in: (c: string, vs: any[]) => { filters.push((r) => vs.includes(r[c])); return q; },
      single: () => Promise.resolve({ data: run().data[0] ?? null, error: null }),
      maybeSingle: () => Promise.resolve({ data: run().data[0] ?? null, error: null }),
      then: (res: any) => Promise.resolve(run()).then(res),
    };
    return q;
  };
  const add = (name: 'customers' | 'products', name_: string) => {
    const row = { id: `${name[0]}${++store.seq}`, business_id: 'b1', name: name_, name_key: name_.trim().replace(/\s+/g, ' ').toLowerCase(), outstanding_debt_ngn: 0, debt_since: null, debt_due_date: null, phone_number: null, stock_qty: 0, cost_price_ngn: 0, selling_price_ngn: 0 };
    store[name].push(row); return row;
  };
  return {
    db: { from: (t: string) => table(t as 'customers') },
    upsertCustomer: async (_b: string, n: string) => (store.customers.find((c) => c.name_key === n.trim().replace(/\s+/g, ' ').toLowerCase()) ?? add('customers', n)).id,
    upsertProduct: async (_b: string, n: string) => store.products.find((c) => c.name_key === n.trim().replace(/\s+/g, ' ').toLowerCase()) ?? add('products', n),
  };
});

import { applyEdit } from '../lib/catalogueReview.js';
import { catalogueEditReply, catalogueStatsReply, proposeCatalogueReview, REVIEW_KEY, type ReviewKV } from '../flows/catalogueImport.js';
import { cancelAction, confirmAction, undoAction } from '../flows/records.js';
import { catalogueReviewOn } from '../lib/catalogueFlag.js';
import { formatStats, readStats, statsKey, track } from '../lib/catalogueStats.js';
import type { ListPhoto } from '../services/geminiBrain.js';

const mk = () => {
  const m = new Map<string, string>();
  const hashes = new Map<string, Record<string, string>>();
  const kv: ReviewKV = {
    set: async (k: string, v: string) => { m.set(k, v); }, get: async (k: string) => m.get(k) ?? null, getdel: async (k: string) => { const v = m.get(k) ?? null; m.delete(k); return v; },
    hincrby: async (k: string, f: string, n: number) => { const h = hashes.get(k) ?? {}; h[f] = String((Number(h[f]) || 0) + n); hashes.set(k, h); },
  };
  return { m, kv, hashes };
};
const counted = (k: ReturnType<typeof mk>, event: string) => Object.entries([...k.hashes.values()][0] ?? {}).find(([f]) => f === event)?.[1];
const owner = { phone: '2348000000001', isStaff: false, user: { id: 'u1', full_name: 'Ada' }, business: { id: 'b1', name: 'Ada Shop' } } as never;
const staff = { phone: '2348000000002', isStaff: true, user: { id: 'u2', full_name: 'Ngozi', role: 'staff' }, business: { id: 'b1', name: 'Ada Shop' } } as never;
const txt = (r: { toPayload(): any }) => { const p = r.toPayload(); return p.type === 'interactive' ? p.interactive.body.text : p.text.body; };
const ids = (r: { toPayload(): any }) => (r.toPayload().interactive?.action.buttons ?? []).map((b: any) => b.reply.id as string);
const photo = (rows: ListPhoto['rows'], supplier?: string): ListPhoto => ({ kind: 'products', rows, supplier });
const seed = (name: string, stock: number, cost: number, price: number) => { const r = { id: `p${++store.seq}`, business_id: 'b1', name, name_key: name.toLowerCase(), stock_qty: stock, cost_price_ngn: cost, selling_price_ngn: price, previous_cost_price_ngn: null as number | null }; store.products.push(r); return r; };
const find = (n: string) => store.products.find((p) => p.name_key === n.toLowerCase());
/** Open a review and return the Confirm button id's token. */
async function open(rows: ListPhoto['rows'], supplier?: string, a: never = owner) {
  const k = mk();
  const r = (await proposeCatalogueReview(a, k.kv, photo(rows, supplier)))!;
  const tk = /ACTOK:(\w+)/.exec(JSON.stringify(r.followUps[0]!.toPayload())) ?.[1] ?? /ACTNO:(\w+)/.exec(JSON.stringify(r.followUps[0]!.toPayload()))![1]!;
  return { ...k, r, tk };
}
const say = async (k: ReturnType<typeof mk>, t: string, a: never = owner) => { const r = await catalogueEditReply(a, k.kv, t); return r ? txt(r) : null; };

beforeEach(() => { store.customers = []; store.products = []; store.seq = 0; store.failUpdate = false; store.throwUpdate = false; store.keep.clear(); store.onInsert = null; });

describe('opening a review', () => {
  it('saves nothing, shows every line, and sends the Save/Cancel buttons as a second short message', async () => {
    seed('Lace', 10, 9000, 25000);
    const o = await open([{ name: 'Soap', price: '500', quantity: '30' }, { name: 'Lace', price: '28,000', quantity: '99' }], 'Mama Ngozi Wholesale');
    expect(txt(o.r)).toMatch(/I read 2 products/); expect(txt(o.r)).toMatch(/Soap/); expect(txt(o.r)).toMatch(/₦25,000 → ₦28,000/);
    expect(txt(o.r)).toMatch(/Supplier on the page: Mama Ngozi Wholesale/);
    expect(ids(o.r.followUps[0]!)).toEqual([`ACTOK:${o.tk}`, `ACTNO:${o.tk}`]);
    expect(store.products).toHaveLength(1);                                       // nothing saved
    expect(JSON.stringify(store)).not.toMatch(/Wholesale/);                        // never written to the database
    await confirmAction(owner, o.kv, o.tk);
    expect(JSON.stringify(store)).not.toMatch(/Wholesale/);                        // not after saving either
    expect(JSON.stringify([...o.m.values()])).not.toMatch(/Wholesale/);            // and nothing is left in the temporary review once it is saved
    expect(find('lace')).toMatchObject({ stock_qty: 10, selling_price_ngn: 25000 });
  });
  it('returns null when no line has a readable name (the caller gives the photo reading back)', async () => {
    const k = mk();
    expect(await proposeCatalogueReview(owner, k.kv, photo([{ name: '12' }, { name: '' }]))).toBeNull();
  });
  it('staff cannot open a review (owner only) and nothing is read or stored', async () => {
    const k = mk();
    const r = (await proposeCatalogueReview(staff, k.kv, photo([{ name: 'Soap', price: '500' }])))!;
    expect(txt(r)).toMatch(/owner/i); expect(k.m.size).toBe(0);
  });
  it('a newer photo replaces the older review: the old Confirm button stops working', async () => {
    const a = await open([{ name: 'Soap', price: '500' }]);
    const r2 = (await proposeCatalogueReview(owner, a.kv, photo([{ name: 'Rice', price: '900' }])))!;
    expect(r2).toBeTruthy();
    expect(txt(await confirmAction(owner, a.kv, a.tk))).toMatch(/expired or was already handled/);
    expect(store.products).toHaveLength(0);
  });
});

describe('Confirm: catalogue protection', () => {
  it('ADDING NEW PRODUCTS NEVER ALTERS EXISTING STOCK, and an existing product with a different price is untouched without APPLY', async () => {
    seed('Lace', 10, 9000, 25000);
    const o = await open([{ name: 'Soap', price: '500', cost: '300', quantity: '30' }, { name: 'Lace', price: '28000', cost: '12000', quantity: '99' }]);
    const r = await confirmAction(owner, o.kv, o.tk);
    expect(txt(r)).toMatch(/1 new product added/); expect(txt(r)).toMatch(/Stock of products already on your list was not changed/);
    expect(find('soap')).toMatchObject({ stock_qty: 30, cost_price_ngn: 300, selling_price_ngn: 500 });
    expect(find('lace')).toMatchObject({ stock_qty: 10, cost_price_ngn: 9000, selling_price_ngn: 25000 });
    expect(find('lace')!.previous_cost_price_ngn).toBeNull();
  });
  it('APPLY changes only the price, only that row; stock and cost stay; Undo puts it back', async () => {
    seed('Lace', 10, 9000, 25000); seed('Hair', 5, 20000, 40000);
    const o = await open([{ name: 'Lace', price: '28000', cost: '12000', quantity: '99' }, { name: 'Hair', price: '41000' }]);
    expect(await say(o, 'APPLY 1 price')).toMatch(/Line 1 \(Lace\) will change: price ₦25,000 → ₦28,000/);
    const r = await confirmAction(owner, o.kv, o.tk);
    expect(txt(r)).toMatch(/1 price\/cost updated/);
    expect(find('lace')).toMatchObject({ stock_qty: 10, cost_price_ngn: 9000, selling_price_ngn: 28000 });
    expect(find('hair')).toMatchObject({ stock_qty: 5, cost_price_ngn: 20000, selling_price_ngn: 40000 });   // not applied
    const undo = ids(r).find((i: string) => i.startsWith('ACTUNDO:'))!.split(':')[1]!;
    expect(txt(await undoAction(owner, o.kv, undo))).toMatch(/back as they were/);
    expect(find('lace')).toMatchObject({ stock_qty: 10, cost_price_ngn: 9000, selling_price_ngn: 25000 });
  });
  it('an approved cost change remembers the old cost as the previous cost, and Undo restores it', async () => {
    seed('Lace', 10, 9000, 25000);
    const o = await open([{ name: 'Lace', cost: '10000' }]);
    await say(o, 'APPLY 1');
    const r = await confirmAction(owner, o.kv, o.tk);
    expect(find('lace')).toMatchObject({ cost_price_ngn: 10000, previous_cost_price_ngn: 9000, stock_qty: 10 });
    await undoAction(owner, o.kv, ids(r).find((i: string) => i.startsWith('ACTUNDO:'))!.split(':')[1]!);
    expect(find('lace')).toMatchObject({ cost_price_ngn: 9000, previous_cost_price_ngn: null });
  });
  it('a held line is NOT saved until the owner checks it; FIX and OK release it; REMOVE drops it', async () => {
    const o = await open([{ name: 'Gold chain', price: '5', cost: '3' }, { name: 'Wig', price: '30000', unclear: true }, { name: 'Soap', price: '500' }]);
    await confirmAction(owner, o.kv, o.tk);
    expect(store.products.map((p) => p.name)).toEqual(['Soap']);                  // only the clean line

    store.products = [];
    const o2 = await open([{ name: 'Gold chain', price: '5', cost: '3' }, { name: 'Wig', price: '30000', unclear: true }, { name: 'Soap', price: '500' }]);
    await say(o2, 'FIX 1 price 5000'); await say(o2, 'FIX 1 cost 3000'); await say(o2, 'OK 2'); await say(o2, 'REMOVE 3');
    await confirmAction(owner, o2.kv, o2.tk);
    expect(store.products.map((p) => p.name).sort()).toEqual(['Gold chain', 'Wig']);
    expect(find('gold chain')).toMatchObject({ selling_price_ngn: 5000, cost_price_ngn: 3000 });
  });
  it('a look-alike name is held: SAME treats it as the product already on the list (stock untouched), NEW adds it', async () => {
    seed('Ankara fabric', 7, 1000, 2000);
    const a = await open([{ name: 'Ankara', price: '2500', quantity: '50' }]);
    await confirmAction(owner, a.kv, a.tk);
    expect(store.products).toHaveLength(1);                                       // held: not added
    const b = await open([{ name: 'Ankara', price: '2500', quantity: '50' }]);
    await say(b, 'NEW 1'); await confirmAction(owner, b.kv, b.tk);
    expect(store.products.map((p) => p.name).sort()).toEqual(['Ankara', 'Ankara fabric']);
    expect(find('ankara fabric')!.stock_qty).toBe(7);
    const c = await open([{ name: 'Ankara fabrics', price: '2500', quantity: '50' }]);
    await say(c, 'SAME 1'); await say(c, 'APPLY 1'); await confirmAction(owner, c.kv, c.tk);
    expect(find('ankara fabric')).toMatchObject({ stock_qty: 7, selling_price_ngn: 2500 });
  });
  it('the same name twice on a page saves one', async () => {
    const o = await open([{ name: 'Soap', price: '500' }, { name: 'soap', price: '600' }]);
    await confirmAction(owner, o.kv, o.tk);
    expect(store.products).toHaveLength(1); expect(find('soap')!.selling_price_ngn).toBe(500);
  });
  it('STALE DATA: a price the owner changed after the photo is never overwritten', async () => {
    const lace = seed('Lace', 10, 9000, 25000);
    const o = await open([{ name: 'Lace', price: '28000' }]);
    await say(o, 'APPLY 1');
    lace.selling_price_ngn = 26000;                                               // the owner changed it meanwhile
    const r = await confirmAction(owner, o.kv, o.tk);
    expect(find('lace')!.selling_price_ngn).toBe(26000);
    expect(txt(r)).toMatch(/changed after I read your photo/);
  });
  it('STALE DATA: a product with the same name added after the photo is never overwritten and its stock is kept', async () => {
    const o = await open([{ name: 'Soap', price: '500', quantity: '30' }]);
    seed('Soap', 4, 100, 400);
    const r = await confirmAction(owner, o.kv, o.tk);
    expect(find('soap')).toMatchObject({ stock_qty: 4, cost_price_ngn: 100, selling_price_ngn: 400 });
    expect(txt(r)).toMatch(/skipped because that name is already on your list/);
  });
  it('a product deleted after the photo is skipped, not re-created or changed', async () => {
    const lace = seed('Lace', 10, 9000, 25000);
    const o = await open([{ name: 'Lace', price: '28000' }]);
    await say(o, 'APPLY 1');
    store.products = store.products.filter((p) => p !== lace);
    await confirmAction(owner, o.kv, o.tk);
    expect(store.products).toHaveLength(0);
  });
  it('a bulk insert that fails still saves each new product one at a time, and never touches an existing one', async () => {
    seed('Lace', 10, 9000, 25000); store.failBulk = true;
    const o = await open([{ name: 'Soap', price: '500' }, { name: 'Rice', price: '900' }, { name: 'Lace', price: '99999' }]);
    await confirmAction(owner, o.kv, o.tk);
    expect(store.products.map((p) => p.name).sort()).toEqual(['Lace', 'Rice', 'Soap']);
    expect(find('lace')).toMatchObject({ stock_qty: 10, selling_price_ngn: 25000 });
    store.failBulk = false;
  });
  it('Undo removes the products this review added', async () => {
    const o = await open([{ name: 'Soap', price: '500' }, { name: 'Rice', price: '900' }]);
    const r = await confirmAction(owner, o.kv, o.tk);
    expect(store.products).toHaveLength(2);
    await undoAction(owner, o.kv, ids(r).find((i: string) => i.startsWith('ACTUNDO:'))!.split(':')[1]!);
    expect(store.products).toHaveLength(0);
  });
  it('a double tap on Confirm applies once', async () => {
    const o = await open([{ name: 'Soap', price: '500' }]);
    await confirmAction(owner, o.kv, o.tk);
    expect(txt(await confirmAction(owner, o.kv, o.tk))).toMatch(/expired or was already handled/);
    expect(store.products).toHaveLength(1);
  });
  it('Cancel saves nothing and closes the review', async () => {
    const o = await open([{ name: 'Soap', price: '500' }]);
    await cancelAction(owner, o.kv, o.tk);
    expect(store.products).toHaveLength(0);
    expect(await say(o, 'OK 1')).toMatch(/expired/);
  });
  it('another shop cannot confirm this review', async () => {
    const o = await open([{ name: 'Soap', price: '500' }]);
    const other = { ...(owner as object), business: { id: 'b2', name: 'Other' } } as never;
    expect(txt(await confirmAction(other, o.kv, o.tk))).toMatch(/expired/);
    expect(store.products).toHaveLength(0);
  });
  it('staff cannot confirm (owner only)', async () => {
    const o = await open([{ name: 'Soap', price: '500' }]);
    expect(txt(await confirmAction(staff, o.kv, o.tk))).toMatch(/owner/i);
    expect(store.products).toHaveLength(0);
  });
  it('a failed price update is counted as skipped, not reported as done', async () => {
    seed('Lace', 10, 9000, 25000);
    const o = await open([{ name: 'Lace', price: '28000' }]);
    await say(o, 'APPLY 1'); store.failUpdate = true;
    const r = await confirmAction(owner, o.kv, o.tk);
    expect(txt(r)).not.toMatch(/price\/cost updated/); expect(txt(r)).toMatch(/skipped/);
    expect(find('lace')!.selling_price_ngn).toBe(25000);
  });
});

describe('editing while a review is open', () => {
  it('ordinary messages are not taken over, and nothing is intercepted when no review is open', async () => {
    const o = await open([{ name: 'Soap', price: '500' }]);
    expect(await say(o, 'Sold 3 soap 500')).toBeNull();
    expect(await say(mk(), 'REMOVE 1')).toBeNull();
  });
  it('staff typing a review command is not allowed to change an owner\'s review', async () => {
    const o = await open([{ name: 'Soap', price: '500' }]);
    expect(await catalogueEditReply(staff, o.kv, 'REMOVE 1')).toBeNull();      // staff have no review of their own: the words go to the normal router, which refuses them
    await confirmAction(owner, o.kv, o.tk);
    expect(store.products).toHaveLength(1);
  });
  it('each edit answers once, short enough for a button message, with Save and Cancel', async () => {
    const o = await open([{ name: 'Soap', price: '500' }, { name: 'Rice', price: '900' }]);
    const r = (await catalogueEditReply(owner, o.kv, 'FIX 1 price 550'))!;
    expect(txt(r).length).toBeLessThanOrEqual(1024); expect(ids(r)).toEqual([`ACTOK:${o.tk}`, `ACTNO:${o.tk}`]);
    expect(ids((await catalogueEditReply(owner, o.kv, 'REMOVE 1,2'))!)).toEqual([`ACTNO:${o.tk}`]);   // nothing left to save: only Cancel
  });
  it('SHOW sends the whole list again with the buttons after it', async () => {
    const o = await open([{ name: 'Soap', price: '500' }]);
    await say(o, 'FIX 1 price 550');
    const r = (await catalogueEditReply(owner, o.kv, 'show'))!;
    expect(txt(r)).toMatch(/Soap/); expect(txt(r)).toMatch(/₦550/); expect(r.followUps).toHaveLength(1);
  });
  it('an expired review answers "expired" and then stops intercepting', async () => {
    const o = await open([{ name: 'Soap', price: '500' }]);
    o.m.delete(`pending:${(owner as any).phone}:${o.tk}`);
    expect(await say(o, 'OK 1')).toMatch(/expired/);
    expect(await say(o, 'OK 1')).toBeNull();
  });
  it('editing keeps the review alive for another 30 minutes (key still points at it)', async () => {
    const o = await open([{ name: 'Soap', price: '500' }]);
    await say(o, 'FIX 1 price 550');
    expect(o.m.get(REVIEW_KEY((owner as any).phone))).toBe(o.tk);
  });
  it('applyEdit is exported for the pure tests', () => { expect(typeof applyEdit).toBe('function'); });
});

describe('a save that goes wrong half-way', () => {
  it('products already added stay recorded for Undo, the owner is told exactly what happened, and the rest is not saved', async () => {
    seed('Lace', 10, 9000, 25000);
    const o = await open([{ name: 'Soap', price: '500' }, { name: 'Lace', price: '28000' }]);
    await say(o, 'APPLY 2'); store.throwUpdate = true;
    const r = await confirmAction(owner, o.kv, o.tk);
    expect(txt(r)).toMatch(/Something went wrong while saving/); expect(txt(r)).toMatch(/1 new product was added/); expect(txt(r)).toMatch(/rest was NOT saved/);
    expect(find('soap')).toBeTruthy(); expect(find('lace')!.selling_price_ngn).toBe(25000);
    store.throwUpdate = false;
    await undoAction(owner, o.kv, ids(r).find((i: string) => i.startsWith('ACTUNDO:'))!.split(':')[1]!);
    expect(find('soap')).toBeUndefined();                                         // the product added before the failure is removed by Undo
    expect(counted(o, 'save_failed')).toBe('1');
  });
  it('sending the photo again after a failure does not duplicate or overwrite what was already added', async () => {
    const o = await open([{ name: 'Soap', price: '500', quantity: '30' }]);
    await confirmAction(owner, o.kv, o.tk);
    find('soap')!.stock_qty = 12;                                                  // sold some since
    const again = await open([{ name: 'Soap', price: '500', quantity: '30' }]);
    expect(txt(again.r)).toMatch(/on your list/);
    await confirmAction(owner, again.kv, again.tk);
    expect(store.products).toHaveLength(1); expect(find('soap')!.stock_qty).toBe(12);
  });
  it('a crash mid-save leaves a marker: the owner who taps Save again hears "interrupted" with an Undo button, not "expired"', async () => {
    const o = await open([{ name: 'Soap', price: '500' }]);
    o.m.delete(`pending:${(owner as any).phone}:${o.tk}`);                          // the process died after taking the pending record
    o.m.set(`applying:${(owner as any).phone}:${o.tk}`, 'undo123');
    const r = await confirmAction(owner, o.kv, o.tk);
    expect(txt(r)).toMatch(/saving this list, or I was interrupted/); expect(ids(r)).toEqual(['ACTUNDO:undo123']);
    expect(counted(o, 'save_interrupted')).toBe('1');
  });
  it('the code itself leaves the marker while it is saving (seen at the moment of the first insert) and the Undo record already exists', async () => {
    const o = await open([{ name: 'Soap', price: '500' }]);
    let seen: { marker: string | undefined; undo: boolean } | null = null;
    store.onInsert = () => { seen = { marker: o.m.get(`applying:${(owner as any).phone}:${o.tk}`), undo: [...o.m.keys()].some((k) => k.startsWith(`undo:${(owner as any).phone}:`)) }; };
    await confirmAction(owner, o.kv, o.tk);
    expect(seen!.marker).toBeTruthy(); expect(seen!.undo).toBe(true);
  });
  it('after a normal save the marker is gone, so a second tap says expired', async () => {
    const o = await open([{ name: 'Soap', price: '500' }]);
    await confirmAction(owner, o.kv, o.tk);
    expect(o.m.has(`applying:${(owner as any).phone}:${o.tk}`)).toBe(false);
    expect(txt(await confirmAction(owner, o.kv, o.tk))).toMatch(/expired or was already handled/);
  });
});

describe('Undo', () => {
  it('does not overwrite a price the owner changed again after the import', async () => {
    const lace = seed('Lace', 10, 9000, 25000);
    const o = await open([{ name: 'Lace', price: '28000', cost: '12000' }]);
    await say(o, 'APPLY 1');
    const r = await confirmAction(owner, o.kv, o.tk);
    lace.selling_price_ngn = 30000;                                                // the owner raised it again
    const u = await undoAction(owner, o.kv, ids(r).find((i: string) => i.startsWith('ACTUNDO:'))!.split(':')[1]!);
    expect(lace.selling_price_ngn).toBe(30000);                                    // kept
    expect(lace.cost_price_ngn).toBe(9000);                                        // the untouched-since cost is put back
    expect(txt(u)).toMatch(/1 price\/cost was left as it is now/);
    expect(counted(o, 'undo_left_alone')).toBe('1');
  });
  it('a product the import added that has since been used in a sale stays, the rest are removed, and Undo says so', async () => {
    const o = await open([{ name: 'Soap', price: '500' }, { name: 'Rice', price: '900' }]);
    const r = await confirmAction(owner, o.kv, o.tk);
    store.keep.add(find('soap')!.id);                                              // a sale now points at Soap: the database refuses to delete it
    const u = await undoAction(owner, o.kv, ids(r).find((i: string) => i.startsWith('ACTUNDO:'))!.split(':')[1]!);
    expect(find('soap')).toBeTruthy(); expect(find('rice')).toBeUndefined();
    expect(txt(u)).toMatch(/1 new product already used in a sale or video stays on your list/);
    store.keep.clear();
  });
  it('works only once and only for 10 minutes (the Undo record expires)', async () => {
    const o = await open([{ name: 'Soap', price: '500' }]);
    const r = await confirmAction(owner, o.kv, o.tk);
    const tok = ids(r).find((i: string) => i.startsWith('ACTUNDO:'))!.split(':')[1]!;
    await undoAction(owner, o.kv, tok);
    expect(txt(await undoAction(owner, o.kv, tok))).toMatch(/Nothing to undo/);
  });
  it('the Save reply says Undo is the button, and that the typed word UNDO undoes the last sale instead', async () => {
    const o = await open([{ name: 'Soap', price: '500' }]);
    expect(txt(await confirmAction(owner, o.kv, o.tk))).toMatch(/Typing the word UNDO undoes your last sale/);
  });
});

describe('expired reviews and the 40-line limit', () => {
  it('an expired review: edits and Save both say so plainly and change nothing', async () => {
    const o = await open([{ name: 'Soap', price: '500' }]);
    o.m.delete(`pending:${(owner as any).phone}:${o.tk}`);                          // the 30 minutes ran out
    expect(await say(o, 'FIX 1 price 600')).toMatch(/expired.*Nothing more was changed/s);
    expect(txt(await confirmAction(owner, o.kv, o.tk))).toMatch(/expired or was already handled/);
    expect(store.products).toHaveLength(0);
    expect(counted(o, 'expired')).toBe('1');
  });
  it('a page over 40 lines: the first 40 are reviewed, the note tells the owner to save first and photograph only the rest, and the Save reply repeats it', async () => {
    const rows = Array.from({ length: 45 }, (_v, i) => ({ name: `Product ${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`, price: '1000' }));
    const o = await open(rows);
    expect(txt(o.r)).toMatch(/only checked the first 40 lines/); expect(txt(o.r)).toMatch(/Save or cancel this list first/);
    const r = await confirmAction(owner, o.kv, o.tk);
    expect(store.products).toHaveLength(40);
    expect(txt(r)).toMatch(/5 more lines than I check at once/);
    expect(counted(o, 'over_limit')).toBe('1');
  });
  it('a second photo while a review is open replaces it, and says so (the first review was not saved)', async () => {
    const a = await open([{ name: 'Soap', price: '500' }]);
    const r2 = (await proposeCatalogueReview(owner, a.kv, photo([{ name: 'Rice', price: '900' }])))!;
    expect(txt(r2)).toMatch(/earlier list was not saved/);
    expect(counted(a, 'replaced')).toBe('1');
  });
});

describe('controlled release switch and monitoring', () => {
  it('the switch: off by default, "all", or a list of business ids', () => {
    expect(catalogueReviewOn('b1', undefined)).toBe(false); expect(catalogueReviewOn('b1', '')).toBe(false);
    expect(catalogueReviewOn('b1', 'all')).toBe(true); expect(catalogueReviewOn('b1', 'ALL ')).toBe(true);
    expect(catalogueReviewOn('b1', 'b2, b1')).toBe(true); expect(catalogueReviewOn('b1', 'b2;b3')).toBe(false); expect(catalogueReviewOn('b1', 'b10')).toBe(false);
  });
  it('counts the early-warning events, per day and per business, and never records names or prices', async () => {
    seed('Lace', 10, 9000, 25000);
    const o = await open([{ name: 'Soap', price: '500' }, { name: 'Lace', price: '40000' }, { name: 'Gold chain', price: '5', cost: '3' }]);
    await say(o, 'FIX 3 price 5000'); await say(o, 'REMOVE 2');
    await cancelAction(owner, o.kv, o.tk);
    const h = [...o.hashes.values()][0]!;
    expect(h.opened).toBe('1'); expect(h.lines_read).toBe('3'); expect(h.lines_held).toBe('1'); expect(h.lines_big_change).toBe('1');
    expect(h.edit_fix).toBe('1'); expect(h.edit_remove).toBe('1'); expect(h.cancelled).toBe('1'); expect(h['opened|b1']).toBe('1');
    expect(JSON.stringify([...o.hashes])).not.toMatch(/Soap|Lace|Gold|500|40000/);
  });
  it('a monitoring failure never stops an import', async () => {
    const k = mk(); k.kv.hincrby = async () => { throw new Error('redis down'); };
    const r = await proposeCatalogueReview(owner, k.kv, photo([{ name: 'Soap', price: '500' }]));
    expect(txt(r!)).toMatch(/I read 1 product/);
    await expect(track(null, 'opened', 'b1')).resolves.toBeUndefined();
  });
  it('the admin report shows opens, saves, cancels, correction rate and undo rate', async () => {
    const hash: Record<string, string> = { opened: '10', saved: '6', cancelled: '2', lines_read: '100', lines_held: '12', edit_fix: '8', edit_remove: '4', undone: '1', 'opened|b1': '10', 'saved|b1': '6', 'cancelled|b1': '2', 'edit_fix|b1': '8', 'edit_remove|b1': '4', 'undone|b1': '1' };
    const rep = await readStats({ hincrby: async () => 0, hgetall: async (key: string) => (key === statsKey() ? hash : {}) }, 14);
    const text = formatStats(rep, { b1: 'Bareeju Farms' });
    expect(text).toMatch(/opened: 10 · saved: 6 \(60%\) · cancelled: 2 \(20%\)/); expect(text).toMatch(/12% of lines needed a fix or removal/); expect(text).toMatch(/Undo: 1 \(17% of saves\)/);
    expect(text).toMatch(/Bareeju Farms: 10 opened, 6 saved, 2 cancelled, 12 fixes\/removals, 1 undo/);
  });
});

describe('admin report', () => {
  it('CATALOGUE STATS reads the counters and names the businesses', async () => {
    store.businesses = [{ id: 'b1', name: 'Bareeju Farms' }];
    const hash: Record<string, string> = { opened: '3', saved: '2', 'opened|b1': '3', 'saved|b1': '2' };
    const rep = await catalogueStatsReply('2348000000009', { hincrby: async () => 0, hgetall: async (key: string) => (key === statsKey() ? hash : {}) });
    expect(txt(rep)).toMatch(/Reviews opened: 3 · saved: 2/); expect(txt(rep)).toMatch(/Bareeju Farms: 3 opened, 2 saved/);
  });
});
