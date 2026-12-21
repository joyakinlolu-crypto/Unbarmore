/** The business logo on the real PDFs (invoice, receipt, weekly statement): embedded when there is one, the monogram or just the name when there is not. */
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
import { quotePdf, receiptPdf, weeklyStatementPdf } from '../services/pdfGenerator.js';

const LOGO = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const images = (b: Buffer) => (b.toString('latin1').match(/\/Subtype \/Image/g) ?? []).length;
const invoice = { businessName: 'Acenook', rcNumber: null, quoteLabel: 'INV-001', dateWat: 'Mon 21 Dec', customerName: 'Ada', lines: [{ item: 'Lace', qty: 1, unit: 1000, amount: 1000 }], deliveryFee: 0, total: 1000 };
describe('logo on the PDFs', () => {
  it('invoice: the logo is embedded when the business has one, and not when it has none', async () => {
    expect(images(await quotePdf({ ...invoice, logo: LOGO }))).toBeGreaterThan(0);
    expect(images(await quotePdf({ ...invoice, logo: null }))).toBe(0);
  });
  it('invoice: a file that is not an image falls back to the name, never an error', async () => {
    const b = await quotePdf({ ...invoice, logo: Buffer.from('nope') }); expect(b.subarray(0, 4).toString()).toBe('%PDF'); expect(images(b)).toBe(0);
  });
  it('weekly statement: the same', async () => {
    const s = { businessName: 'Acenook', rcNumber: null, periodLabel: 'This week', revenue: 1000, expenses: 0, restock: 0, netProfit: 500, cashIn: 1000, debtCollected: 0, expenseByCategory: [], topProducts: [], debtors: [], deadStock: [], valueRecovered: 0 };
    expect(images(await weeklyStatementPdf({ ...s, logo: LOGO }))).toBeGreaterThan(0); expect(images(await weeklyStatementPdf({ ...s, logo: null }))).toBe(0);
  });
  it('receipt: the same', async () => {
    const r = { businessName: 'Acenook', rcNumber: null, receiptNumber: 'R-1', dateWat: 'Mon 21 Dec', customerName: 'Ada', lines: [{ description: '1 × Lace', quantity: 1, unitPrice: 1000, amount: 1000 }], amountPaid: 1000, paymentMethod: 'cash' };
    expect(images(await receiptPdf({ ...r, logo: LOGO } as never))).toBeGreaterThan(0); expect(images(await receiptPdf({ ...r, logo: null } as never))).toBe(0);
  });
});
