/** The accountant's Google Sheet: entries from a checked-out room carry the section and the room; every other entry leaves those two cells empty. */
import { describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x', GOOGLE_SHEETS_SA_JSON_B64: Buffer.from(JSON.stringify({ client_email: 'sheets@example.com', private_key: 'x' })).toString('base64') }); });
const calls = vi.hoisted(() => ({ append: [] as any[], update: [] as any[] }));
vi.mock('googleapis', () => ({ google: { auth: { GoogleAuth: class {} }, sheets: () => ({ spreadsheets: { values: { append: async (a: any) => { calls.append.push(a); }, update: async (a: any) => { calls.update.push(a); } } } }) } }));

import { appendLedgerRows, connectSheet } from '../services/googleSheets.js';

const row = (over: Record<string, unknown> = {}) => ({ id: 't1', transaction_date: '2026-12-18T10:00:00Z', tx_type: 'sale', description: '2 × jollof (Room 4)', category: 'Sales', quantity: 2, unit_price_ngn: 3000, total_amount_ngn: 6000, amount_paid_ngn: 6000, balance_due_ngn: 0, payment_method: 'cash', customers: { name: 'Mr Okon' }, ...over }) as never;

describe('the Sheet', () => {
  it('a checked-out room adds its section and room to the end of the row; an ordinary entry leaves them empty', async () => {
    await appendLedgerRows('sheet1', [row({ section: 'Food', tab_label: 'Room 4' }), row({ id: 't2', description: 'lace' })], 'Ngozi');
    const v = calls.append[0].requestBody.values;
    expect(calls.append[0].range).toBe('A:P');
    expect(v[0].slice(-3)).toEqual(['t1', 'Food', 'Room 4']); expect(v[1].slice(-3)).toEqual(['t2', '', '']);
    expect(v[0]).toHaveLength(16); expect(v[1]).toHaveLength(16);
  });
  it('the header names the two new columns, in the same place', async () => {
    await connectSheet('sheet1');
    expect(calls.update[0].range).toBe('A1:P1'); expect(calls.update[0].requestBody.values[0].slice(-3)).toEqual(['Txn ID', 'Section', 'Room']);
  });
});
