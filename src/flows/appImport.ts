/**
 * Adding customers and products from the web app: one at a time, a typed list, or a CSV / Excel file. The app asks the WhatsApp side to do it so the rules are the SAME
 * as on WhatsApp (the same file readers, the same clean-up, the same "someone already on the list is never duplicated", the same Undo). Owner only.
 *   preview  → reads and counts what WOULD happen; nothing is saved
 *   commit   → saves (once per request_id); gives back an Undo token valid for 10 minutes
 *   undo     → puts it back as it was
 * This only sets the list and the numbers. It is never counted as a sale or a purchase, and nobody is messaged.
 */
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { claimOutbound, db, releaseOutbound, resolveOwnerActor } from '../db/supabase.js';
import { newToken, undoKey } from '../lib/pendingKeys.js';
import { readCustomers } from '../lib/customerSheet.js';
import { looksLikeProductTable, readProducts } from '../lib/productSheet.js';
import { MAX_FILE_BYTES, MAX_ROWS, readTable, TabularError } from '../lib/tabular.js';
import { applyClients, applyProducts, cleanClients, cleanProducts, revertClients, revertProducts, UNDO_TTL_S, type ClientItem, type ProductItem, type ProductUndoRow } from './records.js';

export interface ImportKV { set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>; getdel(key: string): Promise<string | null> }

const MAX_ITEMS = MAX_ROWS;
const nameKey = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const chunks = <T,>(a: T[], n = 200): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_v, i) => a.slice(i * n, (i + 1) * n));
const num = z.number().finite().optional();

/** One line, for either list (a customer line uses name and phone; a product line uses name, price, cost and quantity). */
const Row = z.object({ name: z.string().max(100), phone: z.string().max(30).nullish(), price: num, cost: num, quantity: num });
const Base = { business_id: z.string().min(8).max(64), user_id: z.string().min(8).max(64) };
const Kind = z.enum(['customers', 'products']);

export const AppImportRequestSchema = z.discriminatedUnion('action', [
  z.object({ ...Base, action: z.literal('preview'), kind: Kind, rows: z.array(Row).max(MAX_ITEMS) }),
  z.object({ ...Base, action: z.literal('preview_file'), filename: z.string().max(120), data_base64: z.string().max(3_200_000) }),
  z.object({ ...Base, action: z.literal('commit'), request_id: z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/), kind: Kind, rows: z.array(Row).min(1).max(MAX_ITEMS) }),
  z.object({ ...Base, action: z.literal('undo'), undo_token: z.string().regex(/^[0-9a-f]{8}$/) }),
]);

export interface ImportPreview {
  ok: true; kind: 'customers' | 'products'; total: number; fresh: number; existing: number; changes: number; withPhone: number; withPrice: number; withCost: number; withStock: number;
  skipped: number; warnings: string[]; sample: string[];
  /** The cleaned lines, sent back unchanged to save. The server cleans them again when saving. */
  rows: { name: string; phone?: string | null; price?: number; cost?: number; quantity?: number }[];
}
export type ImportResult =
  | ImportPreview
  | { ok: true; saved: true; kind: 'customers' | 'products'; created: number; existing: number; updated: number; phones: number; undo_token: string | null; message: string; already?: boolean }
  | { ok: true; undone: true; message: string }
  | { ok: false; code: 'invalid' | 'empty' | 'too_big' | 'not_a_table' | 'expired' | 'not_allowed' | 'failed'; message: string };

const fail = (code: Extract<ImportResult, { ok: false }>['code'], message: string): ImportResult => ({ ok: false, code, message });
const ngn = (n: number) => `₦${Math.round(n).toLocaleString('en-NG')}`;

