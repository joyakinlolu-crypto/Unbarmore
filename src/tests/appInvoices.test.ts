/** Invoices from the web app: the same functions as WhatsApp, owner only, one invoice per tap, and what each button really does to the books. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
vi.mock('@supabase/supabase-js', async () => { const { mem } = await import('./helpers/memDbSingleton.js'); return { createClient: () => mem }; });
vi.mock('ioredis', () => ({ Redis: class { on() { return this; } } }));
vi.mock('bullmq', () => ({ Queue: class { add = vi.fn(); upsertJobScheduler = vi.fn(); }, Worker: class { on() { return this; } }, DelayedError: class extends Error {} }));
const spy = vi.hoisted(() => ({ quotaOk: true, charges: 0, window: true, pdfs: [] as Record<string, any>[], sent: [] as any[], confirmed: [] as string[] }));
vi.mock('../db/supabase.js', async (orig) => {
  const real = await orig<typeof import('../db/supabase.js')>();
  return {
    ...real,
    consumeQuota: vi.fn(async () => { if (spy.quotaOk) spy.charges++; return spy.quotaOk; }),
    refundQuota: vi.fn(async () => undefined), ledgerReady: async () => false, opKeyColumnReady: async () => false,
    refundUnlessLedgered: async (f: () => Promise<unknown>) => { await f(); },
    uploadFile: vi.fn(async (_b: string, p: string) => p), signedUrl: vi.fn(async (_b: string, p: string) => `https://files.test/${p}`),
    isInServiceWindow: vi.fn(async () => spy.window),
  };
});
vi.mock('../services/pdfGenerator.js', async (orig) => ({ ...(await orig<typeof import('../services/pdfGenerator.js')>()), quotePdf: vi.fn(async (a: Record<string, any>) => { spy.pdfs.push(a); return Buffer.from('%PDF'); }) }));
vi.mock('../flows/branding.js', async (orig) => ({ ...(await orig<typeof import('../flows/branding.js')>()), loadLogo: vi.fn(async (b: { logo_url?: string | null }) => (b.logo_url && b.logo_url !== 'none' ? Buffer.from('LOGO-BYTES') : null)) }));
vi.mock('../flows/ledger.js', () => ({
  confirmAndRespond: vi.fn(async (_a: unknown, id: string) => { spy.confirmed.push(id); return (await import('../services/whatsapp.js')).reply('2348031234567').text('✅ Saved'); }),
  quotaReply: vi.fn(() => (globalThis as any).__reply('2348031234567').text('QUOTA')),
}));
vi.mock('../flows/dailyPush.js', () => ({}));

import { mem } from './helpers/memDbSingleton.js';
import { reply } from '../services/whatsapp.js';
import { AppInvoiceRequestSchema, internalInvoices, invoicesForApp, type AppInvoiceRequest } from '../flows/appInvoices.js';
(globalThis as any).__reply = reply;

const KEY = 'k'.repeat(24);
const actor = (o: { staff?: boolean; tier?: string; logo?: string | null } = {}) => ({
  phone: '2348031234567', isStaff: !!o.staff, user: { id: 'u1', role: o.staff ? 'staff' : 'owner' },
  business: { id: 'b1', name: 'Mama Tunde Fabrics', rc_number: null, owner_phone: '2348031234567', subscription_tier: o.tier ?? 'starter_5k', tx_logged_this_month: 0, logo_url: o.logo ?? null, referral_code: 'UNBAR-T', pay_details: null, address: null },
}) as never;
const B = { business_id: 'business-one', user_id: 'u1-abcdefgh' };
let n = 0; const rid = () => `req-${++n}-abcdefgh`;
const req = (r: Record<string, unknown>) => AppInvoiceRequestSchema.parse({ ...B, ...r }) as AppInvoiceRequest;
const NEW = { action: 'create', customer: 'Mama Ngozi', phone: '0803 123 4567', delivery: 2000, valid_days: 5, lines: [{ item: 'Lace', qty: 2, unit: 50000 }, { item: 'Gele', detail: 'gold', qty: 1, unit: 5000 }] };
const quotes = () => mem.tables.quotes ?? [];

beforeEach(() => { mem.reset(); Object.assign(spy, { quotaOk: true, charges: 0, window: true, pdfs: [], sent: [], confirmed: [] }); });

describe('making an invoice', () => {
  it('makes the invoice with the right numbers, a PDF link, and lists it', async () => {
    const r = await invoicesForApp(actor(), req({ ...NEW, request_id: rid() }));
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining('INV-001'), url: expect.stringContaining('https://files.test/'), filename: 'Invoice-INV-001.pdf' });
    expect(quotes()).toHaveLength(1); expect(quotes()[0]).toMatchObject({ customer_name: 'Mama Ngozi', total_ngn: 107000, delivery_fee_ngn: 2000, status: 'open' });
    expect(r.ok && r.invoices[0]).toMatchObject({ label: 'INV-001', customer: 'Mama Ngozi', total: 107000, status: 'open' });
    expect(spy.pdfs).toHaveLength(1); expect(spy.charges).toBe(1);          // uses the same allowance as an invoice made on WhatsApp
  });
  it('numbers them one after another', async () => {
    await invoicesForApp(actor(), req({ ...NEW, request_id: rid() })); const r = await invoicesForApp(actor(), req({ ...NEW, request_id: rid() }));
    expect(r.ok && r.invoices.map((i) => i.label)).toEqual(['INV-002', 'INV-001']);
  });
  it('the same tap twice (same request) makes ONE invoice', async () => {
    const id = rid(); await invoicesForApp(actor(), req({ ...NEW, request_id: id }));
    expect(await invoicesForApp(actor(), req({ ...NEW, request_id: id }))).toMatchObject({ ok: true, already: true }); expect(quotes()).toHaveLength(1);
  });
  it('the allowance is used up: a plain refusal, nothing made, and the same request can be tried again later', async () => {
    spy.quotaOk = false; const id = rid();
    expect(await invoicesForApp(actor(), req({ ...NEW, request_id: id }))).toMatchObject({ ok: false, code: 'refused' }); expect(quotes()).toHaveLength(0);
    spy.quotaOk = true; expect(await invoicesForApp(actor(), req({ ...NEW, request_id: id }))).toMatchObject({ ok: true }); expect(quotes()).toHaveLength(1);
  });
  it('the shape: items need a name, a quantity above zero and a whole-naira price; at most 15 lines; a bad id or method is refused', () => {
    const ok = (e: unknown) => AppInvoiceRequestSchema.safeParse({ ...B, ...(e as object) }).success;
    expect(ok({ ...NEW, request_id: 'req-12345678' })).toBe(true);
    for (const bad of [{ ...NEW, lines: [] }, { ...NEW, lines: [{ item: '', qty: 1, unit: 5 }] }, { ...NEW, lines: [{ item: 'x', qty: 0, unit: 5 }] }, { ...NEW, lines: [{ item: 'x', qty: 1, unit: 5.5 }] }, { ...NEW, lines: Array.from({ length: 16 }, () => ({ item: 'x', qty: 1, unit: 5 })) }, { ...NEW, request_id: 'bad id' }]) expect(ok({ request_id: 'req-12345678', ...bad })).toBe(false);
    expect(ok({ action: 'paid', id: 'not-a-uuid', method: 'cash' })).toBe(false); expect(ok({ action: 'paid', id: '11111111-1111-4111-8111-111111111111', method: 'bitcoin' })).toBe(false);
  });
});

describe('the business logo on the invoice', () => {
  it('a business with a logo: the invoice PDF is given it; with none, or "use my name", the PDF is given no logo', async () => {
    await invoicesForApp(actor({ logo: 'b1/logo.png' }), req({ ...NEW, request_id: rid() }));
    expect(Buffer.isBuffer(spy.pdfs[0]!.logo)).toBe(true); expect(String(spy.pdfs[0]!.logo)).toBe('LOGO-BYTES');
    await invoicesForApp(actor(), req({ ...NEW, request_id: rid() })); expect(spy.pdfs[1]!.logo).toBeNull();
    await invoicesForApp(actor({ logo: 'none' }), req({ ...NEW, request_id: rid() })); expect(spy.pdfs[2]!.logo).toBeNull();
  });
  it('opening the PDF again later, or giving the invoice more time, also carries the logo', async () => {
    await invoicesForApp(actor({ logo: 'b1/logo.png' }), req({ ...NEW, request_id: rid() })); quotes()[0]!.id = '11111111-1111-4111-8111-111111111111';
    await invoicesForApp(actor({ logo: 'b1/logo.png' }), req({ action: 'pdf', id: '11111111-1111-4111-8111-111111111111', deliver: 'app' }));
    await invoicesForApp(actor({ logo: 'b1/logo.png' }), req({ action: 'extend', id: '11111111-1111-4111-8111-111111111111', days: 7 }));
    expect(spy.pdfs).toHaveLength(3); expect(spy.pdfs.every((p) => Buffer.isBuffer(p.logo))).toBe(true);
  });
});

describe('details: name required, address, email, discount, VAT', () => {
  const D = { ...NEW, delivery: 2000, valid_days: 5, address: '12 Bode Thomas Street, Surulere', email: 'ada@example.com', discount: 5000, vat_percent: 7.5 };
  it('the customer name is required: no name, or one letter, is refused by the shape', () => {
    const ok = (e: unknown) => AppInvoiceRequestSchema.safeParse({ ...B, ...(e as object) }).success;
    expect(ok({ ...D, request_id: 'req-12345678' })).toBe(true);
    for (const bad of [{ customer: undefined }, { customer: '' }, { customer: ' ' }, { customer: 'A' }]) expect(ok({ ...D, request_id: 'req-12345678', ...bad }), JSON.stringify(bad)).toBe(false);
    expect(ok({ ...D, request_id: 'req-12345678', vat_percent: 101 })).toBe(false); expect(ok({ ...D, request_id: 'req-12345678', discount: -1 })).toBe(false);
  });
  it('the address, email, discount and VAT are saved, the total is right, and the list shows them', async () => {
    const r = await invoicesForApp(actor(), req({ ...D, request_id: rid() }));
    // items: 2 × 50,000 + 1 × 5,000 = 105,000; − 5,000 discount + 2,000 delivery = 102,000; VAT 7.5% = 7,650; total 109,650
    expect(r.ok && r.invoices[0]).toMatchObject({ customer: 'Mama Ngozi', address: '12 Bode Thomas Street, Surulere', email: 'ada@example.com', subtotal: 105000, discount: 5000, vatPercent: 7.5, vat: 7650, total: 109650 });
    expect(spy.pdfs[0]).toMatchObject({ customerAddress: '12 Bode Thomas Street, Surulere', customerEmail: 'ada@example.com', subtotal: 105000, discount: 5000, vatPercent: 7.5, vat: 7650, total: 109650 });
  });
  it('a discount as big as the items, or a bad email, is refused with a plain message and nothing is made', async () => {
    expect(await invoicesForApp(actor(), req({ ...D, discount: 105000, request_id: rid() }))).toMatchObject({ ok: false, code: 'refused', message: expect.stringContaining('discount') });
    expect(await invoicesForApp(actor(), req({ ...D, email: 'nope', request_id: rid() }))).toMatchObject({ ok: false, code: 'refused', message: expect.stringContaining('email') });
    expect(quotes()).toHaveLength(0);
  });
  it('marking it paid records sales that add up to the invoice (items after discount, delivery, VAT)', async () => {
    await invoicesForApp(actor(), req({ ...D, request_id: rid() })); quotes()[0]!.id = '11111111-1111-4111-8111-111111111111';
    await invoicesForApp(actor(), req({ action: 'paid', id: '11111111-1111-4111-8111-111111111111', method: 'cash' }));
    const rows = mem.tables.transactions ?? []; expect(rows.reduce((a, t) => a + Number(t.total_amount_ngn), 0)).toBe(109650); expect(rows.map((t) => t.description)).toContain('VAT (7.5%)');
  });
});

describe('pay in parts', () => {
  const lines = [{ item: 'Lace', qty: 2, unit: 50000 }, { item: 'Gele', qty: 1, unit: 5000 }];   // items ₦105,000
  const P = { ...NEW, lines, delivery: 0 };
  it('a plan is saved with dated instalments that add up to the total EXACTLY (the last part is what is left), shown on the PDF and in the list', async () => {
    const r = await invoicesForApp(actor(), req({ ...P, request_id: rid(), plan: [{ amount: 52500, days: 0, label: 'Deposit' }, { days: 14 }] }));
    const inv = r.ok && r.invoices[0]!;
    expect(inv && inv.plan).toMatchObject([{ no: 1, amount: 52500, label: 'Deposit' }, { no: 2, amount: 52500, label: 'Balance' }]);
    expect(inv && inv.plan!.reduce((a, x) => a + x.amount, 0)).toBe(105000);
    expect(spy.pdfs[0]!.planLines).toHaveLength(2);
  });
  it('the plan is worked out on the FINAL total (after discount, delivery and VAT)', async () => {
    const r = await invoicesForApp(actor(), req({ ...P, delivery: 2000, discount: 5000, vat_percent: 7.5, request_id: rid(), plan: [{ amount: 50000, days: 0 }, { amount: 30000, days: 7 }, { days: 21 }] }));
    const inv = r.ok && r.invoices[0]!; expect(inv && inv.total).toBe(109650);
    expect(inv && inv.plan!.map((x) => x.amount)).toEqual([50000, 30000, 29650]);
  });
  it('a plan that does not add up is refused BEFORE anything is made: parts reaching the total, dates going backwards', async () => {
    for (const plan of [[{ amount: 105000, days: 0 }, { days: 7 }], [{ amount: 200000, days: 0 }, { days: 7 }], [{ amount: 50000, days: 14 }, { days: 7 }], [{ amount: 40000, days: 0 }, { amount: 40000, days: 30 }, { amount: 40000, days: 7 }]]) {
      const r = await invoicesForApp(actor(), req({ ...P, request_id: rid(), plan }));
      expect(r, JSON.stringify(plan)).toMatchObject({ ok: false, code: 'refused', message: expect.stringContaining('does not add up') });
    }
    expect(quotes()).toHaveLength(0); expect(spy.charges).toBe(0);
  });
  it('the shape: 2 to 6 parts, days 0 to 365, no negative or fractional amounts', () => {
    const ok = (plan: unknown) => AppInvoiceRequestSchema.safeParse({ ...B, ...P, request_id: 'req-12345678', plan }).success;
    expect(ok([{ amount: 1, days: 0 }, { days: 5 }])).toBe(true);
    for (const bad of [[{ days: 0 }], [], Array.from({ length: 7 }, () => ({ amount: 1, days: 0 })), [{ amount: 1, days: -1 }, { days: 5 }], [{ amount: 1, days: 366 }, { days: 5 }], [{ amount: 1.5, days: 0 }, { days: 5 }], [{ amount: -4, days: 0 }, { days: 5 }]]) expect(ok(bad), JSON.stringify(bad)).toBe(false);
  });
  it('no plan: exactly as before', async () => {
    const r = await invoicesForApp(actor(), req({ ...P, request_id: rid() })); expect(r.ok && r.invoices[0]!.plan).toBeNull(); expect(spy.pdfs[0]!.planLines ?? []).toHaveLength(0);
  });
  it('the deposit can be recorded as a part-payment: what came in is recorded and the rest is what the customer owes', async () => {
    await invoicesForApp(actor(), req({ ...P, request_id: rid(), plan: [{ amount: 52500, days: 0 }, { days: 14 }] })); quotes()[0]!.id = '11111111-1111-4111-8111-111111111111';
    const r = await invoicesForApp(actor(), req({ action: 'paid', id: '11111111-1111-4111-8111-111111111111', method: 'transfer', amount: 52500 }));
    expect(r.ok).toBe(true); const rows = mem.tables.transactions ?? [];
    expect(rows.reduce((a, t) => a + Number(t.amount_paid_ngn), 0)).toBe(52500); expect(rows.reduce((a, t) => a + Number(t.total_amount_ngn), 0)).toBe(105000);
  });
});

describe('what each button does', () => {
  const make = async () => { await invoicesForApp(actor(), req({ ...NEW, request_id: rid() })); quotes()[0]!.id = '11111111-1111-4111-8111-111111111111'; return String(quotes()[0]!.id); };
  it('mark paid: the invoice becomes sales in the books (one entry per line and delivery), once', async () => {
    const id = await make();
    const r = await invoicesForApp(actor(), req({ action: 'paid', id, method: 'transfer' }));
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining('marked paid') }); expect(quotes()[0]!.status).toBe('paid');
    const rows = mem.tables.transactions ?? []; expect(rows).toHaveLength(3); expect(rows.reduce((a, t) => a + Number(t.total_amount_ngn), 0)).toBe(107000); expect(rows.every((t) => t.tx_type === 'sale')).toBe(true);
    expect(await invoicesForApp(actor(), req({ action: 'paid', id, method: 'transfer' }))).toMatchObject({ ok: false }); expect(mem.tables.transactions).toHaveLength(3);
  });
  it('the sales are labelled as made in the app; marking it paid on WhatsApp stays labelled WhatsApp', async () => {
    const id = await make(); await invoicesForApp(actor(), req({ action: 'paid', id, method: 'cash' }));
    expect((mem.tables.transactions ?? []).every((t) => t.source_channel === 'web_form')).toBe(true);
    mem.tables.transactions = []; quotes()[0]!.status = 'open';
    const { quotePaid } = await import('../flows/quotes.js'); await quotePaid(actor(), { id }, 'cash');
    expect((mem.tables.transactions ?? []).length).toBeGreaterThan(0); expect((mem.tables.transactions ?? []).every((t) => t.source_channel === 'whatsapp_text')).toBe(true);
  });
  it('a part-payment records what came in and says what is still owed', async () => {
    const id = await make();
    const r = await invoicesForApp(actor(), req({ action: 'paid', id, method: 'cash', amount: 50000 }));
    expect(r.ok).toBe(true); const rows = mem.tables.transactions ?? []; expect(rows.reduce((a, t) => a + Number(t.amount_paid_ngn), 0)).toBe(50000);
  });
  it('more than the invoice is refused and nothing is recorded', async () => {
    const id = await make();
    expect(await invoicesForApp(actor(), req({ action: 'paid', id, method: 'cash', amount: 999999 }))).toMatchObject({ ok: false, code: 'refused' }); expect(quotes()[0]!.status).toBe('open'); expect(mem.tables.transactions ?? []).toHaveLength(0);
  });
  it('extend: more days on a plan that has expiry; a free plan is told so', async () => {
    const id = await make(); const before = quotes()[0]!.valid_until;
    expect(await invoicesForApp(actor(), req({ action: 'extend', id, days: 7 }))).toMatchObject({ ok: true, message: expect.stringContaining('holds until') }); expect(quotes()[0]!.valid_until > before).toBe(true);
    expect(await invoicesForApp(actor({ tier: 'free_limited' }), req({ action: 'extend', id, days: 7 }))).toMatchObject({ ok: false, code: 'refused' });
  });
  it('cancel: nothing is recorded, and it can not be paid afterwards', async () => {
    const id = await make();
    expect(await invoicesForApp(actor(), req({ action: 'cancel', id }))).toMatchObject({ ok: true }); expect(quotes()[0]!.status).toBe('cancelled');
    expect(await invoicesForApp(actor(), req({ action: 'paid', id, method: 'cash' }))).toMatchObject({ ok: false }); expect(mem.tables.transactions ?? []).toHaveLength(0);
  });
  it('the PDF: opened in the app, or sent to the owner\'s WhatsApp (only inside the 24 hours)', async () => {
    const id = await make();
    expect(await invoicesForApp(actor(), req({ action: 'pdf', id, deliver: 'app' }))).toMatchObject({ ok: true, url: expect.stringContaining('https://files.test/') });
    spy.window = false; expect(await invoicesForApp(actor(), req({ action: 'pdf', id, deliver: 'whatsapp' }))).toMatchObject({ ok: false, code: 'window' });
  });
  it('another shop\'s invoice does not exist for you', async () => {
    await make(); quotes()[0]!.business_id = 'b2'; const id = String(quotes()[0]!.id);
    for (const a of [{ action: 'paid', id, method: 'cash' }, { action: 'cancel', id }, { action: 'pdf', id, deliver: 'app' }, { action: 'extend', id, days: 3 }]) expect(await invoicesForApp(actor(), req(a)), JSON.stringify(a)).toMatchObject({ ok: false, code: 'not_found' });
    expect(quotes()[0]!.status).toBe('open');
  });
});

describe('who may', () => {
  it('staff are refused everything, including the list', async () => {
    for (const r of [req({ action: 'list' }), req({ ...NEW, request_id: rid() })]) expect(await invoicesForApp(actor({ staff: true }), r)).toMatchObject({ ok: false, code: 'not_allowed' });
    expect(quotes()).toHaveLength(0);
  });
  it('the server\'s door: key, shape, owner only (staff or another shop get 403)', async () => {
    const seed = (role = 'owner') => { mem.tables.business_users = [{ id: 'u1-abcdefgh', business_id: 'business-one', phone_number: '2348031234567', full_name: 'Joy', role, is_active: true, businesses: { id: 'business-one', name: 'Mama Tunde Fabrics', owner_phone: '2348031234567', subscription_tier: 'growth_15k', tx_logged_this_month: 0 } }]; };
    seed();
    expect((await internalInvoices(undefined, KEY, { ...B, action: 'list' })).status).toBe(401);
    expect((await internalInvoices(KEY, KEY, { ...B, action: 'nope' })).status).toBe(400);
    expect((await internalInvoices(KEY, KEY, { ...B, business_id: 'business-two', action: 'list' })).status).toBe(403);
    expect((await internalInvoices(KEY, KEY, { ...B, action: 'list' })).status).toBe(200);
    seed('staff'); expect((await internalInvoices(KEY, KEY, { ...B, action: 'list' })).status).toBe(403);
  });
});
