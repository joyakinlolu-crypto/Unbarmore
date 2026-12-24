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

import { coverageWarning, unaccountedAmounts, unaccountedPhones, amountsIn } from '../lib/priceListCoverage.js';
import { formatGuardStats, guardKey, readGuardStats, trackGuard } from '../lib/aiGuardStats.js';
import { proposeClients, proposeDebts, proposeProducts, type KV } from '../flows/records.js';

const kv = () => {
  const m = new Map<string, string>(); const hashes = new Map<string, Record<string, string>>();
  const k: KV & { hincrby(key: string, f: string, n: number): Promise<void> } = {
    set: async (a: string, v: string) => { m.set(a, v); }, getdel: async (a: string) => { const v = m.get(a) ?? null; m.delete(a); return v; },
    hincrby: async (key: string, f: string, n: number) => { const h = hashes.get(key) ?? {}; h[f] = String((Number(h[f]) || 0) + n); hashes.set(key, h); },
  };
  return { m, k, hashes };
};
const owner = { phone: '2348000000001', isStaff: false, user: { id: 'u1' }, business: { id: 'b1', name: 'Ada Shop' } } as never;
const text = (r: { toPayload(): any }) => { const p = r.toPayload(); return p.type === 'interactive' ? p.interactive.body.text : p.text.body; };
beforeEach(() => { store.customers = []; store.products = []; store.seq = 0; });

describe('which numbers are money (so a phone number or a year is never "missing money")', () => {
  const v = (l: string) => amountsIn(l).map((a) => a.value);
  it('phone numbers, years beside a month, dates and small counts are not money', () => {
    expect(v('Femi 08031234567 owes 14k')).toEqual([14000]); expect(v('+2348031234567 paid 5k')).toEqual([5000]);
    expect(v('Sold lace 50k on 12 March 2026')).toEqual([50000]); expect(v('sold 2 lace 28/11 50k')).toEqual([50000]);
    expect(v('Rice 2000')).toEqual([2000]);                                              // 2000 on its own IS a price
  });
});
describe('the general net', () => {
  it('names an amount in the message that no entry has; says nothing when all are there; ignores single-amount messages', () => {
    const u = unaccountedAmounts('Sold 2 lace 50k, bought fuel 5k, paid rent 200k', [50000, 5000]);
    expect(u.flatMap((x) => x.missing)).toEqual([200000]);
    expect(unaccountedAmounts('Sold 2 lace 50k, bought fuel 5k', [50000, 5000])).toEqual([]);
    expect(unaccountedAmounts('Sold lace 50k', [])).toEqual([]);                          // one amount: nothing can be missing unseen
  });
  it('the warning is plain, names the amounts, and says what to do', () => {
    const w = coverageWarning(unaccountedAmounts('a 50k, b 5k, c 200k, d 300k', [50000]), 'entries')[0]!;
    expect(w).toMatch(/⚠️ \*Check this:\* ₦5,000, ₦200,000, ₦300,000 were in your message but are NOT in the entries below/); expect(w).toMatch(/tap Cancel and send them again/);
  });
  it('phone numbers written in the message but not saved are found, however they are written', () => {
    expect(unaccountedPhones('Femi 08031234567, Kalu +234 805 123 4567', ['2348031234567'])).toEqual(['2348051234567']);
    expect(unaccountedPhones('Femi 0803 123 4567', ['08031234567'])).toEqual([]);
  });
});

// DRILL: RECORD_DEBTS
describe('drill: the AI drops a debt from a list (RECORD_DEBTS)', () => {
  const MSG = 'Femi owes me 14k, Kalu 28k, Mama Tunde 9k';
  it('the card says the amount that was left out', async () => {
    const t = text(await proposeDebts(owner, kv().k, [{ customer_name: 'Femi', amount_ngn: 14000 }, { customer_name: 'Kalu', amount_ngn: 28000 }], { sourceText: MSG }));
    expect(t).toMatch(/Check this:\* ₦9,000 was in your message but is NOT in the list below/);
  });
  it('a complete read has no warning, and callers without source text are unchanged', async () => {
    const full = [{ customer_name: 'Femi', amount_ngn: 14000 }, { customer_name: 'Kalu', amount_ngn: 28000 }, { customer_name: 'Mama Tunde', amount_ngn: 9000 }];
    expect(text(await proposeDebts(owner, kv().k, full, { sourceText: MSG }))).not.toMatch(/Check this/);
    expect(text(await proposeDebts(owner, kv().k, full.slice(0, 1)))).not.toMatch(/Check this/);
  });
});

// DRILL: RECORD_CLIENTS
describe('drill: the AI drops a customer or a phone number (RECORD_CLIENTS)', () => {
  const MSG = 'add my customers: Femi 08031234567, Kalu 08051234567, Ngozi 08099998888';
  it('names the phone number that was not saved', async () => {
    const t = text(await proposeClients(owner, kv().k, [{ name: 'Femi', phone: '08031234567' }, { name: 'Kalu', phone: '08051234567' }], { sourceText: MSG }));
    expect(t).toMatch(/1 phone number was in your message but is NOT saved below \(08099998888\)/);
  });
  it('a name saved without its number is also caught', async () => {
    const t = text(await proposeClients(owner, kv().k, [{ name: 'Femi' }, { name: 'Kalu', phone: '08051234567' }], { sourceText: MSG }));
    expect(t).toMatch(/2 phone numbers were in your message but are NOT saved/);
  });
  it('a complete read has no warning', async () => {
    const full = [{ name: 'Femi', phone: '08031234567' }, { name: 'Kalu', phone: '08051234567' }, { name: 'Ngozi', phone: '08099998888' }];
    expect(text(await proposeClients(owner, kv().k, full, { sourceText: MSG }))).not.toMatch(/Check this/);
  });
});

