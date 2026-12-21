/** Adding customers and products from the app: what the owner types is read in plain ways, the web side only forwards to the WhatsApp side (business and person from the LOGIN), and the screen shows the check-then-save steps. */
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.JWT_SECRET = 'x'.repeat(40); process.env.SUPABASE_URL = 'http://x.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'x'; process.env.WHATSAPP_DISPLAY_NUMBER = '2348000000000'; });
vi.mock('server-only', () => ({}));
const st = vi.hoisted(() => ({ session: null as null | Record<string, unknown> }));
vi.mock('@/lib/auth', () => ({ getSession: async () => st.session, requireSession: async () => st.session }));

import { NextRequest } from 'next/server';
import { POST } from '@/app/api/import/route';
import ImportForm from '@/components/ImportForm';
import { customersFromTable, money, parseCustomerLines, parseProductLines, productsFromTable, resetImportBrake, tooManyImportTries } from '@/lib/importRules';

describe('reading what is typed: customers', () => {
  it('a name, with or without a phone number in any common shape', () => {
    const r = parseCustomerLines('Femi Ade 08031234567\nMama Tunde, 0805 123 4567\nKalu Obi\n+234 803 111 2222 Ngozi\n\n  ');
    expect(r.rows).toEqual([{ name: 'Femi Ade', phone: '08031234567' }, { name: 'Mama Tunde', phone: '08051234567' }, { name: 'Kalu Obi' }, { name: 'Ngozi', phone: '+2348031112222' }]);
    expect(r.unread).toEqual([]);
  });
  it('a line that is only a number or a single letter is reported, never guessed', () => {
    const r = parseCustomerLines('08031234567\nx\nAda Eze');
    expect(r.rows).toEqual([{ name: 'Ada Eze' }]); expect(r.unread).toEqual(['08031234567', 'x']);
  });
  it('more than 500 lines: the first 500 are kept and it says so', () => {
    const r = parseCustomerLines(Array.from({ length: 520 }, (_v, i) => `Customer ${String.fromCharCode(65 + (i % 26))}${i}`).join('\n'));
    expect(r.rows).toHaveLength(500); expect(r.tooMany).toBe(true);
  });
});

describe('reading what is typed: products', () => {
  it('name, price, cost, stock, with k and naira signs', () => {
    expect(parseProductLines('Honey 500ml, 5000, 3000, 12\nLace, 15k, ₦10,000, 40\nBraiding, 15000').rows).toEqual([
      { name: 'Honey 500ml', price: 5000, cost: 3000, quantity: 12 }, { name: 'Lace', price: 15000, cost: 10000, quantity: 40 }, { name: 'Braiding', price: 15000 }]);
  });
  it('a thousands comma is not a separator: "Lace, 5,000, 3,000, 1,200"', () => {
    expect(parseProductLines('Lace, 5,000, 3,000, 1,200').rows).toEqual([{ name: 'Lace', price: 5000, cost: 3000, quantity: 1200 }]);
  });
  it('"Lace 15000" with no comma is a name and a price', () => {
    expect(parseProductLines('Lace 15000\nGele: 5k').rows).toEqual([{ name: 'Lace', price: 15000 }, { name: 'Gele', price: 5000 }]);
  });
  it('a line with no number, or a number that is not a number, is reported and left out', () => {
    const r = parseProductLines('Honey\nLace, cheap\nGele, 5k, abc');
    expect(r.rows).toEqual([]); expect(r.unread).toHaveLength(3);
  });
  it('money words', () => { expect([money('5k'), money('1.5m'), money('₦2,500'), money('NGN 700'), money('free'), money('0')]).toEqual([5000, 1_500_000, 2500, 700, undefined, undefined]); });
});

describe('a line typed without commas (the way it was misread before)', () => {
  it('"Honey 250ml 7000 3500": the numbers at the end are the price and the cost; "250ml" stays in the name', () => {
    expect(parseProductLines('Honey 250ml 7000 3500\nHoney 500ml 12,000 5500').rows).toEqual([{ name: 'Honey 250ml', price: 7000, cost: 3500 }, { name: 'Honey 500ml', price: 12000, cost: 5500 }]);
  });
  it('a number at the start of the name stays in the name: "1 Acre of palm plantation 5,000,000 3,000,000"', () => {
    expect(parseProductLines('1 Acre of palm plantation 5,000,000 3,000,000').rows).toEqual([{ name: '1 Acre of palm plantation', price: 5_000_000, cost: 3_000_000 }]);
  });
  it('three numbers at the end are price, cost and stock', () => { expect(parseProductLines('Lace 15k 10k 40').rows).toEqual([{ name: 'Lace', price: 15000, cost: 10000, quantity: 40 }]); });
  it('a name that is only numbers is not a product', () => { expect(parseProductLines('5000 3000').rows).toEqual([]); });
});

