/** WhatsApp "best customers" and "best sellers": money RECEIVED, never money promised. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
vi.mock('@supabase/supabase-js', async () => { const { mem } = await import('./helpers/memDbSingleton.js'); return { createClient: () => mem }; });
vi.mock('ioredis', () => ({ Redis: class { on() { return this; } } }));
vi.mock('bullmq', () => ({ Queue: class { add = vi.fn(); upsertJobScheduler = vi.fn(); }, Worker: class { on() { return this; } }, DelayedError: class extends Error {} }));
const rpcs = vi.hoisted(() => ({ top: [] as { name: string; qty: string; revenue_ngn: string }[] }));

import { mem } from './helpers/memDbSingleton.js';
import { answerQuery } from '../flows/insights.js';

const actor = () => ({ phone: '2348000000001', isStaff: false, user: { id: 'u1' }, business: { id: 'b1', name: 'Acenook', business_kind: 'products' } }) as never;
const now = new Date().toISOString();
const row = (o: Record<string, unknown>) => ({ business_id: 'b1', status: 'confirmed', transaction_date: now, customer_id: 'c', ...o });
beforeEach(() => {
  mem.reset();
  (mem as any).rpc = vi.fn(async (name: string) => ({ data: name === 'top_products' ? rpcs.top : [], error: null }));
  rpcs.top = [];
});

describe('best customers (money received)', () => {
  it('counts what each customer PAID on sales (never more than the sale) and old debts they paid; a customer who paid nothing is not listed', async () => {
    mem.tables.transactions = [
      row({ tx_type: 'sale', total_amount_ngn: 6_000_000, amount_paid_ngn: 500_000, customers: { name: 'Ibrahim' } }),
      row({ tx_type: 'sale', total_amount_ngn: 100_000, amount_paid_ngn: 100_000, customers: { name: 'Mama Tunde' } }),
      row({ tx_type: 'sale', total_amount_ngn: 50_000, amount_paid_ngn: 80_000, customers: { name: 'Kemi' } }),
      row({ tx_type: 'sale', total_amount_ngn: 900_000, amount_paid_ngn: 0, customers: { name: 'Nobody Paid' } }),
      row({ tx_type: 'debt_repayment', total_amount_ngn: 20_000, amount_paid_ngn: 20_000, customers: { name: 'Mama Tunde' } }),
    ];
    const t = await answerQuery(actor(), { kind: 'top_customers', period: 'this_month' } as never);
    expect(t).toContain('(money received)');
    expect(t).toContain('1. Ibrahim — ₦500,000 paid'); expect(t).toContain('2. Mama Tunde — ₦120,000 paid'); expect(t).toContain('3. Kemi — ₦50,000 paid');
    expect(t).not.toContain('6,000,000'); expect(t).not.toContain('Nobody Paid');
  });
  it('when nobody named has paid, it says so instead of listing promises', async () => {
    mem.tables.transactions = [row({ tx_type: 'sale', total_amount_ngn: 900_000, amount_paid_ngn: 0, customers: { name: 'Nobody Paid' } })];
    expect(await answerQuery(actor(), { kind: 'top_customers', period: 'this_month' } as never)).toContain('No money received from a named customer');
  });
});

describe('best sellers (money received)', () => {
  it('says "received" next to each figure (the database function already counts only what was paid)', async () => {
    rpcs.top = [{ name: 'Land', qty: '1', revenue_ngn: '500000' }, { name: 'Lace', qty: '2', revenue_ngn: '100000' }];
    const t = await answerQuery(actor(), { kind: 'top_products', period: 'this_month' } as never);
    expect(t).toContain('(money received)'); expect(t).toContain('1. Land — 1 sold · ₦500,000 received'); expect(t).toContain('2. Lace — 2 sold · ₦100,000 received');
  });
});
