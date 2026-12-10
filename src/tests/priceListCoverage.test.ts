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

import { amountsIn, repairCosts, unreadLines, type ListItem } from '../lib/priceListCoverage.js';
import { cleanProducts, confirmAction, proposeProducts, type KV } from '../flows/records.js';

/** The message from the screen recording, word for word, and what the bot read from it: three products, prices only. */
const LIST = `Price list

Per Carton or Park

3 Lit Carton contain 4 pieces is 40k Cost 29k

2 Lit Carton Carton contains 6 pieces is 40k. Cost 29k

1 Lit Carton contains 12 pieces is 40k. Cost 29k

Per One

1Lit is 4k Cost 2,417

2 Lit is 8k Cost 4,833

3 Lit is 12k Cost 7,250`;
const AI_READ = [{ name: 'Premium Palm Oil 3 Litre', selling_price_ngn: 12000 }, { name: 'Premium Palm Oil 2 Litre', selling_price_ngn: 8000 }, { name: 'Premium Palm Oil 1 Litre', selling_price_ngn: 4000 }];

const kv = () => { const m = new Map<string, string>(); return { m, kv: { set: async (k: string, v: string) => { m.set(k, v); }, getdel: async (k: string) => { const v = m.get(k) ?? null; m.delete(k); return v; } } satisfies KV }; };
const owner = { phone: '2348000000001', isStaff: false, user: { id: 'u1' }, business: { id: 'b1', name: 'Ada Shop' } } as never;
const text = (r: { toPayload(): any }) => { const p = r.toPayload(); return p.type === 'interactive' ? p.interactive.body.text : p.text.body; };
const tk = (r: { toPayload(): any }) => /ACTOK:(\w+)/.exec(JSON.stringify(r.toPayload()))![1]!;
beforeEach(() => { store.customers = []; store.products = []; store.seq = 0; });

describe('which numbers on a line are money', () => {
  const v = (l: string) => amountsIn(l).map((a) => a.value);
  it('prices and costs, in the way people write them', () => {
    expect(v('1Lit is 4k Cost 2,417')).toEqual([4000, 2417]);
    expect(v('3 Lit Carton contain 4 pieces is 40k Cost 29k')).toEqual([40000, 29000]);
    expect(v('Lace sells for ₦15,000, cost #9000')).toEqual([15000, 9000]);
    expect(v('Bag 1.5m')).toEqual([1500000]);
  });
  it('sizes and counts are not money', () => { expect(v('Palm oil 500ml bottle 1,200')).toEqual([1200]); expect(v('12 pieces per carton')).toEqual([]); expect(v('3 Lit')).toEqual([]); expect(v('Per One')).toEqual([]); });
  it('knows which amount is the cost', () => { expect(amountsIn('1Lit is 4k Cost 2,417').map((a) => a.labelledCost)).toEqual([false, true]); expect(amountsIn('I bought at 9k, sell 12k').map((a) => a.labelledCost)).toEqual([true, false]); });
});

