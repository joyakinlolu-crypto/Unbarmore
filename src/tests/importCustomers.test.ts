import { beforeEach, describe, expect, it, vi } from 'vitest';
import { zipSync, strToU8 } from 'fflate';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});

type Row = Record<string, any>;
const h = vi.hoisted(() => ({ customers: [] as Row[], n: 0, failBulkInsert: false, log: [] as string[] }));
vi.mock('../db/supabase.js', () => {
  const nk = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  function q(table: string) {
    const f: [string, 'eq' | 'in', any][] = []; let op = 'select', payload: any, wantRows = false;
    const run = () => {
      const rows = h.customers.filter((r) => f.every(([c, k, v]) => (k === 'eq' ? r[c] === v : (v as any[]).includes(r[c]))));
      if (op === 'insert') {
        h.log.push(`insert ${payload.length}`);
        if (h.failBulkInsert && payload.length > 1) return { data: null, error: { code: '23505', message: 'dup' } };
        const made = payload.map((p: Row) => ({ id: `c${++h.n}`, name_key: nk(p.name), ...p }));
        h.customers.push(...made); return { data: made, error: null };
      }
      if (op === 'update') { rows.forEach((r) => Object.assign(r, payload)); h.log.push(`update ${rows.length}`); return { data: null, error: null }; }
      if (op === 'delete') { h.log.push(`delete ${rows.length}`); h.customers = h.customers.filter((r) => !rows.includes(r)); return { data: null, error: null }; }
      return { data: rows, error: null };
    };
    const p: any = new Proxy({}, { get(_t, k: string) {
      if (k === 'then') return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
      if (k === 'eq') return (c: string, v: any) => { f.push([c, 'eq', v]); return p; };
      if (k === 'in') return (c: string, v: any[]) => { f.push([c, 'in', v]); return p; };
      if (k === 'insert' || k === 'update' || k === 'delete') return (a?: any) => { op = k; payload = Array.isArray(a) ? a : a; return p; };
      if (k === 'single' || k === 'maybeSingle') return () => Promise.resolve({ ...run(), data: run().data?.[0] ?? null });
      return () => p; } });
    void table; void wantRows; return p;
  }
  return {
    db: { from: (t: string) => q(t) },
    upsertCustomer: async (b: string, name: string) => { const ex = h.customers.find((c) => c.business_id === b && c.name_key === nk(name)); if (ex) return ex.id; const r = { id: `c${++h.n}`, business_id: b, name, name_key: nk(name), phone_number: null }; h.customers.push(r); return r.id; },
    upsertProduct: async () => ({ id: 'p' }),
  };
});

import { parseCsv, parseXlsx, readTable, TabularError } from '../lib/tabular.js';
import { readCustomers } from '../lib/customerSheet.js';
import { confirmAction, undoAction, type KV } from '../flows/records.js';
import { importFileReply, isSheetDocument } from '../flows/importFile.js';

const BID = 'biz-1', OWNER = '2348000000001';
const actor = (staff = false) => ({ isStaff: staff, phone: staff ? '2348000000002' : OWNER, user: { id: 'u' }, business: { id: BID, subscription_tier: 'starter_5k', staff_can_record_expenses_and_restock: false } }) as never;
const store = new Map<string, string>();
const kv: KV = { async set(k, v) { store.set(k, v); return 'OK'; }, async getdel(k) { const v = store.get(k) ?? null; store.delete(k); return v; } };
const file = (text: string | Buffer, filename = 'customers.csv') => ({ doc: { id: 'm1', filename, mime_type: 'text/csv' }, fetch: async () => ({ data: Buffer.isBuffer(text) ? text : Buffer.from(text, 'utf8') }) });
const body = (r: { toPayload(): any }) => JSON.stringify(r.toPayload());
const tokenOf = (r: { toPayload(): any }) => /ACTOK:(\w+)/.exec(body(r))![1]!;

beforeEach(() => { h.customers = []; h.n = 0; h.failBulkInsert = false; h.log = []; store.clear(); });

