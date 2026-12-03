import { can, ownerOnlyReply } from '../lib/permissions.js';
import { readTable, TabularError, MAX_ROWS } from '../lib/tabular.js';
import { readCustomers } from '../lib/customerSheet.js';
import { reply, type Reply } from '../services/whatsapp.js';
import { proposeImport, type KV } from './records.js';
import type { Actor } from '../db/supabase.js';

/**
 * A customer list sent as a file (CSV or Excel). The owner's own customers move in with one message; the preview says exactly what will happen and
 * nothing is saved until Confirm. Owner only. Customers only for now (a file of products or debts is told so, never half-read).
 */
const SHEET_MIME = /csv|excel|spreadsheet|ms-excel|text\/plain|octet-stream/i;
const SHEET_NAME = /\.(csv|xlsx|xls|txt)$/i;

export const isSheetDocument = (d: { mime_type?: string; filename?: string } | undefined): boolean =>
  !!d && !d.mime_type?.startsWith('image/') && (SHEET_NAME.test(d.filename ?? '') || (!!d.mime_type && SHEET_MIME.test(d.mime_type) && !/pdf|word|zip/i.test(d.mime_type) && !d.filename));

const HOW = 'Send a file with a column of names, and a column of phone numbers if you have them. In Excel or Google Sheets: *File → Download → CSV*.';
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
  let read;
  try {
    const { data } = await fetchFile(doc.id);
    read = readCustomers(readTable(data, doc.filename));
  } catch (e) {
    if (e instanceof TabularError) return reply(actor.phone).text(...(WHY[e.message] ?? WHY.not_a_spreadsheet!));
    throw e;
  }
  if (read.looksLikeProducts) {
    return reply(actor.phone).text('That looks like a list of products, not customers.', 'I can read customer lists from a file today. Products are coming; for now type them, like _add stock: Rice 20 bags 45k each_.');
  }
  if (!read.items.length) return reply(actor.phone).text('I could not find customer names in that file.', HOW);
  return proposeImport(actor, kv, read.items, { file: doc.filename ?? 'your file', rows: read.rows, noName: read.noName, badPhone: read.badPhone });
}