const toClients = (rows: unknown[]): ClientItem[] => cleanClients(rows.map((r) => ({ name: String((r as { name?: unknown }).name ?? ''), phone: (r as { phone?: string | null }).phone ?? undefined })));
const toProducts = (rows: unknown[]): ProductItem[] => cleanProducts(rows.map((r) => {
  const x = r as { name?: unknown; price?: number; cost?: number; quantity?: number };
  return { name: String(x.name ?? ''), selling_price_ngn: x.price, cost_price_ngn: x.cost, quantity: x.quantity };
}));

async function existingClients(businessId: string, items: ClientItem[]) {
  const have = new Map<string, string | null>();
  for (const part of chunks(items)) {
    const { data } = await db.from('customers').select('name_key, phone_number').eq('business_id', businessId).in('name_key', part.map((i) => nameKey(i.name)));
    for (const c of data ?? []) have.set(c.name_key as string, (c.phone_number as string | null) ?? null);
  }
  return have;
}
async function existingProducts(businessId: string, items: ProductItem[]) {
  const have = new Map<string, { stock_qty: number; cost_price_ngn: number; selling_price_ngn: number }>();
  for (const part of chunks(items)) {
    const { data } = await db.from('products').select('name_key, stock_qty, cost_price_ngn, selling_price_ngn').eq('business_id', businessId).in('name_key', part.map((i) => nameKey(i.name)));
    for (const r of data ?? []) have.set(r.name_key as string, r as never);
  }
  return have;
}

export async function previewClients(businessId: string, items: ClientItem[], skipped = 0, extra: string[] = []): Promise<ImportResult> {
  if (!items.length) return fail('empty', 'I could not find any customer names. Each line needs a name (and a phone number if you have it).');
  const have = await existingClients(businessId, items);
  const fresh = items.filter((i) => !have.has(nameKey(i.name))).length;
  const phones = items.filter((i) => i.phone && have.has(nameKey(i.name)) && have.get(nameKey(i.name)) !== i.phone).length;
  return {
    ok: true, kind: 'customers', total: items.length, fresh, existing: items.length - fresh, changes: phones, withPhone: items.filter((i) => i.phone).length, withPrice: 0, withCost: 0, withStock: 0, skipped,
    warnings: extra, sample: items.slice(0, 8).map((i) => `${i.name}${i.phone ? ` · 0${i.phone.slice(3)}` : ''}${have.has(nameKey(i.name)) ? ' (already on your list)' : ''}`),
    rows: items.map((i) => ({ name: i.name, phone: i.phone })),
  };
}

export async function previewProducts(businessId: string, items: ProductItem[], skipped = 0, extra: string[] = []): Promise<ImportResult> {
  if (!items.length) return fail('empty', 'I could not find any product with a price, cost or stock count. Each line needs a name and at least one of those.');
  const have = await existingProducts(businessId, items);
  const fresh = items.filter((i) => !have.has(nameKey(i.name))).length;
  const changes = items.filter((i) => { const o = have.get(nameKey(i.name)); return o && ((i.quantity !== undefined && i.quantity !== Number(o.stock_qty)) || (i.price !== undefined && i.price !== Number(o.selling_price_ngn)) || (i.cost !== undefined && i.cost !== Number(o.cost_price_ngn))); }).length;
  const costAbove = items.filter((i) => i.cost !== undefined && (i.price ?? Number(have.get(nameKey(i.name))?.selling_price_ngn ?? 0)) > 0 && i.cost > (i.price ?? Number(have.get(nameKey(i.name))?.selling_price_ngn ?? 0))).length;
  const warnings = [...extra];
  if (changes) warnings.push(`${changes} product${changes === 1 ? '' : 's'} already on your list would change: the stock, cost or price here REPLACES what is saved.`);
  if (costAbove) warnings.push(`${costAbove} product${costAbove === 1 ? ' costs' : 's cost'} more than ${costAbove === 1 ? 'it sells' : 'they sell'} for. Check that cost is the price of ONE piece, not the total you paid.`);
  return {
    ok: true, kind: 'products', total: items.length, fresh, existing: items.length - fresh, changes, withPhone: 0, withPrice: items.filter((i) => i.price !== undefined).length, withCost: items.filter((i) => i.cost !== undefined).length,
    withStock: items.filter((i) => i.quantity !== undefined).length, skipped, warnings,
    sample: items.slice(0, 8).map((i) => `${i.name}${i.price ? ` · sells ${ngn(i.price)}` : ''}${i.cost ? ` · cost ${ngn(i.cost)}` : ''}${i.quantity !== undefined ? ` · ${i.quantity} in stock` : ''}${have.has(nameKey(i.name)) ? ' (already on your list)' : ''}`),
    rows: items.map((i) => ({ name: i.name, price: i.price, cost: i.cost, quantity: i.quantity })),
  };
}

