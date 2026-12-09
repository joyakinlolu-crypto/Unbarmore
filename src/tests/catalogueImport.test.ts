import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});

/* A tiny in-memory Supabase: tables of rows, supporting the few query shapes records.ts uses. */
const store = vi.hoisted(() => ({
  customers: [] as Record<string, any>[], products: [] as Record<string, any>[], seq: 0, failBulk: false, log: [] as string[], failUpdate: false,
}));
vi.mock('../db/supabase.js', () => {
  const table = (name: 'customers' | 'products') => {
    const filters: ((r: any) => boolean)[] = [];
    let op: 'select' | 'update' | 'delete' | 'insert' = 'select'; let patch: any = null;
    const run = () => {
      const rows = store[name].filter((r) => filters.every((f) => f(r)));
      if (op === 'update' && store.failUpdate) return { data: null, error: { message: 'boom' } } as any;
      if (op === 'update') rows.forEach((r) => Object.assign(r, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined))));
      if (op === 'delete') store[name] = store[name].filter((r) => !rows.includes(r));
      if (op === 'insert') { store.log.push(`insert ${[patch].flat().length}`); if (store.failBulk && [patch].flat().length > 1) return { data: null, error: { code: '23505', message: 'dup' } } as any; const made = [patch].flat().map((p) => ({ id: `${name[0]}${++store.seq}`, name_key: String(p.name).trim().replace(/\s+/g, ' ').toLowerCase(), outstanding_debt_ngn: 0, debt_since: null, debt_due_date: null, ...p })); store[name].push(...made); return { data: made, error: null }; }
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
import { catalogueEditReply, proposeCatalogueReview, REVIEW_KEY, type ReviewKV } from '../flows/catalogueImport.js';
import { cancelAction, confirmAction, undoAction } from '../flows/records.js';
import type { ListPhoto } from '../services/geminiBrain.js';

const mk = () => {
  const m = new Map<string, string>();
  const kv: ReviewKV = { set: async (k: string, v: string) => { m.set(k, v); }, get: async (k: string) => m.get(k) ?? null, getdel: async (k: string) => { const v = m.get(k) ?? null; m.delete(k); return v; } };
  return { m, kv };
};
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

beforeEach(() => { store.customers = []; store.products = []; store.seq = 0; store.failUpdate = false; });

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