describe('the typing table', () => {
  const P = (o: Partial<{ name: string; price: string; cost: string; qty: string }>) => ({ name: '', price: '', cost: '', qty: '', ...o });
  it('products: each column is read as its own column, so nothing is mistaken for something else', () => {
    const r = productsFromTable([P({ name: 'Honey 250ml', price: '7,000', cost: '3500', qty: '12' }), P({ name: '1 Acre of palm plantation', price: '5,000,000', cost: '3,000,000' }), P({}), P({ name: 'Lace', price: '15k' })]);
    expect(r.problems).toEqual([]); expect(r.rows).toEqual([{ name: 'Honey 250ml', price: 7000, cost: 3500, quantity: 12 }, { name: '1 Acre of palm plantation', price: 5_000_000, cost: 3_000_000 }, { name: 'Lace', price: 15000 }]);
  });
  it('products: empty rows are ignored; a row with numbers but no name, a number that is not a number, or a name with nothing else is reported by its row number', () => {
    const r = productsFromTable([P({ price: '5000' }), P({ name: 'Gele', price: 'cheap' }), P({ name: 'Honey' }), P({ name: 'Lace', cost: '3k' })]);
    expect(r.rows).toEqual([{ name: 'Lace', cost: 3000 }]);
    expect(r.problems).toEqual(['Row 1: write the product name.', expect.stringContaining('Row 2 (Gele)'), expect.stringContaining('Row 3 (Honey): add at least')]);
  });
  it('customers: name and optional phone; a phone that does not look like one is reported, not saved', () => {
    const r = customersFromTable([{ name: 'Femi Ade', phone: '0803 123 4567' }, { name: 'Kalu Obi', phone: '' }, { name: '', phone: '' }, { name: 'Ada Eze', phone: '12345' }, { name: '', phone: '08031234567' }]);
    expect(r.rows).toEqual([{ name: 'Femi Ade', phone: '08031234567' }, { name: 'Kalu Obi' }]); expect(r.problems).toEqual([expect.stringContaining('Row 4 (Ada Eze)'), 'Row 5: write the customer\'s name.']);
  });
});

const OLD = { ...process.env };
const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
let botAnswer: { status: number; json: unknown } = { status: 200, json: { ok: true, kind: 'customers', total: 1, fresh: 1, existing: 0, changes: 0, sample: ['Femi'], warnings: [], rows: [{ name: 'Femi' }], secret_field: 'x' } };
const session = (o: Record<string, unknown> = {}) => ({ sub: 'user-0001', business_id: 'business-0001', role: 'owner', business: { id: 'business-0001' }, ...o });
const req = (body: unknown, headers: Record<string, string> = {}) => new NextRequest('https://unbarmore.vercel.app/api/import', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
beforeEach(() => {
  process.env.BOT_URL = 'https://bot.example.com/'; process.env.INTERNAL_ALERT_KEY = 'k'.repeat(24); calls.length = 0; st.session = session(); resetImportBrake();
  botAnswer = { status: 200, json: { ok: true, kind: 'customers', total: 1, fresh: 1, existing: 0, changes: 0, sample: ['Femi'], warnings: [], rows: [{ name: 'Femi' }], secret_field: 'x' } };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => { calls.push({ url, headers: init.headers, body: JSON.parse(init.body) }); return { ok: botAnswer.status < 400, status: botAnswer.status, json: async () => botAnswer.json } as Response; }));
});
afterEach(() => { process.env = { ...OLD }; vi.unstubAllGlobals(); });