const FILE_WHY: Record<string, string> = {
  too_big: 'That file is too big (the limit is 2 MB). Split it and add the parts one by one.',
  too_many_rows: `That file has more than ${MAX_ROWS.toLocaleString('en-NG')} rows. Split it and add the parts one by one.`,
  not_a_spreadsheet: 'I could not open that file. Use a CSV or an Excel (.xlsx) file.',
  old_excel: 'That is an old Excel file (.xls). Open it and save it as .xlsx or CSV, then upload again.',
};

export async function previewFile(businessId: string, filename: string, base64: string): Promise<ImportResult> {
  let data: Buffer;
  try { data = Buffer.from(base64, 'base64'); } catch { return fail('invalid', 'I could not read that file.'); }
  if (!data.length) return fail('invalid', 'That file is empty.');
  if (data.length > MAX_FILE_BYTES) return fail('too_big', FILE_WHY.too_big!);
  let table;
  try { table = readTable(data, filename); } catch (e) {
    if (e instanceof TabularError) return fail(e.message === 'too_big' ? 'too_big' : 'not_a_table', FILE_WHY[e.message] ?? FILE_WHY.not_a_spreadsheet!);
    throw e;
  }
  if (looksLikeProductTable(table)) {
    const p = readProducts(table);
    if (!p.items.length) return fail('not_a_table', 'That looks like a product list, but I could not find a column with product names. Use a header row like: Product, Price, Cost, Quantity.');
    const extra = p.unreadable ? [`${p.unreadable} number${p.unreadable === 1 ? '' : 's'} could not be read and ${p.unreadable === 1 ? 'was' : 'were'} left out.`] : [];
    return previewProducts(businessId, cleanProducts(p.items), p.noName, extra);
  }
  const c = readCustomers(table);
  if (c.looksLikeProducts) return fail('not_a_table', 'I could not tell if that is customers or products. Use a header row like: Name, Phone (customers) or Product, Price, Cost, Quantity (products).');
  if (!c.items.length) return fail('not_a_table', 'I could not find customer names in that file. It needs a column with names, and phone numbers if you have them.');
  return previewClients(businessId, cleanClients(c.items.map((i) => ({ name: i.name, phone: i.phone ?? undefined }))), c.noName, c.badPhone ? [`${c.badPhone} phone number${c.badPhone === 1 ? '' : 's'} could not be read, so ${c.badPhone === 1 ? 'that customer is' : 'those customers are'} added without a number.`] : []);
}

