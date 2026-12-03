import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});

/* A tiny in-memory Supabase: tables of rows, supporting the few query shapes records.ts uses. */
const store = vi.hoisted(() => ({
  customers: [] as Record<string, any>[], products: [] as Record<string, any>[], seq: 0, failBulk: false, log: [] as string[],
}));
vi.mock('../db/supabase.js', () => {
  const table = (name: 'customers' | 'products') => {
    const filters: ((r: any) => boolean)[] = [];
    let op: 'select' | 'update' | 'delete' | 'insert' = 'select'; let patch: any = null;
    const run = () => {
      const rows = store[name].filter((r) => filters.every((f) => f(r)));
      if (op === 'update') rows.forEach((r) => Object.assign(r, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined))));
      if (op === 'delete') store[name] = store[name].filter((r) => !rows.includes(r));
      if (op === 'insert') { store.log.push(`insert ${(patch as any[]).length}`); if (store.failBulk && (patch as any[]).length > 1) return { data: null, error: { code: '23505', message: 'dup' } } as any; const made = (patch as any[]).map((p) => ({ id: `${name[0]}${++store.seq}`, name_key: String(p.name).trim().replace(/\s+/g, ' ').toLowerCase(), outstanding_debt_ngn: 0, debt_since: null, debt_due_date: null, ...p })); store[name].push(...made); return { data: made, error: null }; }
      return { data: rows, error: null };
    };
    const q: any = {
      select: () => q, insert: (rows: any[]) => { op = 'insert'; patch = rows; return q; }, update: (p: any) => { op = 'update'; patch = p; return q; }, delete: () => { op = 'delete'; return q; },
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

import { importFileReply } from '../flows/importFile.js';
import { looksLikeProductTable, money, readProducts } from '../lib/productSheet.js';
import {
  cancelAction, cleanDebts, cleanProducts, confirmAction, normalisePhone, notSupportedReply, owingContext, proposeDebts, proposeProducts, saveCustomerPhone, undoAction, type KV,
} from '../flows/records.js';

const kv = () => {
  const m = new Map<string, string>();
  return { m, kv: { set: async (k: string, v: string) => { m.set(k, v); }, getdel: async (k: string) => { const v = m.get(k) ?? null; m.delete(k); return v; } } satisfies KV };
};
const actor = { phone: '2348000000001', isStaff: false, user: { id: 'u1', full_name: 'Ada' }, business: { id: 'b1', name: 'Ada Shop' } } as never;
const text = (r: { toPayload(): any }) => { const p = r.toPayload(); return p.type === 'interactive' ? p.interactive.body.text : p.text.body; };
const btn = (r: { toPayload(): any }, n: number) => r.toPayload().interactive.action.buttons[n].reply.id as string;

beforeEach(() => { store.customers = []; store.products = []; store.seq = 0; });

const BIZ = 'b1';
const owner = actor;
const staff = { phone: '2348000000002', isStaff: true, user: { id: 'u2' }, business: { id: 'b1', name: 'Ada Shop', staff_can_record_expenses_and_restock: false } } as never;
const file = (csv: string, filename = 'products.csv') => ({ doc: { id: 'm1', filename, mime_type: 'text/csv' }, fetch: async () => ({ data: Buffer.from(csv, 'utf8') }) });
const prod = (name: string, over: Record<string, any> = {}) => ({ id: `x${++store.seq}`, business_id: BIZ, name, name_key: name.toLowerCase(), sku_code: 'UNB-AAA', stock_qty: 0, cost_price_ngn: 0, selling_price_ngn: 0, ...over });
const tokenOf = (r: { toPayload(): any }) => /ACTOK:(\w+)/.exec(JSON.stringify(r.toPayload()))![1]!;
const bodyOf = (r: { toPayload(): any }) => JSON.stringify(r.toPayload());

describe('reading a product sheet', () => {
  it('prices written the way people write them', () => {
    expect([money('₦15,000'), money('15000'), money('15k'), money('NGN 15,000.50'), money('1.5m'), money('N2500'), money('free'), money('')]).toEqual([15000, 15000, 15000, 15000.5, 1500000, 2500, null, null]);
  });
  it('headers in many spellings, any order; quantity with a unit; a cell that is not a number is counted, not guessed', () => {
    for (const head of ['Product,Selling Price,Cost Price,Qty', 'Item Name,Price,Buying Price,Stock', 'Name,SP,CP,Quantity', 'Description,Retail,Cost,In Stock']) {
      const r = readProducts([head.split(','), ['Rice 50kg', '45,000', '38000', '20 bags'], ['Beans', 'ask', '', '']]);
      expect(r.items[0], head).toEqual({ name: 'Rice 50kg', selling_price_ngn: 45000, cost_price_ngn: 38000, quantity: 20 });
      expect(r.unreadable, head).toBe(1);
    }
  });
  it('tells a product list from a customer list', () => {
    expect(looksLikeProductTable([['Name', 'Price', 'Qty']])).toBe(true);
    expect(looksLikeProductTable([['Name', 'Phone']])).toBe(false);
    expect(looksLikeProductTable([['Customer', 'Phone', 'Balance']])).toBe(false);
    expect(looksLikeProductTable([['Ada Obi', '0803']])).toBe(false);
  });
  it('rows with no name are skipped and counted; cost above price is counted', () => {
    const r = readProducts([['Product', 'Price', 'Cost'], ['', '5', '2'], ['Rice', '100', '150']]);
    expect(r.noName).toBe(1); expect(r.costAbovePrice).toBe(1);
  });
});

describe('sending a product file to the bot', () => {
  it('preview first: counts, what would be REPLACED, a sample; nothing saved until Confirm', async () => {
    store.products = [prod('Rice 50kg', { stock_qty: 5, cost_price_ngn: 30000, selling_price_ngn: 40000 }), prod('Beans', { stock_qty: 9, selling_price_ngn: 2000 })];
    const f = file('Product,Price,Cost,Qty\nRice 50kg,45000,38000,20\nBeans,2000,,9\nOil,5000,4000,12\nSalt,500,300,100\n');
    const b = bodyOf(await importFileReply(owner, kv().kv, f.doc, f.fetch));
    expect(b).toMatch(/I read 4 products from products\.csv/); expect(b).toMatch(/2 new/); expect(b).toMatch(/2 already on your list: \*1 would change\*/); expect(b).toMatch(/REPLACES/);
    expect(b).toMatch(/Rice 50kg ₦45,000 \(20 in stock\)/); expect(b).toMatch(/not counted as a sale or a purchase/);
    expect(store.products).toHaveLength(2); expect(store.products[0].stock_qty).toBe(5);
  });
  it('Confirm adds the new products with their own codes, updates only the numbers given, and Undo puts every number back', async () => {
    store.products = [prod('Rice 50kg', { stock_qty: 5, cost_price_ngn: 30000, selling_price_ngn: 40000 })];
    const k = kv(); const f = file('Product,Price,Qty\nRice 50kg,45000,\nOil,5000,12\nSalt,500,100\n');
    const done = bodyOf(await confirmAction(owner, k.kv, tokenOf(await importFileReply(owner, k.kv, f.doc, f.fetch))));
    expect(done).toMatch(/Updated 3 products: Rice 50kg, Oil, Salt/);
    const rice = store.products.find((p) => p.name === 'Rice 50kg'), oil = store.products.find((p) => p.name === 'Oil')!, salt = store.products.find((p) => p.name === 'Salt')!;
    expect(rice.selling_price_ngn).toBe(45000); expect(rice.stock_qty).toBe(5); expect(rice.cost_price_ngn).toBe(30000);      // only the price was in the file
    expect(oil.stock_qty).toBe(12); expect(oil.selling_price_ngn).toBe(5000); expect(oil.cost_price_ngn).toBe(0);
    expect(oil.sku_code).toMatch(/^UNB-[2-9A-HJKMNP-Z]{3}$/); expect(oil.sku_code).not.toBe(salt.sku_code);
    await undoAction(owner, k.kv, /ACTUNDO:(\w+)/.exec(done)![1]!);
    expect(store.products.map((p) => p.name)).toEqual(['Rice 50kg']); expect(store.products[0].selling_price_ngn).toBe(40000);
  });
  it('a big file goes in chunks of 200, every new product gets its own code', async () => {
    const k = kv(); const f = file('Product,Price,Qty\n' + Array.from({ length: 1000 }, (_v, i) => `Item number ${i},${1000 + i},${i}`).join('\n'));
    store.log = [];
    expect(bodyOf(await confirmAction(owner, k.kv, tokenOf(await importFileReply(owner, k.kv, f.doc, f.fetch))))).toMatch(/1000 new products added/);
    expect(store.products).toHaveLength(1000); expect(store.log.filter((l) => l.startsWith('insert'))).toEqual(Array(5).fill('insert 200'));
    expect(new Set(store.products.map((p) => p.sku_code)).size).toBe(1000);
  });
  it('a clash during the bulk save falls back to one at a time, everyone is saved once', async () => {
    const k = kv(); const f = file('Product,Price\nRice,100\nBeans,200\nOil,300\n');
    const tk = tokenOf(await importFileReply(owner, k.kv, f.doc, f.fetch)); store.failBulk = true;
    await confirmAction(owner, k.kv, tk); store.failBulk = false;
    expect(store.products.map((p) => p.name).sort()).toEqual(['Beans', 'Oil', 'Rice']); expect(store.products.find((p) => p.name === 'Oil').selling_price_ngn).toBe(300);
  });
  it("another shop's products are never touched", async () => {
    store.products = [{ ...prod('Rice'), business_id: 'other', selling_price_ngn: 1 }];
    const k = kv(); const f = file('Product,Price\nRice,100\n');
    await confirmAction(owner, k.kv, tokenOf(await importFileReply(owner, k.kv, f.doc, f.fetch)));
    expect(store.products.find((p) => p.business_id === 'other').selling_price_ngn).toBe(1);
    expect(store.products.filter((p) => p.business_id === BIZ).map((p) => `${p.name}:${p.selling_price_ngn}`)).toEqual(['Rice:100']);      // this shop gets its OWN Rice
  });
  it('a cost above the price is flagged before anything is saved', async () => {
    const b = bodyOf(await importFileReply(owner, kv().kv, ...(() => { const f = file('Product,Price,Cost\nRice,100,150\n'); return [f.doc, f.fetch] as const; })()));
    expect(b).toMatch(/cost more than it sells/);
  });
  it('staff are refused before the file is downloaded; a sheet with no product-name column is explained', async () => {
    let n = 0; const f = file('Product,Price\nRice,100\n');
    expect(bodyOf(await importFileReply(staff, kv().kv, f.doc, async () => { n++; return f.fetch(); }))).toMatch(/owner/i); expect(n).toBe(0);
    const g = file('Price,Qty\n5,6\n'); expect(bodyOf(await importFileReply(owner, kv().kv, g.doc, g.fetch))).toMatch(/column with product names/);
    expect(store.products).toHaveLength(0);
  });
  it('a customer file still goes to customers', async () => {
    const f = file('Name,Phone\nAda,08031234567\n'); expect(bodyOf(await importFileReply(owner, kv().kv, f.doc, f.fetch))).toMatch(/customer/);
  });
});
