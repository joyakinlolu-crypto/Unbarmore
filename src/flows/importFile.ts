import { can, ownerOnlyReply } from '../lib/permissions.js';
import { readTable, TabularError, MAX_ROWS } from '../lib/tabular.js';
import { readCustomers } from '../lib/customerSheet.js';
import { looksLikeProductTable, readProducts } from '../lib/productSheet.js';
import { reply, type Reply } from '../services/whatsapp.js';
import { proposeImport, proposeProductImport, type KV } from './records.js';
import type { Actor } from '../db/supabase.js';

/**
 * A customer list sent as a file (CSV or Excel). The owner's own customers move in with one message; the preview says exactly what will happen and
 * nothing is saved until Confirm. Owner only. A file with price / cost / quantity columns is a PRODUCT list, anything else is read as customers.
 * (Debts from a file are not built: a debt written without a sale would make the books disagree.)
 */
const SHEET_MIME = /csv|excel|spreadsheet|ms-excel|text\/plain|octet-stream/i;
const SHEET_NAME = /\.(csv|xlsx|xls|txt)$/i;

export const isSheetDocument = (d: { mime_type?: string; filename?: string } | undefined): boolean =>
  !!d && !d.mime_type?.startsWith('image/') && (SHEET_NAME.test(d.filename ?? '') || (!!d.mime_type && SHEET_MIME.test(d.mime_type) && !/pdf|word|zip/i.test(d.mime_type) && !d.filename));

const HOW = 'Customers: a column of names, and of phone numbers if you have them. Products: a header row like *Product, Price, Cost, Quantity*. In Excel or Google Sheets: *File → Download → CSV*. Only have a notebook? Send *IMPORT PHOTO*, then a photo of the page.';
const WHY: Record<string, string[]> = {
  too_big: ['That file is too big for me (the limit is 2 MB).', 'Split it into smaller files and send them one by one.'],
  too_many_rows: [`That file has more than ${MAX_ROWS.toLocaleString('en-NG')} rows.`, 'Split it into smaller files and send them one by one.'],
  not_a_spreadsheet: ['I could not open that file.', HOW],
  old_excel: ['That is an old Excel file (.xls), which I cannot read.', 'Open it and save as *.xlsx* or *CSV*, then send it again.'],
};

export async function importFileReply(
  actor: Actor, kv: KV, doc: { id: string; filename?: string; mime_type?: string }, fetchFile: (id: string) => Promise<{ data: Buffer }>,
): Promise<Reply> {
  if (!can(actor, 'record_clients')) return ownerOnlyReply(actor, 'record_clients');       // owner only: checked before the file is even downloaded
  let table;
  try {
    const { data } = await fetchFile(doc.id);
    table = readTable(data, doc.filename);
  } catch (e) {
    if (e instanceof TabularError) return reply(actor.phone).text(...(WHY[e.message] ?? WHY.not_a_spreadsheet!));
    throw e;
  }
  if (looksLikeProductTable(table)) {
    if (!can(actor, 'set_products')) return ownerOnlyReply(actor, 'set_products');
    const p = readProducts(table);
    if (!p.items.length) return reply(actor.phone).text('That looks like a product list, but I could not find a column with product names.', 'It needs a header row like: *Product, Price, Cost, Quantity*.');
    return proposeProductImport(actor, kv, p.items, { file: doc.filename ?? 'your file', rows: p.rows, noName: p.noName, unreadable: p.unreadable, costAbovePrice: p.costAbovePrice });
  }
  const read = readCustomers(table);
  if (read.looksLikeProducts) return reply(actor.phone).text('That looks like a list of things I cannot sort into customers or products.', HOW);
  if (!read.items.length) return reply(actor.phone).text('I could not find customer names in that file.', HOW);
  return proposeImport(actor, kv, read.items, { file: doc.filename ?? 'your file', rows: read.rows, noName: read.noName, badPhone: read.badPhone });
}
