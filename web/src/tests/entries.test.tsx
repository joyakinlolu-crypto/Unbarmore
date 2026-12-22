/** Recording from the app: the web side only forwards what the logged-in owner sends, to the WhatsApp side, which applies the real rules. Plus the form's own rules. */
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.JWT_SECRET = 'x'.repeat(40); process.env.SUPABASE_URL = 'http://x.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'x'; process.env.WHATSAPP_DISPLAY_NUMBER = '2348000000000'; });
vi.mock('server-only', () => ({}));
const st = vi.hoisted(() => ({ session: null as null | Record<string, unknown>, customers: [] as Record<string, unknown>[], tx: null as null | Record<string, unknown>, siblings: [] as Record<string, unknown>[] }));
vi.mock('@/lib/auth', () => ({ getSession: async () => st.session, getAnySession: async () => st.session, requireSession: async () => st.session, READ_ONLY_MESSAGE: 'ro' }));
vi.mock('@/lib/supabase', () => ({ db: { from: (t: string) => { const isTx = t === 'transactions'; const c: any = { select: () => c, eq: () => c, order: () => c, limit: () => Promise.resolve({ data: isTx ? st.siblings : st.customers }), maybeSingle: () => Promise.resolve({ data: st.tx }) }; return c; } } }));
vi.mock('@/lib/whatsapp', () => ({ botNumber: () => '2348000000000' }));

import { NextRequest } from 'next/server';
import { POST } from '@/app/api/entries/route';
import { buildEntry, entryProblem, whole, type FormState } from '@/lib/entryRules';
import ReceiptActions from '@/components/ReceiptActions';

const OLD = { ...process.env };
const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
let botAnswer: { status: number; json: unknown } = { status: 200, json: { ok: true, message: 'Saved ✅', saved: [{ description: '2 × Lace', total_ngn: 50000, paid_ngn: 50000, owed_ngn: 0 }], notes: [] } };
const session = (o: Record<string, unknown> = {}) => ({ sub: 'user-0001', business_id: 'business-0001', role: 'owner', business: { id: 'business-0001', name: 'Mama Tunde Fabrics' }, ...o });
const SALE = { kind: 'sale', item: 'Lace', quantity: 2, amount_ngn: 50000, method: 'transfer' };
const req = (body: unknown, headers: Record<string, string> = {}) => new NextRequest('https://unbarmore.vercel.app/api/entries', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

beforeEach(() => {
  process.env.BOT_URL = 'https://bot.example.com/'; process.env.INTERNAL_ALERT_KEY = 'k'.repeat(24); calls.length = 0; st.session = session(); st.customers = [];
  botAnswer = { status: 200, json: { ok: true, message: 'Saved ✅', saved: [{ description: '2 × Lace', total_ngn: 50000, paid_ngn: 50000, owed_ngn: 0 }], notes: [] } };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => { calls.push({ url, headers: init.headers, body: JSON.parse(init.body) }); return { ok: botAnswer.status < 400, status: botAnswer.status, json: async () => botAnswer.json } as Response; }));
});
afterEach(() => { process.env = { ...OLD }; vi.unstubAllGlobals(); });

