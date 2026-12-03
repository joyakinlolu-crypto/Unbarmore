/**
 * INTERIM financial safeguards (phase 1): a charge whose work then fails must not stay charged. MOCK-BASED unit tests of the flows themselves.
 * (The end-to-end proof through real BullMQ retries is interimRefunds.redis.test.ts.) These interim refunds are replaced by the usage-ledger
 * lifecycle in phase 3; the tests then move to "charged once, settled on success, refunded only on permanent failure".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});

const m = vi.hoisted(() => ({
  consume: vi.fn(), refund: vi.fn(), batchRows: vi.fn(), upload: vi.fn(), signed: vi.fn(), setReceiptUrl: vi.fn(), pdf: vi.fn(), quotePdf: vi.fn(),
  quoteInsert: vi.fn(),
}));
vi.mock('../db/supabase.js', async (orig) => {
  const real = await orig<typeof import('../db/supabase.js')>();
  const row = { id: 'q1', business_id: 'b1', quote_no: 1, customer_name: 'Mama T', customer_phone: null, lines: [{ item: 'lace', qty: 2, unit: 50000 }], delivery_fee_ngn: 0, total_ngn: 100000, valid_until: null, note: null, status: 'open', payment_plan: null, paid_method: null };
  const chain: any = new Proxy({}, { get: (_t, p: string) => {
    if (p === 'then') return (res: any) => res({ data: null, error: null });
    if (p === 'maybeSingle') return () => Promise.resolve({ data: null, error: null });
    if (p === 'single') return () => m.quoteInsert().then(() => ({ data: row, error: null }));
    return () => chain;
  } });
  return { ...real, ledgerReady: async () => false, opKeyColumnReady: async () => false, refundUnlessLedgered: async (f: () => Promise<unknown>) => { await f(); }, db: { from: () => chain, rpc: async () => ({ data: null, error: null }) }, consumeQuota: m.consume, refundQuota: m.refund, getBatchRows: m.batchRows, uploadFile: m.upload, signedUrl: m.signed, setReceiptUrl: m.setReceiptUrl, upsertCustomer: vi.fn(async () => 'c1') };
});
vi.mock('../services/pdfGenerator.js', async (orig) => ({ ...(await orig<typeof import('../services/pdfGenerator.js')>()), receiptPdf: m.pdf, quotePdf: m.quotePdf }));
vi.mock('../flows/branding.js', async (orig) => ({ ...(await orig<typeof import('../flows/branding.js')>()), loadLogo: vi.fn(async () => null) }));

import { customerReceiptReply } from '../flows/receipts.js';
import { createQuote } from '../flows/quotes.js';

const actor = { phone: '2348000000001', isStaff: false, user: { id: 'u1', role: 'owner' }, business: { id: 'b1', name: 'Ada Fabrics', owner_phone: '2348000000001', subscription_tier: 'starter_5k', rc_number: null, logo_url: 'none' } } as never;
const saleRow = { id: 't1', business_id: 'b1', batch_id: 'BATCH1', tx_type: 'sale', description: 'lace', quantity: 2, unit_price_ngn: 50000, total_amount_ngn: 100000, amount_paid_ngn: 100000, payment_method: 'cash', transaction_date: new Date().toISOString(), receipt_pdf_url: null, customer_id: null, customers: null, status: 'confirmed', source_channel: 'whatsapp_text', logged_by_user_id: 'u1' };
const refunds = (metric: string) => m.refund.mock.calls.filter((c) => c[1] === metric).length;

beforeEach(() => {
  Object.values(m).forEach((f) => f.mockReset());
  m.consume.mockResolvedValue(true); m.refund.mockResolvedValue(undefined); m.batchRows.mockResolvedValue([saleRow]);
  m.upload.mockResolvedValue('path'); m.signed.mockResolvedValue('https://signed'); m.pdf.mockResolvedValue(Buffer.from('%PDF')); m.quotePdf.mockResolvedValue(Buffer.from('%PDF'));
  m.quoteInsert.mockResolvedValue(undefined); m.setReceiptUrl.mockResolvedValue(undefined);
});

describe('receipt PDF allowance', () => {
  it('a receipt that is made keeps its charge and refunds nothing', async () => {
    await customerReceiptReply(actor, 'BATCH1', undefined, 'anon');
    expect(m.consume).toHaveBeenCalledTimes(1); expect(m.refund).not.toHaveBeenCalled();
  });
  for (const [name, arrange] of [
    ['the PDF cannot be drawn', () => m.pdf.mockRejectedValue(new Error('pdf failed'))],
    ['the upload fails', () => m.upload.mockRejectedValue(new Error('storage down'))],
    ['saving the link fails', () => m.setReceiptUrl.mockRejectedValue(new Error('db down'))],
  ] as const) {
    it(`${name}: the allowance is given back and the error still reaches the queue`, async () => {
      arrange();
      await expect(customerReceiptReply(actor, 'BATCH1', undefined, 'anon')).rejects.toThrow();
      expect(refunds('pdf_receipts_used_this_month')).toBe(1);
    });
  }
  it('a receipt that was already made (no charge) is never refunded when it fails', async () => {
    m.batchRows.mockResolvedValue([{ ...saleRow, receipt_pdf_url: 'old.pdf' }]); m.pdf.mockRejectedValue(new Error('pdf failed'));
    await expect(customerReceiptReply(actor, 'BATCH1', undefined, 'anon')).rejects.toThrow();
    expect(m.consume).not.toHaveBeenCalled(); expect(m.refund).not.toHaveBeenCalled();
  });
});

describe('invoice PDF allowance', () => {
  const req = { customer_name: 'Mama T', lines: [{ item_name: 'lace', quantity: 2, unit_price_ngn: 50000 }] } as never;
  it('an invoice that is made keeps its charge', async () => {
    await createQuote(actor, req);
    expect(m.consume).toHaveBeenCalledTimes(1); expect(m.refund).not.toHaveBeenCalled();
  });
  it('the PDF fails: the allowance is given back and the error reaches the queue', async () => {
    m.quotePdf.mockRejectedValue(new Error('pdf failed'));
    await expect(createQuote(actor, req)).rejects.toThrow();
    expect(refunds('pdf_receipts_used_this_month')).toBe(1);
  });
  it('the invoice cannot be saved (the "not ready" reply): nothing was made, so the allowance is given back', async () => {
    const s = await import('../db/supabase.js');
    const spy = vi.spyOn(s.db, 'from').mockImplementation((() => { throw new Error('unused'); }) as never);
    spy.mockRestore();
    m.quoteInsert.mockImplementation(async () => { throw new Error('insert failed'); });
    await expect(createQuote(actor, req)).rejects.toThrow('insert failed');
    expect(refunds('pdf_receipts_used_this_month')).toBe(1);
  });
});