describe('POST /api/import', () => {
  it('forwards a preview with the business and person from the LOGIN, never from the request, and passes on only what the page needs', async () => {
    const r = await POST(req({ action: 'preview', kind: 'customers', rows: [{ name: 'Femi' }], business_id: 'someone-else', user_id: 'x' }));
    expect(r.status).toBe(200); const j = await r.json(); expect(j).toMatchObject({ ok: true, fresh: 1 }); expect(j.secret_field).toBeUndefined();
    expect(calls[0]!.url).toBe('https://bot.example.com/internal/import'); expect(calls[0]!.headers['x-internal-key']).toBe('k'.repeat(24));
    expect(calls[0]!.body).toEqual({ business_id: 'business-0001', user_id: 'user-0001', action: 'preview', kind: 'customers', rows: [{ name: 'Femi' }] });
  });
  it('commit needs a proper request id; undo needs an 8-character token; a file needs a name and content', async () => {
    expect((await POST(req({ action: 'commit', kind: 'products', rows: [{ name: 'Lace', price: 5 }] }))).status).toBe(400);
    expect((await POST(req({ action: 'commit', kind: 'products', rows: [{ name: 'Lace', price: 5 }], request_id: 'bad id!' }))).status).toBe(400);
    expect((await POST(req({ action: 'commit', kind: 'products', rows: [{ name: 'Lace', price: 5 }], request_id: 'req-12345678' }))).status).toBe(200);
    expect((await POST(req({ action: 'undo', undo_token: 'nothex!!' }))).status).toBe(400);
    expect((await POST(req({ action: 'undo', undo_token: 'abcdef01' }))).status).toBe(200);
    expect((await POST(req({ action: 'preview_file', filename: 'a.csv' }))).status).toBe(400);
    expect((await POST(req({ action: 'preview_file', filename: 'a.csv', data_base64: 'x'.repeat(3_000_001) }))).status).toBe(400);
    expect((await POST(req({ action: 'preview_file', filename: 'a.csv', data_base64: 'QQ==' }))).status).toBe(200);
  });
  it('not logged in: 401. Admin read-only view: 403. Another website: 403. Not JSON: 415. A bad action or kind: 400. None of those reach the bot', async () => {
    st.session = null; expect((await POST(req({ action: 'preview', kind: 'customers', rows: [] }))).status).toBe(401);
    st.session = session({ readOnly: true }); expect((await POST(req({ action: 'preview', kind: 'customers', rows: [] }))).status).toBe(403);
    st.session = session(); expect((await POST(req({ action: 'preview', kind: 'customers', rows: [] }, { origin: 'https://evil.example' }))).status).toBe(403);
    expect((await POST(req('x', { 'content-type': 'text/plain' }))).status).toBe(415);
    for (const b of [{ action: 'wipe' }, { action: 'preview', kind: 'orders', rows: [] }, { action: 'preview', kind: 'customers' }, 'not json', null]) expect((await POST(req(b as never))).status, JSON.stringify(b)).toBe(400);
    expect(calls).toHaveLength(0);
  });
  it('the bot not set up: a plain message. The bot down: "nothing was saved". A refusal keeps its reason and status', async () => {
    delete process.env.BOT_URL; expect((await POST(req({ action: 'preview', kind: 'customers', rows: [] }))).status).toBe(503);
    process.env.BOT_URL = 'https://bot.example.com'; botAnswer = { status: 502, json: null };
    const down = await POST(req({ action: 'preview', kind: 'customers', rows: [] })); expect(down.status).toBe(502); expect((await down.json()).message).toMatch(/Nothing was saved/);
    botAnswer = { status: 409, json: { ok: false, code: 'empty', message: 'I could not find any customer names.' } };
    const nope = await POST(req({ action: 'preview', kind: 'customers', rows: [] })); expect(nope.status).toBe(409); expect(await nope.json()).toMatchObject({ code: 'empty' });
    botAnswer = { status: 401, json: { ok: false } }; expect((await POST(req({ action: 'preview', kind: 'customers', rows: [] }))).status).toBe(502);   // a key problem is never shown as the owner's
  });
  it('more than 30 tries in a minute is refused', () => { for (let i = 0; i < 30; i++) expect(tooManyImportTries('b')).toBe(false); expect(tooManyImportTries('b')).toBe(true); });
});

describe('the screen', () => {
  it('opens on a customers TABLE (name, phone), with Check my list, and the paste box and file upload tucked under "long list"', () => {
    const h = renderToStaticMarkup(<ImportForm />);
    for (const w of ['Customers', 'Products', 'Customer name', 'Phone (optional)', 'Check my list', 'Add more rows', 'Have a long list?', 'Choose a file']) expect(h).toContain(w);
    expect((h.match(/aria-label="Customer \d"/g) ?? []).length).toBe(5);
  });
  it('the products TABLE has a column for each thing, says what each means, and starts with a worked example row', () => {
    const h = renderToStaticMarkup(<ImportForm initial="products" />);
    for (const w of ['>Product<', 'Selling price ₦', 'Cost price ₦', '>In stock<', 'what the customer pays', 'what one costs you', 'placeholder="Honey 500ml"', 'placeholder="12,000"', 'placeholder="5,500"']) expect(h).toContain(w);
    expect((h.match(/aria-label="Product \d"/g) ?? []).length).toBe(5);
  });
  it('"Add my cost prices": the products with no cost are already in the table with their price and stock, and the cost column is empty', () => {
    const h = renderToStaticMarkup(<ImportForm initial="products" prefill={[{ name: 'Lace', price: '15000', cost: '', qty: '40' }, { name: 'Gele', price: '5000', cost: '', qty: '' }]} />);
    expect(h).toContain('These products have no cost price yet'); expect(h).toContain('value="Lace"'); expect(h).toContain('value="15000"'); expect(h).toContain('value="40"'); expect(h).toContain('value="Gele"');
    expect((h.match(/aria-label="Product \d"/g) ?? []).length).toBe(4);   // the two products and two empty rows
  });
});