describe('sending an entry from the app', () => {
  it('forwards it to the WhatsApp side with the key, and takes the business and the person from the LOGIN, never from the request', async () => {
    const r = await POST(req({ request_id: 'req-12345678', entry: SALE, business_id: 'someone-elses-business', user_id: 'someone-else' }));
    expect(r.status).toBe(200); expect(await r.json()).toMatchObject({ ok: true, message: 'Saved ✅', saved: [{ description: '2 × Lace' }] });
    expect(calls).toHaveLength(1); expect(calls[0]!.url).toBe('https://bot.example.com/internal/record'); expect(calls[0]!.headers['x-internal-key']).toBe('k'.repeat(24));
    expect(calls[0]!.body).toEqual({ business_id: 'business-0001', user_id: 'user-0001', request_id: 'req-12345678', allow_repeat: false, entry: SALE });
  });
  it('"save anyway" is passed on only when it is exactly true', async () => {
    await POST(req({ request_id: 'req-12345678', entry: SALE, allow_repeat: true })); expect(calls[0]!.body.allow_repeat).toBe(true);
    await POST(req({ request_id: 'req-12345679', entry: SALE, allow_repeat: 'yes' })); expect(calls[1]!.body.allow_repeat).toBe(false);
  });
  it('not logged in: 401. The admin\'s read-only view: 403. Another website: 403. Not JSON: 415. None of them reach the WhatsApp side', async () => {
    st.session = null; expect((await POST(req({ request_id: 'req-12345678', entry: SALE }))).status).toBe(401);
    st.session = session({ readOnly: true, viewingAs: true }); expect((await POST(req({ request_id: 'req-12345678', entry: SALE }))).status).toBe(403);
    st.session = session(); expect((await POST(req({ request_id: 'req-12345678', entry: SALE }, { origin: 'https://evil.example' }))).status).toBe(403);
    expect((await POST(req('x=1', { 'content-type': 'text/plain' }))).status).toBe(415);
    expect(calls).toHaveLength(0);
  });
  it('a missing or odd request id, a missing or non-object entry, or broken JSON: 400', async () => {
    for (const b of [{ entry: SALE }, { request_id: 'short', entry: SALE }, { request_id: 'has spaces here', entry: SALE }, { request_id: 'req-12345678' }, { request_id: 'req-12345678', entry: 'sale' }, { request_id: 'req-12345678', entry: [SALE] }, 'not json', null])
      expect((await POST(req(b as never))).status, JSON.stringify(b)).toBe(400);
    expect(calls).toHaveLength(0);
  });
  it('the WhatsApp side is not set up here: a plain message, no crash', async () => {
    delete process.env.BOT_URL; const r = await POST(req({ request_id: 'req-12345678', entry: SALE })); expect(r.status).toBe(503); expect((await r.json()).message).toMatch(/WhatsApp for now/);
  });
  it('a refusal comes back with its reason (repeat, allowance, bad name), a failure is a clear "nothing was recorded"', async () => {
    botAnswer = { status: 409, json: { ok: false, code: 'repeat', message: 'This looks like an entry you already saved.', repeat: '⚠️ Looks like a repeat' } };
    const a = await POST(req({ request_id: 'req-12345678', entry: SALE })); expect(a.status).toBe(409); expect(await a.json()).toMatchObject({ ok: false, code: 'repeat', repeat: expect.stringContaining('repeat') });
    botAnswer = { status: 409, json: { ok: false, code: 'quota', message: 'You have used all 60 entries' } }; expect((await (await POST(req({ request_id: 'req-12345679', entry: SALE }))).json()).code).toBe('quota');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); })); const f = await POST(req({ request_id: 'req-1234567a', entry: SALE })); expect(f.status).toBe(502); expect((await f.json()).message).toMatch(/Nothing was recorded/);
  });
  it('only the fields the page needs are passed back; nothing else the other side said', async () => {
    botAnswer = { status: 200, json: { ok: true, message: 'Saved ✅', saved: [], notes: [], secret: 'leak', internal: { a: 1 } } };
    const j = await (await POST(req({ request_id: 'req-12345678', entry: SALE }))).json(); expect(JSON.stringify(j)).not.toMatch(/leak|internal/);
  });
  it('if the shared key were rejected, the owner is not told about keys: it reads as a failure to try again', async () => {
    botAnswer = { status: 401, json: { ok: false, code: 'unauthorized', message: 'no' } }; const r = await POST(req({ request_id: 'req-12345678', entry: SALE })); expect(r.status).toBe(502);
  });
});