function xlsx(rows: (string | number)[][]) {
  const strings: string[] = [];
  const sheet = rows.map((r, i) => `<row r="${i + 1}">${r.map((v, j) => {
    const ref = `${String.fromCharCode(65 + j)}${i + 1}`;
    if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
    strings.push(v); return `<c r="${ref}" t="s"><v>${strings.length - 1}</v></c>`;
  }).join('')}</row>`).join('');
  return Buffer.from(zipSync({
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet><sheetData>${sheet}</sheetData></worksheet>`),
    'xl/sharedStrings.xml': strToU8(`<sst>${strings.map((s) => `<si><t>${s.replace(/&/g, '&amp;')}</t></si>`).join('')}</sst>`),
  }));
}

describe('reading the file', () => {
  it('CSV: quotes, commas inside names, semicolons, tabs, a leading BOM and blank lines', () => {
    expect(parseCsv('﻿Name,Phone\r\n"Obi, Chika",0803\r\n\r\n"say ""hi""",0805\r\n')).toEqual([['Name', 'Phone'], ['Obi, Chika', '0803'], ['say "hi"', '0805']]);
    expect(parseCsv('Name;Phone\nAda;0803')).toEqual([['Name', 'Phone'], ['Ada', '0803']]);
    expect(parseCsv('Name\tPhone\nAda\t0803')).toEqual([['Name', 'Phone'], ['Ada', '0803']]);
  });
  it('Excel .xlsx: names, phone numbers written as numbers, and special characters', () => {
    const t = parseXlsx(xlsx([['Name', 'Phone'], ['Ada & Sons', 8031234567], ['Femi', '08051234567']]));
    expect(t).toEqual([['Name', 'Phone'], ['Ada & Sons', '8031234567'], ['Femi', '08051234567']]);
  });
  it('the format is decided by the file, not its name; an old .xls, a broken zip and a huge file are refused politely', () => {
    expect(readTable(xlsx([['Name'], ['Ada']]), 'customers.csv')).toEqual([['Name'], ['Ada']]);
    expect(() => readTable(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0]), 'x.xls')).toThrow(TabularError);
    expect(() => readTable(Buffer.from('PK\x03\x04garbage'), 'x.xlsx')).toThrow(TabularError);
    expect(() => readTable(Buffer.alloc(2 * 1024 * 1024 + 1), 'x.csv')).toThrow(/too_big/);
    expect(() => parseCsv(Array.from({ length: 3100 }, (_v, i) => `Name${i}`).join('\n'))).toThrow(/too_many_rows/);
  });
});

describe('finding the name and phone columns', () => {
  const rd = (rows: string[][]) => readCustomers(rows);
  it('headers in the many ways people write them', () => {
    for (const head of [['Customer Name', 'Phone'], ['name', 'Mobile'], ['Full Name', 'WhatsApp'], ['Client', 'Tel'], ['Names', 'Phone Number']]) {
      const r = rd([head, ['Ada Obi', '08031234567'], ['Femi', '0805 123 4567']]);
      expect(r.items, head.join()).toEqual([{ name: 'Ada Obi', phone: '2348031234567' }, { name: 'Femi', phone: '2348051234567' }]);
    }
  });
  it('first name + last name columns, and the columns in any order', () => {
    expect(rd([['Phone', 'First Name', 'Surname'], ['08031234567', 'Ada', 'Obi']]).items).toEqual([{ name: 'Ada Obi', phone: '2348031234567' }]);
  });
  it('no header row at all: a column of names and a column of numbers', () => {
    expect(rd([['Ada Obi', '08031234567'], ['Femi Bello', '08051234567'], ['Kalu', '']]).items.map((i) => i.name)).toEqual(['Ada Obi', 'Femi Bello', 'Kalu']);
  });
  it('names only is fine; rows with no name and unreadable numbers are counted, not lost silently', () => {
    const r = rd([['Name', 'Phone'], ['Ada', '12'], ['', '08031234567'], ['Femi', '']]);
    expect(r.items).toEqual([{ name: 'Ada', phone: null }, { name: 'Femi', phone: null }]); expect(r.noName).toBe(1); expect(r.badPhone).toBe(1);
  });
  it('a product list is recognised and not read as customers', () => {
    expect(rd([['Item', 'Price', 'Qty'], ['Rice', '45000', '20']]).looksLikeProducts).toBe(true);
  });
});

describe('sending a file to the bot', () => {
  it('which files count: sheets yes, pictures and PDFs no', () => {
    expect(isSheetDocument({ filename: 'a.csv', mime_type: 'text/csv' })).toBe(true); expect(isSheetDocument({ filename: 'a.xlsx' })).toBe(true);
    expect(isSheetDocument({ mime_type: 'image/jpeg' })).toBe(false); expect(isSheetDocument({ filename: 'a.pdf', mime_type: 'application/pdf' })).toBe(false);
  });
  it('preview first: counts, a sample, nothing saved until Confirm', async () => {
    h.customers = [{ id: 'old', business_id: BID, name: 'Ada Obi', name_key: 'ada obi', phone_number: null }];
    const f = file('Name,Phone\nAda Obi,08031234567\nFemi Bello,08051234567\nKalu,\n,0802\nfemi bello,08051234567\n');
    const r = await importFileReply(actor(), kv, f.doc, f.fetch);
    const b = body(r);
    expect(b).toMatch(/I read 3 customers from customers\.csv/); expect(b).toMatch(/2 new/); expect(b).toMatch(/1 already on your list/); expect(b).toMatch(/1 row skipped/); expect(b).toMatch(/1 repeated name/);
    expect(b).toMatch(/Add 2 new/); expect(h.customers).toHaveLength(1);
  });
  it('Confirm adds the new ones, adds a missing phone to an existing one, never duplicates or renames, and Undo restores it all', async () => {
    h.customers = [{ id: 'old', business_id: BID, name: 'Ada Obi', name_key: 'ada obi', phone_number: null }];
    const f = file('Name,Phone\nAda Obi,08031234567\nFemi Bello,08051234567\nKalu,\n');
    const tk = tokenOf(await importFileReply(actor(), kv, f.doc, f.fetch));
    const done = body(await confirmAction(actor(), kv, tk));
    expect(done).toMatch(/3 customers on your list/);
    expect(h.customers.map((c) => c.name).sort()).toEqual(['Ada Obi', 'Femi Bello', 'Kalu']);
    expect(h.customers.find((c) => c.id === 'old')!.phone_number).toBe('2348031234567');
    expect(h.customers.find((c) => c.name === 'Femi Bello')!.phone_number).toBe('2348051234567');
    const undo = /ACTUNDO:(\w+)/.exec(done)![1]!;
    await undoAction(actor(), kv, undo);
    expect(h.customers.map((c) => c.name)).toEqual(['Ada Obi']); expect(h.customers[0]!.phone_number).toBeNull();
  });
  it('a phone number the owner already had is replaced by the file, and Undo puts the old one back', async () => {
    h.customers = [{ id: 'old', business_id: BID, name: 'Ada Obi', name_key: 'ada obi', phone_number: '2348099999999' }];
    const f = file('Name,Phone\nAda Obi,08031234567\n');
    const tk = tokenOf(await importFileReply(actor(), kv, f.doc, f.fetch));
    const done = body(await confirmAction(actor(), kv, tk));
    expect(h.customers[0]!.phone_number).toBe('2348031234567');
    await undoAction(actor(), kv, /ACTUNDO:(\w+)/.exec(done)![1]!);
    expect(h.customers[0]!.phone_number).toBe('2348099999999');
  });
  it('a double tap on Confirm applies once', async () => {
    const f = file('Name\nAda\nFemi\n');
    const tk = tokenOf(await importFileReply(actor(), kv, f.doc, f.fetch));
    await confirmAction(actor(), kv, tk); const again = body(await confirmAction(actor(), kv, tk));
    expect(h.customers).toHaveLength(2); expect(again).toMatch(/expired or was already handled/);
  });
  it('a big file goes in chunks, not one customer at a time (1,000 customers = 5 saves of 200)', async () => {
    const f = file('Name,Phone\n' + Array.from({ length: 1000 }, (_v, i) => `Customer ${i} Obi,0803${String(1000000 + i).slice(1)}`).join('\n'));
    const tk = tokenOf(await importFileReply(actor(), kv, f.doc, f.fetch));
    h.log = [];
    expect(body(await confirmAction(actor(), kv, tk))).toMatch(/1000 new customers added/);
    expect(h.customers).toHaveLength(1000); expect(h.log.filter((l) => l.startsWith('insert'))).toEqual(Array(5).fill('insert 200'));
  });
  it('if a bulk save collides with a customer added at the same moment, it falls back to one at a time and still saves everyone once', async () => {
    const f = file('Name\nAda\nFemi\nKalu\n');
    const tk = tokenOf(await importFileReply(actor(), kv, f.doc, f.fetch));
    h.failBulkInsert = true;
    await confirmAction(actor(), kv, tk);
    expect(h.customers.map((c) => c.name).sort()).toEqual(['Ada', 'Femi', 'Kalu']);
  });
  it("one shop's import never touches another shop's customers", async () => {
    h.customers = [{ id: 'x', business_id: 'other-shop', name: 'Ada', name_key: 'ada', phone_number: null }];
    const f = file('Name,Phone\nAda,08031234567\n');
    const tk = tokenOf(await importFileReply(actor(), kv, f.doc, f.fetch));
    expect(body(await importFileReply(actor(), kv, f.doc, f.fetch))).toMatch(/1 new/);
    await confirmAction(actor(), kv, tk);
    expect(h.customers.find((c) => c.business_id === 'other-shop')!.phone_number).toBeNull(); expect(h.customers.filter((c) => c.business_id === BID)).toHaveLength(1);
  });
  it('staff are refused before the file is even downloaded', async () => {
    let downloaded = false; const f = file('Name\nAda\n');
    const r = await importFileReply(actor(true), kv, f.doc, async () => { downloaded = true; return f.fetch(); });
    expect(downloaded).toBe(false); expect(body(r)).toMatch(/owner/i); expect(h.customers).toHaveLength(0);
  });
  it('bad files get a plain explanation and change nothing', async () => {
    for (const [content, name, expected] of [[Buffer.from('PK\x03\x04garbage'), 'a.xlsx', /could not open/], [Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), 'a.xls', /old Excel/], ['Price,Qty\n5,6', 'p.csv', /column with product names/], ['', 'n.csv', /could not find customer names/]] as const) {
      const f = file(content as never, name);
      expect(body(await importFileReply(actor(), kv, f.doc, f.fetch)), name).toMatch(expected);
    }
    expect(h.customers).toHaveLength(0);
  });
  it('spreadsheet formulas in a name are kept as plain text and are never run (a customer called =SUM(A1) is just a name)', async () => {
    const f = file('Name\n=HYPERLINK("http://x")\nAda\n');
    const tk = tokenOf(await importFileReply(actor(), kv, f.doc, f.fetch));
    await confirmAction(actor(), kv, tk);
    expect(h.customers.map((c) => c.name)).toContain('=HYPERLINK("http://x")');
  });
});
