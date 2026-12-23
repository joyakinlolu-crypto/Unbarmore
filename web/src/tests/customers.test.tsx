import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { asFilter, countOf, customerRows, pick, type CustomerIn } from '@/lib/customers';

vi.hoisted(() => { process.env.JWT_SECRET = 'x'.repeat(40); process.env.SUPABASE_URL = 'http://x.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'x'; process.env.GEMINI_API_KEY = 'x'; });
vi.mock('server-only', () => ({}));
const h = vi.hoisted(() => ({ session: { current: true as boolean } }));
vi.mock('@/lib/auth', () => ({
  requireSession: async () => ({ business: { id: 'b1', name: 'Ace Nook' } }),
  getSession: async () => (h.session.current ? { business_id: 'b1', business: { name: 'Ace Nook' } } : null),
}));
vi.mock('@/lib/whatsapp', () => ({ botNumber: () => '2348000000000' }));
vi.mock('@/lib/supabase', () => {
  const D = {
    customers: [
      { id: 'c1', name: 'Mama Tunde', phone_number: '08031234567', total_spent_ngn: '200000', outstanding_debt_ngn: '0' },
      { id: 'c2', name: 'Femi', phone_number: '08051234567', total_spent_ngn: '50000', outstanding_debt_ngn: '14000' },
      { id: 'c3', name: '=HYPERLINK("x")', phone_number: null, total_spent_ngn: '1000', outstanding_debt_ngn: '0' },
    ],
    transactions: [
      { customer_id: 'c1', transaction_date: new Date(Date.now() - 45 * 86_400_000).toISOString() },
      { customer_id: 'c2', transaction_date: new Date(Date.now() - 2 * 86_400_000).toISOString() },
    ],
  } as Record<string, unknown[]>;
  const q = (t: string): any => new Proxy({}, { get: (_x, p: string) => p === 'then' ? (res: any) => res({ data: D[t], count: D[t]!.length }) : () => q(t) });
  return { db: { from: (t: string) => q(t) } };
});

const NOW = Date.parse('2026-12-03T12:00:00Z');
const day = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
const c = (o: Partial<CustomerIn>): CustomerIn => ({ id: 'x', name: 'A', phone_number: null, total_spent_ngn: 0, outstanding_debt_ngn: 0, ...o });

describe('customer rules', () => {
  const rows = customerRows([
    c({ id: '1', name: 'Mama Tunde', phone_number: '0803 123 4567', total_spent_ngn: 200000 }),
    c({ id: '2', name: 'Femi', total_spent_ngn: 50000, outstanding_debt_ngn: 14000 }),
    c({ id: '3', name: 'Kalu', total_spent_ngn: 90000, outstanding_debt_ngn: 28000 }),
    c({ id: '4', name: 'New Person' }),
  ], new Map([['1', day(45)], ['2', day(2)], ['3', day(30)]]), NOW);

  it('quiet starts at 30 days; no purchase is not "quiet"', () => {
    expect(rows.map((r) => r.quiet)).toEqual([true, false, true, false]);
    expect(rows[3]!.daysSince).toBeNull();
  });
  it('counts', () => expect(countOf(rows)).toEqual({ all: 4, owing: 2, quiet: 2 }));
  it('owing is biggest debt first; quiet is biggest spender first', () => {
    expect(pick(rows, 'owing', '').map((r) => r.name)).toEqual(['Kalu', 'Femi']);
    expect(pick(rows, 'quiet', '').map((r) => r.name)).toEqual(['Mama Tunde', 'Kalu']);
  });
  it('paid is what was sold less what is still owed, never below zero; the big list ranks by it, so a large unpaid sale does not make someone a top customer', () => {
    const r = customerRows([c({ id: 'a', name: 'Owes Most', total_spent_ngn: 500000, outstanding_debt_ngn: 450000 }), c({ id: 'b', name: 'Pays', total_spent_ngn: 80000 }), c({ id: 'z', name: 'Odd', total_spent_ngn: 1000, outstanding_debt_ngn: 5000 })], new Map());
    expect(r.map((x) => [x.name, x.paid])).toEqual([['Owes Most', 50000], ['Pays', 80000], ['Odd', 0]]);
    expect(pick(r, 'all', '').map((x) => x.name)).toEqual(['Pays', 'Owes Most', 'Odd']);
  });
  it('search by name or by phone digits (ignoring spaces), not by 1-2 stray digits', () => {
    expect(pick(rows, 'all', 'tunde').map((r) => r.name)).toEqual(['Mama Tunde']);
    expect(pick(rows, 'all', '0803123').map((r) => r.name)).toEqual(['Mama Tunde']);
    expect(pick(rows, 'all', '08')).toHaveLength(0);
  });
  it('unknown filter falls back to everyone', () => { expect(asFilter('zzz')).toBe('all'); expect(asFilter('owing')).toBe('owing'); });
});

describe('Customers tab', () => {
  it('shows counts, a message per person, and the download link', async () => {
    const { default: Ledger } = await import('@/app/(app)/ledger/page');
    const html = renderToStaticMarkup(await Ledger({ searchParams: Promise.resolve({ tab: 'customers' }) }));
    expect(html).toContain('Everyone · 3');
    expect(html).toContain('Owing you · 1');
    expect(html).toContain('Gone quiet · 1');
    expect(html).toContain('/api/customers/export');
    expect(html).toContain('Add phone number'); // the customer without a number
  });
  it('Owing view lists only debtors, with a debt reminder message and a chase-all button', async () => {
    const { default: Ledger } = await import('@/app/(app)/ledger/page');
    const html = renderToStaticMarkup(await Ledger({ searchParams: Promise.resolve({ tab: 'customers', filter: 'owing' }) }));
    expect(html).toContain('Femi');
    expect(html).not.toContain('Mama Tunde');
    expect(html).toContain('aria-label="Write a reminder to Femi"');      // the debt reminder is now written in an editor the owner opens (tone from the age and size of the debt)
    expect(html).not.toContain('Message Femi on WhatsApp');
    expect(html).toContain('Get payment reminders for all 1');
  });
  it('Quiet view lists only quiet customers with the win-back button', async () => {
    const { default: Ledger } = await import('@/app/(app)/ledger/page');
    const html = renderToStaticMarkup(await Ledger({ searchParams: Promise.resolve({ tab: 'customers', filter: 'quiet' }) }));
    expect(html).toContain('Mama Tunde');
    expect(html).not.toContain('Femi');
    expect(html).toContain('Get win-back messages for all 1');
  });
});

describe('customers CSV download', () => {
  it('needs a login', async () => {
    h.session.current = false;
    const { GET } = await import('@/app/api/customers/export/route');
    expect((await GET()).status).toBe(401);
    h.session.current = true;
  });
  it('is a spreadsheet-safe CSV of this business’s customers', async () => {
    const { GET } = await import('@/app/api/customers/export/route');
    const res = await GET();
    expect(res.headers.get('content-type')).toContain('text/csv');
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // BOM so Excel shows ₦ and accents correctly
    const lines = new TextDecoder().decode(bytes).trim().split('\r\n');
    expect(lines[0]).toBe('Name,Phone,Total paid,Still owes,Last bought,Days since last purchase');
    expect(lines).toHaveLength(4);
    expect(lines.some((l) => l.startsWith("Femi,08051234567,36000,14000,"))).toBe(true);
    expect(lines.some((l) => l.startsWith(`"'=HYPERLINK(""x"")"`))).toBe(true); // a name starting with = can never run as a formula
  });
});