describe('the form\'s own rules', () => {
  const F = (o: Partial<FormState> = {}): FormState => ({ kind: 'sale', item: 'Lace', qty: '2', amount: '50,000', paid: 'full', paidAmt: '', method: 'cash', customer: '', category: 'Other', note: '', debtor: 'Femi Ade', date: '2026-12-20', today: '2026-12-20', ...o });
  const owing = [{ name: 'Femi Ade', owes: 30000 }];
  it('amounts: commas are fine, anything else is not an amount', () => { expect(['50,000', '50000', ' 5 000 '].map(whole)).toEqual([50000, 50000, 5000]); for (const x of ['', 'abc', '10.5', '-5', '1e6', '9999999999']) expect(whole(x), x).toBe(0); });
  it('what is asked for, in the owner\'s words', () => {
    expect(entryProblem(F({ amount: '' }), owing)).toBe('Enter the amount.'); expect(entryProblem(F({ item: ' ' }), owing)).toBe('What did you sell?'); expect(entryProblem(F({ qty: '0' }), owing)).toBe('How many?');
    expect(entryProblem(F({ paid: 'part', paidAmt: '60,000' }), owing)).toMatch(/less than the price/); expect(entryProblem(F({ paid: 'part', paidAmt: '' }), owing)).toMatch(/paid now/);
    expect(entryProblem(F({ paid: 'part', paidAmt: '30000' }), owing)).toMatch(/Who owes the balance of ₦20,000/); expect(entryProblem(F({ paid: 'none' }), owing)).toMatch(/Who owes the balance of ₦50,000/);
    expect(entryProblem(F({ paid: 'part', paidAmt: '30000', customer: 'Femi' }), owing)).toBeNull(); expect(entryProblem(F(), owing)).toBeNull();
    expect(entryProblem(F({ kind: 'customer_paid', amount: '40,000' }), owing)).toBe('Femi Ade owes ₦30,000.'); expect(entryProblem(F({ kind: 'customer_paid', amount: '30,000' }), owing)).toBeNull(); expect(entryProblem(F({ kind: 'customer_paid', debtor: '' }), owing)).toBe('Pick who paid.');
    expect(entryProblem(F({ kind: 'expense', item: '', qty: '' }), owing)).toBeNull();
  });
  it('what is sent: only what applies to the kind; the method only when money was paid; the date only when it is not today', () => {
    expect(buildEntry(F())).toEqual({ kind: 'sale', item: 'Lace', quantity: 2, amount_ngn: 50000, method: 'cash' });
    expect(buildEntry(F({ paid: 'part', paidAmt: '30,000', customer: ' Femi ', method: 'transfer' }))).toEqual({ kind: 'sale', item: 'Lace', quantity: 2, amount_ngn: 50000, paid_ngn: 30000, method: 'transfer', customer_name: 'Femi' });
    expect(buildEntry(F({ paid: 'none', customer: 'Femi', date: '2026-12-18' }))).toEqual({ kind: 'sale', item: 'Lace', quantity: 2, amount_ngn: 50000, paid_ngn: 0, customer_name: 'Femi', date: '2026-12-18' });
    expect(buildEntry(F({ kind: 'expense', category: 'Fuel/Diesel', note: ' diesel ', amount: '12,000', method: 'cash' }))).toEqual({ kind: 'expense', category: 'Fuel/Diesel', note: 'diesel', amount_ngn: 12000, method: 'cash' });
    expect(buildEntry(F({ kind: 'customer_paid', amount: '10000', method: 'transfer' }))).toEqual({ kind: 'customer_paid', customer_name: 'Femi Ade', amount_ngn: 10000, method: 'transfer' });
  });
});

describe('the New entry page', () => {
  const page = async (edit?: string) => { const { default: NewEntry } = await import('@/app/(app)/entry/page'); return renderToStaticMarkup(await NewEntry({ searchParams: Promise.resolve(edit ? { edit } : {}) })); };
  it('offers the three kinds, says WhatsApp still works, and lists customers who owe', async () => {
    st.customers = [{ name: 'Femi Ade', outstanding_debt_ngn: '30000' }, { name: 'Kalu', outstanding_debt_ngn: '0' }];
    const h = await page(); expect(h).toContain('New entry'); for (const t of ['Sale', 'Expense', 'Customer paid']) expect(h).toContain(t);
    expect(h).toContain('send it on WhatsApp'); expect(h).toContain('Femi Ade'); expect(h).toContain('The same books as WhatsApp');
  });
  it('the way it was paid is asked as soon as the form opens (not only after an amount is typed), so the screen does not jump', async () => {
    const h = await page(); expect(h).toContain('How was it paid?'); for (const m of ['Cash', 'Transfer', 'POS']) expect(h).toContain(m);
  });
  it('the admin\'s read-only view and a site where the link to the WhatsApp side is not set show a plain note, not a form', async () => {
    st.session = session({ readOnly: true }); expect(await page()).toContain('Read-only admin view'); st.session = session(); delete process.env.INTERNAL_ALERT_KEY;
    const h = await page(); expect(h).toContain('not switched on yet'); expect(h).not.toContain('Save');
  });
});