describe('the recording: nothing is dropped silently', () => {
  it('attaches the three costs the AI left out, because each line says exactly which price it goes with', () => {
    const items = cleanProducts(AI_READ);
    expect(repairCosts(LIST, items)).toEqual([{ name: 'Premium Palm Oil 1 Litre', cost: 2417 }, { name: 'Premium Palm Oil 2 Litre', cost: 4833 }, { name: 'Premium Palm Oil 3 Litre', cost: 7250 }]);
    expect(items.map((i) => i.cost)).toEqual([7250, 4833, 2417]);
  });
  it('then names the three carton lines that were not read, and no heading', () => {
    const items = cleanProducts(AI_READ); repairCosts(LIST, items);
    const u = unreadLines(LIST, items);
    expect(u).toHaveLength(3); expect(u.every((x) => /Carton/.test(x.line))).toBe(true); expect(u[0]!.missing).toEqual([40000, 29000]);
  });
  it('the card the owner sees says it, before the items, and the costs are in the pending list', async () => {
    const k = kv();
    const r = await proposeProducts(owner, k.kv, AI_READ, { sourceText: LIST });
    const t = text(r);
    expect(t).toMatch(/I matched 3 costs from your lines/); expect(t).toMatch(/I did NOT read 3 of your lines.*Nothing from them is saved/s);
    expect(t).toMatch(/3 Lit Carton contain 4 pieces is 40k Cost 29k/); expect(t).toMatch(/Palm oil 3 litre carton: sell 40k, cost 29k/);
    expect(t.indexOf('I did NOT read')).toBeLessThan(t.indexOf('Premium Palm Oil 3 Litre'));
    expect(t).toMatch(/Premium Palm Oil 1 Litre.*cost ₦2,417 · price ₦4,000/s);
    expect(t.length).toBeLessThanOrEqual(1024);                                  // WhatsApp cuts a button message at 1,024 characters
    const pending = JSON.parse([...k.m.values()][0]!); expect(pending.items.map((i: { cost: number }) => i.cost)).toEqual([7250, 4833, 2417]);
  });
  it('Confirm saves the costs, so profit can be worked out', async () => {
    const k = kv(); const r = await proposeProducts(owner, k.kv, AI_READ, { sourceText: LIST });
    await confirmAction(owner, k.kv, tk(r));
    const p = (n: string) => store.products.find((x) => x.name === n)!;
    expect(p('Premium Palm Oil 1 Litre')).toMatchObject({ selling_price_ngn: 4000, cost_price_ngn: 2417 });
    expect(p('Premium Palm Oil 3 Litre')).toMatchObject({ selling_price_ngn: 12000, cost_price_ngn: 7250 });
  });
});

describe('it never guesses and never nags when the AI got everything', () => {
  it('two items at the same price: the cost is NOT attached (it could belong to either)', () => {
    const items: ListItem[] = [{ name: 'A one', price: 4000 }, { name: 'B one', price: 4000 }];
    expect(repairCosts('Rice is 4k cost 2,417', items)).toEqual([]); expect(items.every((i) => i.cost === undefined)).toBe(true);
  });
  it('an item that already has a cost is not changed; a line with no matching price changes nothing', () => {
    const items: ListItem[] = [{ name: 'A', price: 4000, cost: 3000 }];
    expect(repairCosts('Rice is 4k cost 2,417', items)).toEqual([]); expect(items[0]!.cost).toBe(3000);
    expect(repairCosts('Rice is 9k cost 2,417', [{ name: 'A', price: 4000 }])).toEqual([]);
  });
  it('a complete list gets no warning at all', async () => {
    const full = [{ name: 'Lace', selling_price_ngn: 15000, cost_price_ngn: 9000 }, { name: 'Ankara', selling_price_ngn: 8000, cost_price_ngn: 5000 }];
    const t = text(await proposeProducts(owner, kv().kv, full, { sourceText: 'Lace sells 15k cost 9k\nAnkara sells 8k cost 5k' }));
    expect(t).not.toMatch(/did NOT read|matched/);
  });
  it('a one-line message the AI read fully gets no warning; a plain count line is never "unread"', async () => {
    const t = text(await proposeProducts(owner, kv().kv, [{ name: 'Lace', quantity: 50, cost_price_ngn: 15000, selling_price_ngn: 20000 }], { sourceText: 'I have 50 lace, cost 15k, I sell 20k' }));
    expect(t).not.toMatch(/did NOT read/);
  });
  it('callers that give no source text (a photo, the Excel file) behave exactly as before', async () => {
    const t = text(await proposeProducts(owner, kv().kv, AI_READ));
    expect(t).not.toMatch(/did NOT read|matched/); expect(t).toMatch(/Premium Palm Oil 3 Litre/);
  });
  it('more than three unread lines are counted, not all listed', () => {
    const lines = Array.from({ length: 6 }, (_v, i) => `Item ${i} is 5${i}k cost 3${i}k`).join('\n');
    expect(unreadLines(lines, [])).toHaveLength(6);
  });
});
