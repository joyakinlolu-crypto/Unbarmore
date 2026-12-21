/** The staff product and customer lists: what they show, and what they never even read from the database. */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const st = vi.hoisted(() => ({ session: null as null | Record<string, unknown>, reads: [] as { table: string; cols: string; filters: Record<string, unknown>; like?: string }[], products: [] as Record<string, unknown>[], customers: [] as Record<string, unknown>[] }));
vi.mock('@/lib/auth', () => ({ requireStaffSession: async () => st.session, getAnySession: async () => st.session, requireSession: async () => st.session }));
vi.mock('@/lib/botApi', () => ({ botConfigured: () => true }));
vi.mock('@/lib/whatsapp', () => ({ botNumber: () => '2348000000000' }));
vi.mock('@/components/AutoRefresh', () => ({ default: () => null }));
vi.mock('next/link', () => ({ default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => <a href={href} {...r}>{children}</a> }));
vi.mock('@/lib/supabase', () => ({
  db: { from: (table: string) => {
    const rec = { table, cols: '', filters: {} as Record<string, unknown>, like: undefined as string | undefined };
    const rows = () => (table === 'products' ? st.products : table === 'customers' ? st.customers : []).filter((r) => Object.entries(rec.filters).every(([k, v]) => r[k] === v));
    const c: any = {
      select: (cols: string) => { rec.cols = cols; st.reads.push(rec); return c; }, eq: (k: string, v: unknown) => { rec.filters[k] = v; return c; }, order: () => c,
      ilike: (_k: string, v: string) => { rec.like = v; return c; }, gte: () => c, maybeSingle: () => Promise.resolve({ data: { full_name: 'Ngozi Eze' } }),
      limit: () => c,
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve({ data: rows().map((r) => Object.fromEntries(rec.cols.split(',').map((k) => [k.trim(), r[k.trim()]]))) }).then(res, rej),
    };
    return c;
  } },
}));

import StaffProducts from '@/app/staff/products/page';
import StaffCustomers from '@/app/staff/customers/page';
import StaffHome from '@/app/staff/page';

const session = (biz: Record<string, unknown> = {}) => ({ sub: 'staff-1', business_id: 'b1', role: 'staff', business: { id: 'b1', name: 'Mama Tunde', ...biz } });
const props = (q?: string) => ({ searchParams: Promise.resolve(q ? { q } : {}) });
beforeEach(() => {
  st.reads.length = 0; st.session = session();
  st.products = [
    { business_id: 'b1', name: 'Lace', selling_price_ngn: 50000, stock_qty: 12, cost_price_ngn: 30000, previous_cost_price_ngn: 28000, sku_code: 'UNB-ABC' },
    { business_id: 'b1', name: 'Gele', selling_price_ngn: 5000, stock_qty: 0, cost_price_ngn: 2000 }, { business_id: 'b1', name: 'Honey', selling_price_ngn: 4000, stock_qty: 2, cost_price_ngn: 2500 },
    { business_id: 'other', name: 'Not Yours', selling_price_ngn: 1, stock_qty: 1, cost_price_ngn: 1 },
  ];
  st.customers = [
    { business_id: 'b1', name: 'Femi Ade', phone_number: '2348031234567', total_spent_ngn: 900000, outstanding_debt_ngn: 70000 }, { business_id: 'b1', name: 'Kalu Obi', phone_number: null, total_spent_ngn: 0, outstanding_debt_ngn: 0 },
    { business_id: 'other', name: 'Other Shop Customer', phone_number: null, total_spent_ngn: 0, outstanding_debt_ngn: 0 },
  ];
});

describe('the staff product list', () => {
  it('shows name, price and stock (out of stock and running low flagged), only this shop\'s products', async () => {
    const h = renderToStaticMarkup(await StaffProducts(props()));
    for (const w of ['Lace', '₦50,000', '12 in stock', 'Gele', 'Out of stock', 'Honey', '2 in stock · running low']) expect(h).toContain(w);
    expect(h).not.toContain('Not Yours');
  });
  it('never reads the cost, the earlier cost, the margin or anything but name, price and stock; and never shows a cost figure', async () => {
    const h = renderToStaticMarkup(await StaffProducts(props()));
    const read = st.reads.filter((r) => r.table === 'products'); expect(read).toHaveLength(1); expect(read[0]!.cols.split(',').map((c) => c.trim()).sort()).toEqual(['name', 'selling_price_ngn', 'stock_qty']);
    for (const secret of ['30,000', '28,000', '2,500', 'cost', 'UNB-ABC', 'margin', 'profit']) expect(h.toLowerCase()).not.toContain(secret.toLowerCase());
  });
  it('searches by name safely (no wildcards or list syntax get through)', async () => {
    await StaffProducts(props('la%ce,(x)')); expect(st.reads[0]!.like).toBe('%la ce  x %');
  });
});

describe('the staff customer list', () => {
  it('switched OFF (the default): a plain message, and NO customer is read from the database at all', async () => {
    const h = renderToStaticMarkup(await StaffCustomers(props()));
    expect(h).toContain('has not allowed staff'); expect(h).not.toContain('Femi Ade'); expect(st.reads.filter((r) => r.table === 'customers')).toHaveLength(0);
    st.session = session({ staff_can_see_customer_names: false }); await StaffCustomers(props()); expect(st.reads.filter((r) => r.table === 'customers')).toHaveLength(0);
    for (const odd of [null, undefined, 'true', 1]) { st.session = session({ staff_can_see_customer_names: odd }); await StaffCustomers(props()); }
    expect(st.reads.filter((r) => r.table === 'customers')).toHaveLength(0);
  });
  it('switched ON: the names only; never a phone number, what they spent, or what they owe; never another shop\'s customers', async () => {
    st.session = session({ staff_can_see_customer_names: true });
    const h = renderToStaticMarkup(await StaffCustomers(props()));
    expect(h).toContain('Femi Ade'); expect(h).toContain('Kalu Obi'); expect(h).not.toContain('Other Shop Customer');
    for (const secret of ['2348031234567', '08031234567', '900,000', '70,000', 'owes', 'spent']) expect(h).not.toContain(secret);
    const read = st.reads.filter((r) => r.table === 'customers'); expect(read).toHaveLength(1); expect(read[0]!.cols).toBe('name'); expect(read[0]!.filters).toEqual({ business_id: 'b1' });
  });
});

describe('the staff home page and the sale form\'s name suggestions', () => {
  it('links to both lists; the suggestions hold customer names only when the owner allowed it', async () => {
    const off = renderToStaticMarkup(await StaffHome());
    expect(off).toContain('/staff/products'); expect(off).toContain('/staff/customers'); expect(off).not.toContain('Femi Ade'); expect(st.reads.filter((r) => r.table === 'customers')).toHaveLength(0);
    st.session = session({ staff_can_see_customer_names: true }); st.reads.length = 0;
    const on = renderToStaticMarkup(await StaffHome());
    expect(on).toContain('Femi Ade'); expect(on).not.toContain('2348031234567'); expect(on).not.toContain('900,000');
  });
});