describe('receipts from the app', () => {
  const rreq = (body: unknown, headers: Record<string, string> = {}) => new NextRequest('https://unbarmore.vercel.app/api/receipts', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const TX = '11111111-1111-1111-1111-111111111111';
  let rec: typeof import('@/app/api/receipts/route');
  beforeEach(async () => { rec = await import('@/app/api/receipts/route'); botAnswer = { status: 200, json: { ok: true, message: 'Receipt ready.', url: 'https://files.test/r.pdf', filename: 'Receipt-1.pdf', secret: 'leak' } }; });
  it('asks the WhatsApp side for the receipt, with the business and person from the LOGIN, and returns the link to open it', async () => {
    const r = await rec.POST(rreq({ transaction_id: TX, deliver: 'app', business_id: 'someone-else', user_id: 'x' }));
    expect(r.status).toBe(200); const j = await r.json(); expect(j).toMatchObject({ ok: true, url: 'https://files.test/r.pdf', filename: 'Receipt-1.pdf' }); expect(JSON.stringify(j)).not.toContain('leak');
    expect(calls[0]!.url).toBe('https://bot.example.com/internal/receipt'); expect(calls[0]!.body).toEqual({ business_id: 'business-0001', user_id: 'user-0001', transaction_id: TX, deliver: 'app' });
  });
  it('sending to the owner\'s WhatsApp is the other choice; nothing else is accepted', async () => {
    await rec.POST(rreq({ transaction_id: TX, deliver: 'whatsapp' })); expect(calls[0]!.body.deliver).toBe('whatsapp');
    for (const b of [{ transaction_id: TX, deliver: 'email' }, { transaction_id: 'not-a-uuid', deliver: 'app' }, { deliver: 'app' }, {}, 'not json']) expect((await rec.POST(rreq(b as never))).status, JSON.stringify(b)).toBe(400);
    expect(calls).toHaveLength(1);
  });
  it('not logged in: 401; the admin\'s view: 403; another website: 403; not JSON: 415; the link to the WhatsApp side missing: 503', async () => {
    st.session = null; expect((await rec.POST(rreq({ transaction_id: TX, deliver: 'app' }))).status).toBe(401);
    st.session = session({ readOnly: true }); expect((await rec.POST(rreq({ transaction_id: TX, deliver: 'app' }))).status).toBe(403);
    st.session = session(); expect((await rec.POST(rreq({ transaction_id: TX, deliver: 'app' }, { origin: 'https://evil.example' }))).status).toBe(403);
    expect((await rec.POST(rreq('x', { 'content-type': 'text/plain' }))).status).toBe(415);
    delete process.env.BOT_URL; expect((await rec.POST(rreq({ transaction_id: TX, deliver: 'app' }))).status).toBe(503);
    expect(calls).toHaveLength(0);
  });
  it('a refusal (allowance, outside the 24-hour window) comes back with its reason; a failure says to try again', async () => {
    botAnswer = { status: 409, json: { ok: false, code: 'window', message: 'Say Hi on WhatsApp, then tap again.' } }; const a = await rec.POST(rreq({ transaction_id: TX, deliver: 'whatsapp' })); expect(a.status).toBe(409); expect((await a.json()).code).toBe('window');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); })); const f = await rec.POST(rreq({ transaction_id: TX, deliver: 'app' })); expect(f.status).toBe(502); expect((await f.json()).message).toMatch(/try again/);
  });
});

describe('the receipt button', () => {
  it('starts as one plain "Receipt" button: the print and WhatsApp choices appear once the receipt is made', () => {
    const h = renderToStaticMarkup(<ReceiptActions id="11111111-1111-1111-1111-111111111111" bot="2348000000000" />);
    expect(h).toContain('Receipt'); expect(h).not.toContain('Open / print receipt'); expect(h).not.toContain('Send to my WhatsApp');
  });
});


