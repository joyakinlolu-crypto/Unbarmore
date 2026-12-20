/** Receipts from the web app: the same receipt WhatsApp makes, opened to print or sent to the owner's own WhatsApp. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
vi.mock('@supabase/supabase-js', async () => { const { mem } = await import('./helpers/memDbSingleton.js'); return { createClient: () => mem }; });
vi.mock('ioredis', () => ({ Redis: class { on() { return this; } } }));
vi.mock('bullmq', () => ({ Queue: class { add = vi.fn(); upsertJobScheduler = vi.fn(); }, Worker: class { on() { return this; } }, DelayedError: class extends Error {} }));
const spy = vi.hoisted(() => ({ quotaOk: true, charges: 0, window: true, pdfs: [] as Record<string, any>[], logoSeen: [] as unknown[], sent: [] as { to: string; body: any }[], uploaded: [] as string[] }));
vi.mock('../db/supabase.js', async (orig) => {
  const real = await orig<typeof import('../db/supabase.js')>();
  const { mem } = await import('./helpers/memDbSingleton.js');
  return {
    ...real,
    consumeQuota: vi.fn(async () => { if (spy.quotaOk) spy.charges++; return spy.quotaOk; }),
    refundQuota: vi.fn(async () => undefined),
    isInServiceWindow: vi.fn(async () => spy.window),
    uploadFile: vi.fn(async (_b: string, p: string) => { spy.uploaded.push(p); return p; }),
    signedUrl: vi.fn(async (_b: string, p: string) => `https://files.test/${p}`),
    setReceiptUrl: vi.fn(async (batchId: string, path: string) => { for (const r of mem.tables.transactions ?? []) if (r.batch_id === batchId) r.receipt_pdf_url = path; }),
  };
});
vi.mock('../services/pdfGenerator.js', async (orig) => ({ ...(await orig<typeof import('../services/pdfGenerator.js')>()), receiptPdf: vi.fn(async (a: Record<string, any>) => { spy.pdfs.push(a); return Buffer.from('%PDF'); }) }));
vi.mock('../flows/branding.js', async (orig) => ({ ...(await orig<typeof import('../flows/branding.js')>()), loadLogo: vi.fn(async (b: { logo_url?: string | null }) => { spy.logoSeen.push(b.logo_url); return null; }) }));
vi.mock('../flows/ledger.js', () => ({ BTN: { confirm: (b: string) => `TXC:${b}`, buyer: (b: string) => `TXA:${b}` }, canTouchBatch: () => true, quotaReply: vi.fn(() => ({ text: () => ({}) })), countsTowardTxQuota: () => true, afterConfirm: vi.fn() }));

import { mem } from './helpers/memDbSingleton.js';
import { internalReceipt, receiptForApp } from '../flows/appReceipt.js';

const KEY = 'k'.repeat(24);
const B = 'business-one';
const actor = (o: { staff?: boolean; logo?: string | null; name?: string; tier?: string } = {}) => ({
  phone: '2348031234567', isStaff: !!o.staff, user: { id: 'user-owner-1', role: 'owner' },
  business: { id: B, name: o.name ?? 'Mama Tunde Fabrics', rc_number: null, owner_phone: '2348031234567', subscription_tier: o.tier ?? 'growth_15k', logo_url: o.logo === undefined ? null : o.logo, referral_code: 'UNBAR-T', pay_details: null, address: null },
}) as never;
const TX = '11111111-1111-1111-1111-111111111111', TX2 = '22222222-2222-2222-2222-222222222222', TX3 = '33333333-3333-3333-3333-333333333333';
const tx = (id: string, o: Record<string, unknown> = {}) => ({ id, business_id: B, batch_id: 'batch-aaaa-1111', tx_type: 'sale', status: 'confirmed', description: '10 × Noni juice', quantity: 10, unit_price_ngn: 5000, total_amount_ngn: 50000, amount_paid_ngn: 40000, payment_method: 'cash', customer_id: 'c1', transaction_date: '2026-12-20T10:00:00Z', confirmed_at: '2026-12-20T10:00:00Z', receipt_pdf_url: null, ...o });
const seed = (...rows: Record<string, unknown>[]) => { mem.tables.transactions = rows; mem.tables.customers = [{ id: 'c1', business_id: B, name: 'Alhaja Malik', outstanding_debt_ngn: 10_000 }]; };
const sentDocs = () => spy.sent.filter((s) => s.body?.type === 'document');

beforeEach(() => {
  mem.reset(); Object.assign(spy, { quotaOk: true, charges: 0, window: true, pdfs: [], logoSeen: [], sent: [], uploaded: [] });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => { spy.sent.push({ to: String(url), body: JSON.parse(init.body) }); return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.1' }] }) } as Response; }));
});

describe('opening a receipt to print', () => {
  it('makes the same receipt WhatsApp makes: the entry, what was paid, what is still owed; the shop\'s name stands in for a logo; counted once', async () => {
    seed(tx(TX));
    const r = await receiptForApp(actor(), TX, 'app');
    expect(r).toMatchObject({ ok: true, url: expect.stringContaining('https://files.test/business-one/'), filename: expect.stringMatching(/^Receipt-\d{6}-BATC\.pdf$/) });
    expect(spy.pdfs).toHaveLength(1);
    expect(spy.pdfs[0]).toMatchObject({ businessName: 'Mama Tunde Fabrics', amountPaid: 40000, remainingBalance: 10000, balanceScope: 'total', lines: [{ description: '10 × Noni juice', quantity: 10, amount: 50000 }] });
    expect(spy.logoSeen).toEqual(['none']); expect(spy.charges).toBe(1); expect(sentDocs()).toHaveLength(0);
  });
  it('asking again for the same receipt does not use the allowance again', async () => {
    seed(tx(TX)); await receiptForApp(actor(), TX, 'app'); await receiptForApp(actor(), TX, 'app'); expect(spy.charges).toBe(1);
  });
  it('an old sale just works (no "is this the one?" question): the app asked for it by its own entry', async () => {
    seed(tx(TX, { confirmed_at: '2026-10-01T10:00:00Z', transaction_date: '2026-10-01T10:00:00Z' })); expect(await receiptForApp(actor(), TX, 'app')).toMatchObject({ ok: true });
  });
  it('a customer paying a debt gets a payment receipt', async () => {
    seed(tx(TX, { tx_type: 'debt_repayment', description: 'Debt repayment — Alhaja Malik', total_amount_ngn: 5000, amount_paid_ngn: 5000 }));
    expect(await receiptForApp(actor(), TX, 'app')).toMatchObject({ ok: true }); expect(spy.pdfs[0]!.lines[0]).toMatchObject({ description: 'Payment towards your balance', amount: 5000 });
  });
  it('an entry with no customer name still gets a receipt', async () => { seed(tx(TX, { customer_id: null })); expect(await receiptForApp(actor(), TX, 'app')).toMatchObject({ ok: true }); expect(spy.pdfs[0]!.customerName).toBeNull(); });
  it('several lines for one customer are one receipt; another customer\'s lines are never on it', async () => {
    mem.tables.transactions = [tx(TX), tx(TX2, { description: '2 × Gele', total_amount_ngn: 6000, amount_paid_ngn: 6000, quantity: 2 }), tx(TX3, { customer_id: 'c2', description: '1 × Lace', total_amount_ngn: 9000, amount_paid_ngn: 9000 })];
    mem.tables.customers = [{ id: 'c1', business_id: B, name: 'Alhaja Malik', outstanding_debt_ngn: 10000 }, { id: 'c2', business_id: B, name: 'Femi Ade', outstanding_debt_ngn: 0 }];
    const r = await receiptForApp(actor(), TX, 'app'); expect(r.ok && r.filename).toMatch(/-[0-9A-F]{4}\.pdf$/);
    expect(spy.pdfs[0]!.lines.map((l: any) => l.description)).toEqual(['10 × Noni juice', '2 × Gele']);
  });
});

describe('what is refused', () => {
  it('an expense, an unsaved entry, an unknown entry, another business\'s entry', async () => {
    seed(tx(TX, { tx_type: 'expense' }), tx(TX2, { status: 'pending_confirm' }), tx(TX3, { business_id: 'other-business' }));
    expect(await receiptForApp(actor(), TX, 'app')).toMatchObject({ ok: false, code: 'not_receipt' });
    expect(await receiptForApp(actor(), TX2, 'app')).toMatchObject({ ok: false, code: 'not_found' });
    expect(await receiptForApp(actor(), TX3, 'app')).toMatchObject({ ok: false, code: 'not_found' });
    expect(await receiptForApp(actor(), '99999999-9999-9999-9999-999999999999', 'app')).toMatchObject({ ok: false, code: 'not_found' });
    expect(spy.pdfs).toHaveLength(0);
  });
  it('the shop has no real name yet: asked to set it first, no receipt with "My Business" on it', async () => { seed(tx(TX)); expect(await receiptForApp(actor({ name: 'My Business' }), TX, 'app')).toMatchObject({ ok: false, code: 'name' }); expect(spy.pdfs).toHaveLength(0); });
  it('the free allowance is used up: a plain message with the number, nothing made', async () => {
    seed(tx(TX)); spy.quotaOk = false; const r = await receiptForApp(actor({ tier: 'free_limited' }), TX, 'app');
    expect(r).toMatchObject({ ok: false, code: 'quota', message: expect.stringContaining('3 free receipts') }); expect(spy.pdfs).toHaveLength(0);
  });
});

describe('sending it to the owner\'s own WhatsApp', () => {
  it('inside the free window: one document message with the forward-ready caption, to the owner\'s number only', async () => {
    seed(tx(TX)); const r = await receiptForApp(actor(), TX, 'whatsapp');
    expect(r).toMatchObject({ ok: true, sent: true, message: expect.stringContaining('Forward it to your customer') });
    expect(sentDocs()).toHaveLength(1); expect(sentDocs()[0]!.body).toMatchObject({ to: '2348031234567', type: 'document', document: { filename: expect.stringMatching(/^Receipt-/), link: expect.stringContaining('https://files.test/') } });
    expect(JSON.stringify(sentDocs()[0]!.body)).toMatch(/Mama Tunde Fabrics.*Receipt|Receipt.*Mama Tunde Fabrics/);   // the same forward-ready caption as on WhatsApp: the shop and the receipt number
  });
  it('outside the window nothing is sent (it would cost), and the owner is told how to open it', async () => {
    seed(tx(TX)); spy.window = false; const r = await receiptForApp(actor(), TX, 'whatsapp'); expect(r).toMatchObject({ ok: false, code: 'window', message: expect.stringContaining('Say Hi on WhatsApp') }); expect(sentDocs()).toHaveLength(0);
  });
});

describe('the server\'s door', () => {
  const body = { business_id: B, user_id: 'user-owner-1', transaction_id: TX, deliver: 'app' };
  const seedOwner = () => { mem.tables.business_users = [{ id: 'user-owner-1', business_id: B, phone_number: '2348031234567', full_name: 'Joy', role: 'owner', is_active: true, businesses: { id: B, name: 'Mama Tunde Fabrics', owner_phone: '2348031234567', subscription_tier: 'growth_15k', logo_url: null } }]; seed(tx(TX)); mem.tables.business_users![0]!.businesses = (actor() as { business: unknown }).business as never; };
  it('no key or a wrong key: 401; a malformed body: 400; an inactive user, another business, or staff on a plan without staff: 403', async () => {
    seedOwner();
    for (const [k, want] of [[undefined, KEY], ['wrong'.padEnd(24, 'x'), KEY], [KEY, undefined]] as const) expect((await internalReceipt(k, want, body)).status).toBe(401);
    for (const b of [null, {}, { ...body, deliver: 'email' }, { ...body, transaction_id: 'not-a-uuid' }]) expect((await internalReceipt(KEY, KEY, b)).status).toBe(400);
    expect((await internalReceipt(KEY, KEY, { ...body, business_id: 'business-two' })).status).toBe(403);
    mem.tables.business_users![0]!.is_active = false; expect((await internalReceipt(KEY, KEY, body)).status).toBe(403);
    mem.tables.business_users![0]!.is_active = true; mem.tables.business_users![0]!.role = 'staff'; (mem.tables.business_users![0]!.businesses as { subscription_tier: string }).subscription_tier = 'starter_5k';
    expect((await internalReceipt(KEY, KEY, body)).status).toBe(403);     // a shop no longer on a plan with staff: staff get nothing
    expect(spy.pdfs).toHaveLength(0);
  });
  it('a staff member: only receipts for entries THEY recorded; another person\'s entry looks like it does not exist; no receipt is made', async () => {
    seedOwner(); mem.tables.business_users![0]!.role = 'staff';
    mem.tables.transactions = [tx(TX, { logged_by_user_id: 'someone-else' }), tx(TX2, { logged_by_user_id: 'user-owner-1', batch_id: 'batch-bbbb-2222', customer_id: null })];
    const other = await internalReceipt(KEY, KEY, body); expect(other.status).toBe(409); expect(other.body).toMatchObject({ ok: false, code: 'not_found' });
    expect(spy.pdfs).toHaveLength(0);
    expect((await internalReceipt(KEY, KEY, { ...body, transaction_id: TX2 })).status).toBe(200);
    expect(spy.pdfs).toHaveLength(1);
  });
  it('a staff member\'s own entry that shares a batch and customer with someone else\'s entry makes NO receipt (it would show the other person\'s line)', async () => {
    seedOwner(); mem.tables.business_users![0]!.role = 'staff';
    mem.tables.transactions = [tx(TX, { logged_by_user_id: 'user-owner-1' }), tx(TX2, { logged_by_user_id: 'someone-else' })];
    expect((await internalReceipt(KEY, KEY, body)).status).toBe(409); expect(spy.pdfs).toHaveLength(0);
  });
  it('the owner with the key: 200 and the receipt; a refusal is 409', async () => {
    seedOwner(); const ok = await internalReceipt(KEY, KEY, body); expect(ok.status).toBe(200); expect(ok.body).toMatchObject({ ok: true });
    mem.tables.transactions![0]!.tx_type = 'expense'; expect((await internalReceipt(KEY, KEY, body)).status).toBe(409);
  });
});
