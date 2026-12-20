/** Adding customers and products from the web app: the same readers and rules as WhatsApp, owner only, nothing saved by a preview, saved once, and undoable. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
vi.mock('@supabase/supabase-js', async () => { const { mem } = await import('./helpers/memDbSingleton.js'); return { createClient: () => mem }; });
vi.mock('ioredis', () => ({ Redis: class { on() { return this; } } }));
vi.mock('bullmq', () => ({ Queue: class { add = vi.fn(); upsertJobScheduler = vi.fn(); }, Worker: class { on() { return this; } }, DelayedError: class extends Error {} }));

import { mem } from './helpers/memDbSingleton.js';
import { internalImport, type ImportKV } from '../flows/appImport.js';

const KEY = 'k'.repeat(24), B = 'business-one', U = 'user-owner-1';
const store = new Map<string, string>();
const kv: ImportKV = { set: async (k, v) => { store.set(k, v); }, getdel: async (k) => { const v = store.get(k) ?? null; store.delete(k); return v; } };
const call = (body: Record<string, unknown>, key: string | undefined = KEY) => internalImport(key, KEY, { business_id: B, user_id: U, ...body }, kv);
const csv = (text: string) => Buffer.from(text, 'utf8').toString('base64');
let rid = 0; const req = () => `req-${++rid}-abcdefgh`;

beforeEach(() => {
  mem.reset(); store.clear();
  mem.tables.business_users = [{ id: U, business_id: B, phone_number: '2348031234567', role: 'owner', is_active: true, businesses: { id: B, name: 'Mama Tunde', owner_phone: '2348031234567', subscription_tier: 'starter_5k' } }];
  mem.tables.customers = []; mem.tables.products = [];
});
const customers = () => mem.tables.customers ?? [];
const products = () => mem.tables.products ?? [];

describe('who may do it', () => {
  it('needs the shared key, a well-formed body, and the owner', async () => {
    expect((await call({ action: 'preview', kind: 'customers', rows: [{ name: 'Femi' }] }, 'wrong'.padEnd(24, 'x'))).status).toBe(401);
    expect((await internalImport(KEY, undefined, {}, kv)).status).toBe(401);
    expect((await call({ action: 'nope' })).status).toBe(400);
    expect((await call({ action: 'preview', kind: 'customers', rows: [{ name: 'Femi' }], business_id: 'someone-else' })).status).toBe(403);
    mem.tables.business_users![0]!.role = 'staff';
    expect((await call({ action: 'commit', request_id: req(), kind: 'customers', rows: [{ name: 'Femi Ade' }] })).status).toBe(403);
    expect(customers()).toHaveLength(0);
  });
});

describe('customers', () => {
  it('a preview counts new and existing and saves NOTHING', async () => {
    mem.tables.customers = [{ id: 'c1', business_id: B, name: 'Femi Ade', name_key: 'femi ade', phone_number: null }];
    const r = await call({ action: 'preview', kind: 'customers', rows: [{ name: 'Femi Ade', phone: '08031234567' }, { name: 'Kalu Obi' }, { name: 'x' }] });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, kind: 'customers', total: 2, fresh: 1, existing: 1, changes: 1, withPhone: 1 });
    expect(customers()).toHaveLength(1);
  });
  it('saving adds the new ones, never duplicates or renames the old ones, fills in a phone number, and says so', async () => {
    mem.tables.customers = [{ id: 'c1', business_id: B, name: 'Femi Ade', name_key: 'femi ade', phone_number: null }];
    const r = await call({ action: 'commit', request_id: req(), kind: 'customers', rows: [{ name: 'femi  ade', phone: '0803 123 4567' }, { name: 'Kalu Obi', phone: '08051234567' }] });
    expect(r.body).toMatchObject({ ok: true, saved: true, created: 1, existing: 1, phones: 1 });
    expect(customers()).toHaveLength(2);
    expect(customers().find((c) => c.id === 'c1')).toMatchObject({ name: 'Femi Ade', phone_number: '2348031234567' });
  });
  it('the same tap twice (same request) saves once', async () => {
    const id = req(), body = { action: 'commit', request_id: id, kind: 'customers', rows: [{ name: 'Kalu Obi' }] };
    await call(body); const again = await call(body);
    expect(again.body).toMatchObject({ already: true }); expect(customers()).toHaveLength(1);
  });
  it('Undo removes the ones just added, once, and a second Undo says nothing is left to undo', async () => {
    const saved = (await call({ action: 'commit', request_id: req(), kind: 'customers', rows: [{ name: 'Kalu Obi' }, { name: 'Ada Eze' }] })).body as { undo_token: string };
    expect(customers()).toHaveLength(2);
    expect((await call({ action: 'undo', undo_token: saved.undo_token })).body).toMatchObject({ ok: true, undone: true });
    expect(customers()).toHaveLength(0);
    expect((await call({ action: 'undo', undo_token: saved.undo_token })).status).toBe(409);
  });
  it('another shop\'s undo token does nothing to this shop (the token is tied to the owner\'s phone)', async () => {
    const saved = (await call({ action: 'commit', request_id: req(), kind: 'customers', rows: [{ name: 'Kalu Obi' }] })).body as { undo_token: string };
    mem.tables.business_users![0]!.phone_number = '2348099999999';
    expect((await call({ action: 'undo', undo_token: saved.undo_token })).status).toBe(409);
    expect(customers()).toHaveLength(1);
  });
});

describe('products', () => {
  it('a preview warns that existing numbers would be REPLACED, and when cost is above price', async () => {
    mem.tables.products = [{ id: 'p1', business_id: B, name: 'Lace', name_key: 'lace', stock_qty: 5, cost_price_ngn: 10000, selling_price_ngn: 15000 }];
    const r = (await call({ action: 'preview', kind: 'products', rows: [{ name: 'Lace', price: 20000 }, { name: 'Honey', price: 5000, cost: 9000, quantity: 3 }] })).body as { warnings: string[]; fresh: number; changes: number };
    expect(r.fresh).toBe(1); expect(r.changes).toBe(1);
    expect(r.warnings.join(' ')).toMatch(/REPLACES/); expect(r.warnings.join(' ')).toMatch(/more than it sells/);
    expect(products()).toHaveLength(1); expect(products()[0]!.selling_price_ngn).toBe(15000);
  });
  it('saving adds new products with a code, sets only the numbers given on old ones, and Undo puts the old numbers back', async () => {
    mem.tables.products = [{ id: 'p1', business_id: B, name: 'Lace', name_key: 'lace', stock_qty: 5, cost_price_ngn: 10000, selling_price_ngn: 15000 }];
    const r = (await call({ action: 'commit', request_id: req(), kind: 'products', rows: [{ name: 'Lace', price: 20000 }, { name: 'Honey', price: 5000, cost: 3000, quantity: 12 }] })).body as { created: number; updated: number; undo_token: string };
    expect(r).toMatchObject({ created: 1, updated: 1 });
    expect(products().find((p) => p.id === 'p1')).toMatchObject({ selling_price_ngn: 20000, cost_price_ngn: 10000, stock_qty: 5 });
    expect(products().find((p) => p.name === 'Honey')).toMatchObject({ selling_price_ngn: 5000, cost_price_ngn: 3000, stock_qty: 12 });
    expect(String(products().find((p) => p.name === 'Honey')!.sku_code)).toMatch(/^UNB-/);
    await call({ action: 'undo', undo_token: r.undo_token });
    expect(products()).toHaveLength(1); expect(products()[0]).toMatchObject({ selling_price_ngn: 15000, cost_price_ngn: 10000, stock_qty: 5 });
  });
  it('a product line with no price, cost or stock is left out', async () => {
    expect((await call({ action: 'preview', kind: 'products', rows: [{ name: 'Honey' }] })).status).toBe(409);
  });
});

describe('files', () => {
  it('a customer CSV is read like WhatsApp reads it', async () => {
    const r = (await call({ action: 'preview_file', filename: 'c.csv', data_base64: csv('Name,Phone\nFemi Ade,08031234567\nKalu Obi,\n,0805\n') })).body as { kind: string; total: number; skipped: number };
    expect(r).toMatchObject({ ok: true, kind: 'customers', total: 2 }); expect(r.skipped).toBe(1);
  });
  it('a product CSV (Product, Price, Cost, Quantity) is read as products', async () => {
    const r = (await call({ action: 'preview_file', filename: 'p.csv', data_base64: csv('Product,Price,Cost,Quantity\nLace,15000,10000,5\nHoney,5k,3k,12\n') })).body as { kind: string; total: number; withCost: number };
    expect(r).toMatchObject({ kind: 'products', total: 2, withCost: 2 });
  });
  it('an unreadable, empty or oversize file gets a plain refusal, and nothing is saved', async () => {
    expect((await call({ action: 'preview_file', filename: 'x.csv', data_base64: '' })).status).toBe(409);
    expect((await call({ action: 'preview_file', filename: 'x.csv', data_base64: Buffer.alloc(2 * 1024 * 1024 + 10, 65).toString('base64') })).body).toMatchObject({ ok: false, code: 'too_big' });
    expect((await call({ action: 'preview_file', filename: 'x.xls', data_base64: Buffer.from([0xd0, 0xcf, 1, 2]).toString('base64') })).body).toMatchObject({ ok: false });
    expect(customers()).toHaveLength(0);
  });
});