// DRILL: SET_PRODUCTS
describe('drill: the AI drops a product line (SET_PRODUCTS)', () => {
  it('names the lines that were not read', async () => {
    const t = text(await proposeProducts(owner, kv().k, [{ name: 'Lace', selling_price_ngn: 15000, cost_price_ngn: 9000 }], { sourceText: 'Lace sells 15k cost 9k\nAnkara sells 8k cost 5k\nGele sells 6k cost 3k' }));
    expect(t).toMatch(/I did NOT read 2 of your lines/);
  });
});

describe('the counters: how often the AI drops something', () => {
  it('count checked and warned per kind, per business, with no message content', async () => {
    const k = kv();
    await proposeDebts(owner, k.k, [{ customer_name: 'Femi', amount_ngn: 14000 }], { sourceText: 'Femi 14k, Kalu 28k' });
    await proposeDebts(owner, k.k, [{ customer_name: 'Femi', amount_ngn: 14000 }, { customer_name: 'Kalu', amount_ngn: 28000 }], { sourceText: 'Femi 14k, Kalu 28k' });
    const h = [...k.hashes.values()][0]!;
    expect(h['RECORD_DEBTS:checked']).toBe('2'); expect(h['RECORD_DEBTS:warned']).toBe('1'); expect(h['RECORD_DEBTS:warned|b1']).toBe('1');
    expect(JSON.stringify(h)).not.toMatch(/Femi|Kalu|14000|28000/);
  });
  it('the admin report shows the rate per kind', async () => {
    const hash = { 'LOG_TRANSACTION:checked': '40', 'LOG_TRANSACTION:warned': '10', 'SET_PRODUCTS:checked': '5', 'SET_PRODUCTS:warned': '1' };
    const s = await readGuardStats({ hincrby: async () => 0, hgetall: async (key: string) => (key === guardKey() ? hash : {}) });
    const out = formatGuardStats(s);
    expect(out).toMatch(/LOG_TRANSACTION: 10 of 40 lists \(25%\)/); expect(out).toMatch(/SET_PRODUCTS: 1 of 5 lists \(20%\)/); expect(out).toMatch(/Above about 15%/);
  });
  it('a counter failure never stops a message', async () => {
    await expect(trackGuard({ hincrby: async () => { throw new Error('redis down'); } }, 'RECORD_DEBTS', true, 'b1')).resolves.toBeUndefined();
    await expect(trackGuard(null, 'RECORD_DEBTS', true, 'b1')).resolves.toBeUndefined();
    const k = kv(); k.k.hincrby = async () => { throw new Error('redis down'); };
    expect(text(await proposeDebts(owner, k.k, [{ customer_name: 'Femi', amount_ngn: 14000 }], { sourceText: 'Femi 14k, Kalu 28k' }))).toMatch(/Check this/);
  });
});

// A line with money and nobody's name is never added to a list of debts or customers (it would be refused at the last step otherwise).
describe('placeholder names in a typed list', () => {
  it('a debt line with a placeholder or field name is left out, the real ones stay, and the card says so', async () => {
    const t = text(await proposeDebts(owner, kv().k, [{ customer_name: 'Femi', amount_ngn: 14000 }, { customer_name: 'clarification_needed', amount_ngn: 50000 }, { customer_name: 'Unknown', amount_ngn: 9000 }]));
    expect(t).toContain('Femi'); expect(t).not.toContain('clarification_needed'); expect(t).not.toContain('Unknown'); expect(t).toContain('2 lines have no name, so they are left out'); expect(t).toContain('Total: ₦14,000');
    expect(text(await proposeDebts(owner, kv().k, [{ customer_name: 'Chike_Obi', amount_ngn: 5000 }]))).toContain('Chike_Obi');                              // a real name with an underscore is kept
  });
  it('a list of only unnamed debts adds nothing and asks for names', async () => {
    const k = kv(); const t = text(await proposeDebts(owner, k.k, [{ customer_name: 'someone', amount_ngn: 20000 }]));
    expect(t).toContain('need a name for each debt'); expect(t).toContain('That line has no name'); expect(k.m.size).toBe(0);
  });
  it('a customer list drops placeholder names too', async () => {
    const { cleanClients, cleanDebts } = await import('../flows/records.js');
    expect(cleanClients([{ name: 'Ada' }, { name: 'clarification_needed' }, { name: 'n/a' }, { name: 'Mama Tunde', phone: '08031234567' }]).map((c) => c.name)).toEqual(['Ada', 'Mama Tunde']);
    expect(cleanDebts([{ customer_name: 'Customer', amount_ngn: 1000 }, { customer_name: 'Ada', amount_ngn: 1000 }]).map((d) => d.name)).toEqual(['Ada']);
  });
});