describe('correcting a saved entry', () => {
  const page = async (edit?: string) => { const { default: NewEntry } = await import('@/app/(app)/entry/page'); return renderToStaticMarkup(await NewEntry({ searchParams: Promise.resolve(edit ? { edit } : {}) })); };
  const ID = '11111111-1111-4111-8111-111111111111';
  const sale = { id: ID, tx_type: 'sale', description: '2 × Lace', category: 'Sales', quantity: 2, total_amount_ngn: 50000, amount_paid_ngn: 30000, payment_method: 'transfer', transaction_date: '2026-12-10T10:00:00Z', status: 'confirmed', tab_id: null, customers: { name: 'Femi Ade' } };
  it('editStart: a part-paid sale starts with what was saved; an expense likewise; a customer payment can not be corrected', async () => {
    const { editStart } = await import('@/lib/entryRules');
    expect(editStart(sale as never)).toMatchObject({ kind: 'sale', item: 'Lace', qty: '2', amount: '50000', paid: 'part', paidAmt: '30000', method: 'transfer', customer: 'Femi Ade', date: '2026-12-10' });
    expect(editStart({ ...sale, tx_type: 'expense', description: 'Fuel for generator', category: 'Fuel/Diesel', customers: null } as never)).toMatchObject({ kind: 'expense', category: 'Fuel/Diesel', note: 'Fuel for generator' });
    expect(editStart({ ...sale, amount_paid_ngn: 50000 } as never)!.paid).toBe('full'); expect(editStart({ ...sale, amount_paid_ngn: 0 } as never)!.paid).toBe('none');
    expect(editStart({ ...sale, tx_type: 'debt_repayment' } as never)).toBeNull();
  });
  it('a date just after midnight Lagos time starts on the Lagos day, not the day before', async () => {
    const { editStart } = await import('@/lib/entryRules');
    expect(editStart({ ...sale, transaction_date: '2026-12-10T23:30:00Z' } as never)!.date).toBe('2026-12-11');
  });
  it('the page for ?edit= starts with the saved values and a "correcting" note, only the matching kind, and the Save button says correction', async () => {
    st.session = session(); st.tx = sale; const h = await page(ID);
    expect(h).toContain('Correcting a saved entry'); expect(h).toContain('Save correction'); expect(h).toContain('value="Lace"'); expect(h).toContain('value="Femi Ade"'); expect(h).not.toContain('>Expense<'); expect(h).toContain('Correct an entry');
  });
  it('an entry saved together with others can be corrected on its own: the page says the others stay; stock bought or a customer payment in the same message makes it uncorrectable', async () => {
    st.session = session(); st.tx = { ...sale, batch_id: 'bt-1' };
    st.siblings = [{ id: ID, tx_type: 'sale', tab_id: null }, { id: '22222222-2222-4222-8222-222222222222', tx_type: 'expense', tab_id: null }];
    let h = await page(ID); expect(h).toContain('saved together with 1 other entry'); expect(h).toContain('Save correction');
    st.siblings = [{ id: ID, tx_type: 'sale', tab_id: null }, { id: 'x', tx_type: 'restock', tab_id: null }];
    h = await page(ID); expect(h).toContain('stock you bought'); expect(h).not.toContain('Save correction');
    st.siblings = [{ id: ID, tx_type: 'sale', tab_id: null }, { id: 'y', tx_type: 'debt_repayment', tab_id: null }];
    h = await page(ID); expect(h).toContain('a customer payment'); expect(h).not.toContain('Save correction');
    st.siblings = [];
  });
  it('an entry that can not be corrected (missing, a room bill, removed, a bad id) gets a plain message and no form', async () => {
    st.session = session();
    for (const [tx, id] of [[null, ID], [{ ...sale, tab_id: 't1' }, ID], [{ ...sale, status: 'undone' }, ID], [sale, 'not-an-id']] as const) { st.tx = tx as never; const h = await page(id); expect(h).toContain('can not be corrected here'); expect(h).not.toContain('Save correction'); }
  });
  it('sends the entry to replace to the WhatsApp side only when it is a real id', async () => {
    st.session = session(); st.tx = null;
    await POST(req({ request_id: 'req-12345678', entry: SALE, replace_transaction_id: ID })); expect(calls.at(-1)!.body.replace_transaction_id).toBe(ID);
    await POST(req({ request_id: 'req-12345679', entry: SALE, replace_transaction_id: 'x; drop table' })); expect(calls.at(-1)!.body.replace_transaction_id).toBeUndefined();
  });
});
