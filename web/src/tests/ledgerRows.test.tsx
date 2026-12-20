import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.JWT_SECRET = 'x'.repeat(40); process.env.SUPABASE_URL = 'http://x.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'x'; process.env.GEMINI_API_KEY = 'x'; process.env.WHATSAPP_BOT_NUMBER = '2348000000000'; });
vi.mock('server-only', () => ({}));
vi.mock('@/lib/auth', () => ({ requireSession: async () => ({ business: { id: 'b1', name: 'Ada Fabrics' } }) }));
vi.mock('@/lib/whatsapp', () => ({ botNumber: () => '2348000000000' }));
vi.mock('@/lib/supabase', () => {
  const rows = [
    { id: 't1', tx_type: 'sale', description: '2 yards lace', category: 'Sales', total_amount_ngn: '50000', amount_paid_ngn: '30000', balance_due_ngn: '20000', payment_method: 'transfer', transaction_date: '2026-12-01T10:00:00Z', receipt_pdf_url: 'x', customers: { name: 'Femi' } },
    { id: 't2', tx_type: 'expense', description: 'Fuel', category: 'Transport', total_amount_ngn: '5000', amount_paid_ngn: '5000', balance_due_ngn: '0', payment_method: null, transaction_date: '2026-12-02T10:00:00Z', receipt_pdf_url: null, customers: null },
  ];
  const chain: any = new Proxy({}, { get: (_t, p: string) => p === 'then' ? (res: any) => res({ data: rows, count: 2 }) : () => chain });
  return { db: { from: () => chain } };
});

describe('Money rows', () => {
  it('every record opens to details, with receipt / chase / fix links where they apply', async () => {
    const { default: Ledger } = await import('@/app/(app)/ledger/page');
    const html = renderToStaticMarkup(await Ledger({ searchParams: Promise.resolve({}) }));
    expect(html.match(/<details/g)).toHaveLength(2);
    expect(html).toContain('Still owed');
    expect(html.match(/Receipt<\/button>/g)).toHaveLength(1);                                // a Receipt button on the sale (made on tap), so it works for entries made in the app too
    expect(html).toContain('Get payment reminders');
    expect(html).toContain('Something wrong? Tell me');
    expect(html.match(/Remove this entry/g)).toHaveLength(2);                              // every record can be removed (two taps, with a question first)
    // the expense row has no debt and no receipt, so those actions are absent for it
    expect(html.match(/Get payment reminders/g)).toHaveLength(1);
    expect(html).not.toContain('/api/receipt/');                                              // the old link only worked once a receipt had been made on WhatsApp
  });

  it('filter buttons show friendly names and link to the real type codes, and the chosen one is highlighted', async () => {
    const { default: Ledger } = await import('@/app/(app)/ledger/page');
    const html = renderToStaticMarkup(await Ledger({ searchParams: Promise.resolve({ type: 'expense' }) }));
    for (const [label, code] of [['Sales', 'sale'], ['Expenses', 'expense'], ['Restock', 'restock'], ['Repayments', 'debt_repayment']]) {
      expect(html).toMatch(new RegExp(`href="/ledger\\?type=${code}"[^>]*>${label}</a>`));
    }
    expect(html).not.toMatch(/>sale<|>expense<|>debt_repayment</);
    expect(html).toMatch(/bg-royal text-white[^>]*>Expenses</);
    expect(html).toMatch(/href="\/ledger\??"[^>]*>All</);
  });
});