export async function commitImport(businessId: string, phone: string, kv: ImportKV, requestId: string, kind: 'customers' | 'products', rows: unknown[]): Promise<ImportResult> {
  const items = kind === 'customers' ? toClients(rows) : toProducts(rows);
  if (!items.length) return fail('empty', 'There is nothing to save.');
  // One tap twice, or a retry after a bad connection, saves ONCE.
  if (!(await claimOutbound(businessId, 'app_import', requestId))) return { ok: true, saved: true, kind, created: 0, existing: 0, updated: 0, phones: 0, undo_token: null, message: 'Already saved ✅', already: true };
  try {
    const undoToken = newToken();
    if (kind === 'customers') {
      const undo: { id: string; created: boolean; prevPhone: string | null }[] = [];
      const s = await applyClients(businessId, items as ClientItem[], undo);
      await kv.set(undoKey(phone, undoToken), JSON.stringify({ kind: 'clients', rows: undo }), 'EX', UNDO_TTL_S);
      return { ok: true, saved: true, kind, created: s.created, existing: s.existing, updated: 0, phones: s.phones, undo_token: undoToken, message: `${s.created} new customer${s.created === 1 ? '' : 's'} added${s.existing ? `, ${s.existing} already on your list${s.phones ? ` (${s.phones} got a phone number)` : ''}` : ''} ✅` };
    }
    const undo: ProductUndoRow[] = [];
    const s = await applyProducts(businessId, items as ProductItem[], undo);
    await kv.set(undoKey(phone, undoToken), JSON.stringify({ kind: 'products', rows: undo }), 'EX', UNDO_TTL_S);
    return { ok: true, saved: true, kind, created: s.created, existing: s.updated, updated: s.updated, phones: 0, undo_token: undoToken, message: `${s.created} new product${s.created === 1 ? '' : 's'} added${s.updated ? `, ${s.updated} updated` : ''} ✅` };
  } catch (err) {
    console.error('[appImport]', err);
    await releaseOutbound(businessId, 'app_import', requestId).catch(() => undefined);   // so a retry can save
    return fail('failed', 'We could not save that. Please try again.');
  }
}

export async function undoImport(businessId: string, phone: string, kv: ImportKV, token: string): Promise<ImportResult> {
  const raw = await kv.getdel(undoKey(phone, token));   // atomic: a double tap can only undo once
  if (!raw) return fail('expired', 'Nothing to undo. Undo works for 10 minutes after saving.');
  const u = JSON.parse(raw) as { kind: 'clients' | 'products'; rows: never[] };
  if (u.kind === 'clients') { await revertClients(businessId, u.rows); return { ok: true, undone: true, message: 'Done. Your customer list is back as it was.' }; }
  if (u.kind === 'products') { await revertProducts(businessId, u.rows); return { ok: true, undone: true, message: 'Done. Your products are back as they were.' }; }
  return fail('expired', 'Nothing to undo.');
}

/** The server's door for the website, as a plain function so it can be tested: key check, shape check, owner check, then the action. */
export async function internalImport(keyHeader: unknown, wantKey: string | undefined, body: unknown, kv: ImportKV): Promise<{ status: number; body: ImportResult }> {
  const key = String(keyHeader ?? ''), want = wantKey ?? '';
  if (!want || key.length !== want.length || !timingSafeEqual(Buffer.from(key), Buffer.from(want))) return { status: 401, body: fail('not_allowed', 'no') };
  const parsed = AppImportRequestSchema.safeParse(body);
  if (!parsed.success) return { status: 400, body: fail('invalid', 'Please check what you entered and try again.') };
  const req = parsed.data;
  const actor = await resolveOwnerActor(req.business_id, req.user_id);
  if (!actor) return { status: 403, body: fail('not_allowed', 'Only the owner can add customers and products from the app.') };
  let out: ImportResult;
  try {
    if (req.action === 'preview') out = req.kind === 'customers' ? await previewClients(actor.business.id, toClients(req.rows)) : await previewProducts(actor.business.id, toProducts(req.rows));
    else if (req.action === 'preview_file') out = await previewFile(actor.business.id, req.filename, req.data_base64);
    else if (req.action === 'commit') out = await commitImport(actor.business.id, actor.phone, kv, req.request_id, req.kind, req.rows);
    else out = await undoImport(actor.business.id, actor.phone, kv, req.undo_token);
  } catch (err) { console.error('[appImport]', err); out = fail('failed', 'We could not do that. Please try again.'); }
  return { status: out.ok ? 200 : out.code === 'failed' ? 500 : 409, body: out };
}
