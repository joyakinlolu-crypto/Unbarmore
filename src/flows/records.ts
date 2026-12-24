import { can, ownerOnlyReply } from '../lib/permissions.js';
import { realBuyerName } from '../lib/placeholderName.js';
import crypto from 'node:crypto';
import { newToken, pendingKey, undoKey } from '../lib/pendingKeys.js';
import { applyCatalogue, interruptedSaveReply, undoCatalogue, type CataloguePending } from './catalogueImport.js';
import { track } from '../lib/catalogueStats.js';
import { coverageWarning, repairCosts, unaccountedAmounts, unaccountedPhones, unreadLines } from '../lib/priceListCoverage.js';
import { trackGuard } from '../lib/aiGuardStats.js';
import { normalisePhone } from '../lib/waLink.js';
import { db, upsertCustomer, upsertProduct, type Actor } from '../db/supabase.js';
import { ngn } from '../lib/money.js';
import { reply, type Reply } from '../services/whatsapp.js';

/**
 * Things an owner TELLS the bot that are not sales or expenses: debts that already existed, stock they already have,
 * a price change, a customer's phone number. Each one is previewed first, applied only on ✅ Confirm, and can be undone.
 * Nothing here touches the transactions ledger, so none of it can distort sales, expenses or profit.
 */

/** The two Redis calls we use, so tests can run on a tiny in-memory fake. */
export interface KV {
  set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>;
  getdel(key: string): Promise<string | null>;
}

export const PENDING_TTL_S = 30 * 60;
export const UNDO_TTL_S = 10 * 60;
export const MAX_RECORD_LINES = 25;
const MAX_AMOUNT = 1_000_000_000;

export interface DebtItem { name: string; amount: number; due: string | null; since: string | null }
export interface ProductItem { name: string; quantity?: number; cost?: number; price?: number }
export interface ClientItem { name: string; phone: string | null }
type Pending = { kind: 'debts'; businessId: string; items: DebtItem[] } | { kind: 'products'; businessId: string; items: ProductItem[] } | { kind: 'clients'; businessId: string; items: ClientItem[] } | CataloguePending;

const key = pendingKey;
const normName = (s: string) => s.trim().replace(/\s+/g, ' ');
const nameKey = (s: string) => normName(s).toLowerCase();
const token = newToken;
const isoDate = (s: unknown): string | null => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : null);
const fmtDate = (iso: string) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

// ═════════════════════════ DEBTS ═════════════════════════

/** Clean what the AI extracted: sane names/amounts, same person listed twice → one line. */
export function cleanDebts(raw: { customer_name: string; amount_ngn: number; due_date?: string; owing_since?: string }[] | undefined): DebtItem[] {
  const by = new Map<string, DebtItem>();
  for (const r of raw ?? []) {
    const name = normName(String(r.customer_name ?? '')).slice(0, 60);
    const amount = Math.round(Number(r.amount_ngn));
    if (name.length < 2 || !Number.isFinite(amount) || amount <= 0 || amount > MAX_AMOUNT) continue;
    if (!realBuyerName(name)) continue;                       // "Unknown", "someone", a field name: money with nobody to chase is not a debt list line
    const k = nameKey(name);
    const prev = by.get(k);
    if (prev) { prev.amount += amount; prev.due ??= isoDate(r.due_date); continue; }
    by.set(k, { name, amount, due: isoDate(r.due_date), since: isoDate(r.owing_since) });
  }
  return [...by.values()];
}

export async function proposeDebts(actor: Actor, kv: KV, raw: Parameters<typeof cleanDebts>[0], opts: { sourceText?: string } = {}): Promise<Reply> {
  if (!can(actor, 'record_debts')) return ownerOnlyReply(actor, 'record_debts');   // owner only: checked before anything is read or written
  const items = cleanDebts(raw);
  const unnamed = (raw ?? []).filter((r) => Number(r.amount_ngn) > 0 && !realBuyerName(normName(String(r.customer_name ?? '')))).length;   // lines with money but nobody's name
  if (!items.length) return reply(actor.phone).text(unnamed ? `I need a name for each debt. ${unnamed === 1 ? 'That line has' : `Those ${unnamed} lines have`} no name, so nothing was added.` : 'I couldn\'t read the names and amounts. Send them like: _Femi owes me 14k, Kalu 28k_', ...(unnamed ? ['Send them like: _Femi owes me 14k, Kalu 28k_'] : []));
  if (items.length > MAX_RECORD_LINES) return reply(actor.phone).text(`That's ${items.length} people. Please send ${MAX_RECORD_LINES} or fewer at a time.`);

  const { data } = await db.from('customers').select('name_key, outstanding_debt_ngn').eq('business_id', actor.business.id).in('name_key', items.map((i) => nameKey(i.name)));
  const existing = new Map((data ?? []).map((c) => [c.name_key as string, Number(c.outstanding_debt_ngn)]));
  const total = items.reduce((a, i) => a + i.amount, 0);
  const tk = token();
  await kv.set(key(actor.phone, tk), JSON.stringify({ kind: 'debts', businessId: actor.business.id, items } satisfies Pending), 'EX', PENDING_TTL_S);
  const missing = opts.sourceText ? unaccountedAmounts(opts.sourceText, items.map((i) => i.amount)) : [];
  if (opts.sourceText) await trackGuard(kv, 'RECORD_DEBTS', missing.length > 0, actor.business.id);

  return reply(actor.phone)
    .text(
      `📒 *Add these to who owes you?*`,
      ...(missing.length ? [...coverageWarning(missing, 'list'), ''] : []),
      ...(unnamed ? [`⚠️ ${unnamed === 1 ? '1 line has' : `${unnamed} lines have`} no name, so ${unnamed === 1 ? 'it is' : 'they are'} left out. Send ${unnamed === 1 ? 'it' : 'them'} again with a name.`, ''] : []),
      ...items.map((i, n) => {
        const had = existing.get(nameKey(i.name)) ?? 0;
        return `${n + 1}. ${i.name} — ${ngn(i.amount)}${i.due ? ` (to pay ${fmtDate(i.due)})` : ''}${had > 0 ? ` _(already owes ${ngn(had)})_` : ''}`;
      }),
      `*Total: ${ngn(total)}*`,
      '',
      '_These are old debts: they are not counted as new sales or income._',
    )
    .button(`ACTOK:${tk}`, '✅ Confirm')
    .button(`ACTNO:${tk}`, '✖ Cancel');
}

// ═════════════════════════ PRODUCTS (opening stock, prices) ═════════════════════════

export function cleanProducts(raw: { name: string; quantity?: number; cost_price_ngn?: number; selling_price_ngn?: number }[] | undefined): ProductItem[] {
  const by = new Map<string, ProductItem>();
  for (const r of raw ?? []) {
    const name = normName(String(r.name ?? '')).slice(0, 80);
    if (name.length < 2) continue;
    const num = (v: unknown, max: number, allowZero: boolean) => { const n = Number(v); return v !== undefined && v !== null && Number.isFinite(n) && n >= (allowZero ? 0 : 1) && n <= max ? n : undefined; };
    const item: ProductItem = { name, quantity: num(r.quantity, 10_000_000, true), cost: num(r.cost_price_ngn, MAX_AMOUNT, false), price: num(r.selling_price_ngn, MAX_AMOUNT, false) };
    if (item.quantity === undefined && item.cost === undefined && item.price === undefined) continue;
    const k = nameKey(name);
    by.set(k, { ...by.get(k), ...Object.fromEntries(Object.entries(item).filter(([, v]) => v !== undefined)), name } as ProductItem);
  }
  return [...by.values()];
}

export async function proposeProducts(actor: Actor, kv: KV, raw: Parameters<typeof cleanProducts>[0], opts: { sourceText?: string } = {}): Promise<Reply> {
  if (!can(actor, 'set_products')) return ownerOnlyReply(actor, 'set_products');   // owner only: checked before anything is read or written
  const items = cleanProducts(raw);
  // A list typed or spoken in one message: attach a cost the AI left out when the owner's own line makes it plain, and NAME every line with money that the card does not show.
  const matched = opts.sourceText ? repairCosts(opts.sourceText, items) : [];
  const unread = opts.sourceText ? unreadLines(opts.sourceText, items) : [];
  if (opts.sourceText) await trackGuard(kv, 'SET_PRODUCTS', unread.length > 0, actor.business.id);
  if (!items.length) return reply(actor.phone).text('Tell me the item with a stock count or a price, e.g. _I have 50 lace, cost 15k, I sell 20k_.', 'No stock? If you sell a service, just say what you charge, e.g. _Braiding 15k_.');
  if (items.length > MAX_RECORD_LINES) return reply(actor.phone).text(`That's ${items.length} items. Please send ${MAX_RECORD_LINES} or fewer at a time.`);

  const { data } = await db.from('products').select('name_key, stock_qty, cost_price_ngn, selling_price_ngn').eq('business_id', actor.business.id).in('name_key', items.map((i) => nameKey(i.name)));
  const old = new Map((data ?? []).map((p) => [p.name_key as string, p]));
  const tk = token();
  await kv.set(key(actor.phone, tk), JSON.stringify({ kind: 'products', businessId: actor.business.id, items } satisfies Pending), 'EX', PENDING_TTL_S);

  const change = (label: string, was: number | undefined, now: number | undefined, money: boolean) => {
    if (now === undefined) return null;
    const f = (v: number) => (money ? ngn(v) : String(v));
    return was !== undefined && was !== now && (was > 0 || money === false) ? `${label} ${f(was)} → ${f(now)}` : `${label} ${f(now)}`;
  };
  const cut = (t: string) => (t.length > 58 ? t.slice(0, 57) + '…' : t);
  const coverage = [
    ...(matched.length ? [`✅ I matched ${matched.length} cost${matched.length === 1 ? '' : 's'} from your lines.`] : []),
    ...(unread.length ? [`⚠️ *I did NOT read ${unread.length} of your lines.* Nothing from them is saved:`, ...unread.slice(0, 3).map((u) => `• ${cut(u.line)}`), ...(unread.length > 3 ? [`• …and ${unread.length - 3} more`] : []), 'Send them again, one product per line, like _Palm oil 3 litre carton: sell 40k, cost 29k_.'] : []),
  ];
  return reply(actor.phone)
    .text(
      '📦 *Update your products?*',
      ...(coverage.length ? [...coverage, ''] : []),
      ...items.map((i, n) => {
        const o = old.get(nameKey(i.name));
        const parts = [change('stock', o ? Math.max(0, Number(o.stock_qty)) : undefined, i.quantity, false), change('cost', o ? Number(o.cost_price_ngn) : undefined, i.cost, true), change('price', o ? Number(o.selling_price_ngn) : undefined, i.price, true)].filter(Boolean);
        return `${n + 1}. *${i.name}*${o ? '' : ' _(new)_'} — ${parts.join(' · ')}`;
      }),
      ...items.flatMap((i) => {
        // The classic mistake: a TOTAL paid for goods typed as the cost of ONE piece (₦15,550 for 5 pieces → "cost ₦15,550").
        const o = old.get(nameKey(i.name));
        const sells = i.price ?? (o ? Number(o.selling_price_ngn) : 0);
        return i.cost !== undefined && sells > 0 && i.cost > sells
          ? ['', `⚠️ *${i.name}*: a cost of ${ngn(i.cost)} per piece is MORE than you sell it for (${ngn(sells)}). If ${ngn(i.cost)} is the *total* you paid for all of them, tap Cancel and send: _bought 5 ${i.name.toLowerCase()} ${i.cost.toLocaleString('en-NG')}_ (use your real number of pieces).`]
          : [];
      }),
      '',
      '_This only sets the numbers. It is not counted as a sale or a purchase._',
    )
    .button(`ACTOK:${tk}`, '✅ Confirm')
    .button(`ACTNO:${tk}`, '✖ Cancel');
}

// ═════════════════════════ CLIENT LIST ═════════════════════════

export function cleanClients(raw: { name: string; phone?: string }[] | undefined): ClientItem[] {
  const by = new Map<string, ClientItem>();
  for (const r of raw ?? []) {
    const name = normName(String(r.name ?? '')).slice(0, 60);
    if (name.length < 2 || !realBuyerName(name)) continue;
    const phone = r.phone ? normalisePhone(r.phone) : null;
    const k = nameKey(name);
    by.set(k, { name, phone: phone ?? by.get(k)?.phone ?? null });
  }
  return [...by.values()];
}

export async function proposeClients(actor: Actor, kv: KV, raw: Parameters<typeof cleanClients>[0], opts: { sourceText?: string } = {}): Promise<Reply> {
  if (!can(actor, 'record_clients')) return ownerOnlyReply(actor, 'record_clients');   // owner only: checked before anything is read or written
  const items = cleanClients(raw);
  if (!items.length) return reply(actor.phone).text('Send me the names, with phone numbers if you have them, like: _add my customers: Femi 08031234567, Kalu 08051234567_');
  if (items.length > MAX_RECORD_LINES * 2) return reply(actor.phone).text(`That's ${items.length} people. Please send ${MAX_RECORD_LINES * 2} or fewer at a time.`);
  const { data } = await db.from('customers').select('name_key').eq('business_id', actor.business.id).in('name_key', items.map((i) => nameKey(i.name)));
  const have = new Set((data ?? []).map((c) => c.name_key as string));
  const tk = token();
  await kv.set(key(actor.phone, tk), JSON.stringify({ kind: 'clients', businessId: actor.business.id, items } satisfies Pending), 'EX', PENDING_TTL_S);
  const fresh = items.filter((i) => !have.has(nameKey(i.name))).length;
  const lostPhones = opts.sourceText ? unaccountedPhones(opts.sourceText, items.map((i) => i.phone)) : [];
  if (opts.sourceText) await trackGuard(kv, 'RECORD_CLIENTS', lostPhones.length > 0, actor.business.id);
  return reply(actor.phone)
    .text(
      '👥 *Add to your customer list?*',
      ...(lostPhones.length ? [`⚠️ *Check this:* ${lostPhones.length} phone number${lostPhones.length === 1 ? ' was' : 's were'} in your message but ${lostPhones.length === 1 ? 'is' : 'are'} NOT saved below (${lostPhones.slice(0, 3).map((p) => `0${p.slice(3)}`).join(', ')}${lostPhones.length > 3 ? '…' : ''}). Tap Cancel and send ${lostPhones.length === 1 ? 'it' : 'them'} again with a name.`, ''] : []),
      ...items.map((i, n) => `${n + 1}. ${i.name}${i.phone ? ` — ${i.phone}` : ''}${have.has(nameKey(i.name)) ? ' _(already on your list)_' : ''}`),
      '',
      `${fresh} new · ${items.length - fresh} already saved. This doesn't change any money figures.`,
    )
    .button(`ACTOK:${tk}`, '✅ Confirm')
    .button(`ACTNO:${tk}`, '✖ Cancel');
}

/** A customer list read from a file: same preview-and-confirm as typing names, but a summary instead of every line. */
/** A list read from a PHOTO can be wrong (handwriting), so the preview shows what was read, line by line, before anything is saved. */
const VERIFY_LINES = 15;
const checkLines = (lines: string[], total: number): string[] => [
  '*Check this against your page:*', ...lines.map((l) => `• ${l}`), ...(total > lines.length ? [`…and ${total - lines.length} more`] : []),
  '', '⚠️ Handwriting is easy to misread. If a name or number is wrong, tap Cancel and send a clearer photo.',
];


export async function proposeImport(actor: Actor, kv: KV, items: ClientItem[], note: { file: string; rows: number; noName: number; badPhone: number; verify?: boolean; extra?: string[] }): Promise<Reply> {
  if (!can(actor, 'record_clients')) return ownerOnlyReply(actor, 'record_clients');
  const clean = cleanClients(items.map((i) => ({ name: i.name, phone: i.phone ?? undefined })));
  if (!clean.length) return reply(actor.phone).text('I could not find any customer names in that file.', 'It needs a column with names (and, if you have them, a column with phone numbers).');
  const have = new Set<string>();
  for (const part of chunks(clean)) {
    const { data } = await db.from('customers').select('name_key').eq('business_id', actor.business.id).in('name_key', part.map((i) => nameKey(i.name)));
    for (const c of data ?? []) have.add(c.name_key as string);
  }
  const tk = token();
  await kv.set(key(actor.phone, tk), JSON.stringify({ kind: 'clients', businessId: actor.business.id, items: clean } satisfies Pending), 'EX', PENDING_TTL_S);
  const fresh = clean.filter((i) => !have.has(nameKey(i.name))).length;
  const withPhone = clean.filter((i) => i.phone).length;
  const merged = note.rows - note.noName - clean.length;
  const r = reply(actor.phone)
    .text(`📥 *I read ${clean.length} customer${clean.length === 1 ? '' : 's'} from ${note.file.slice(0, 40)}*`,
      `• ${fresh} new`, `• ${clean.length - fresh} already on your list (nothing changes for them except a missing phone number)`, `• ${withPhone} with a phone number`,
      ...(note.noName ? [`• ${note.noName} row${note.noName === 1 ? '' : 's'} skipped (no name)`] : []),
      ...(note.badPhone ? [`• ${note.badPhone} phone number${note.badPhone === 1 ? '' : 's'} I could not read (those people are added without one)`] : []),
      ...(merged > 0 ? [`• ${merged} repeated name${merged === 1 ? '' : 's'} joined into one`] : []),
      '', ...(note.verify ? checkLines(clean.slice(0, VERIFY_LINES).map((i) => `${i.name}${i.phone ? ` · ${i.phone}` : ''}`), clean.length) : [`For example: ${clean.slice(0, 4).map((i) => i.name).join(', ')}${clean.length > 4 ? '…' : ''}`]), '',
      ...(note.extra ?? []).flatMap((x) => [x, '']),
      'This only fills your customer list. It does not change any money figures and nobody is messaged.');
  return r.button(`ACTOK:${tk}`, (fresh ? `✅ Add ${fresh} new` : '✅ Update phones')).button(`ACTNO:${tk}`, '✖ Cancel');
}

/** A product list read from a file: same preview-and-confirm, as a summary. The numbers in the file REPLACE stock, cost and price for products already on the list, so the preview says so. */
export async function proposeProductImport(actor: Actor, kv: KV, raw: Parameters<typeof cleanProducts>[0], note: { file: string; rows: number; noName: number; unreadable: number; costAbovePrice: number; verify?: boolean; extra?: string[] }): Promise<Reply> {
  if (!can(actor, 'set_products')) return ownerOnlyReply(actor, 'set_products');
  const items = cleanProducts(raw);
  if (!items.length) return reply(actor.phone).text('I could not find any products with a price, cost or stock count in that file.', 'It needs a column with product names, and at least one of: price, cost, quantity.');
  const have = new Map<string, { stock_qty: number; cost_price_ngn: number; selling_price_ngn: number }>();
  for (const part of chunks(items)) {
    const { data } = await db.from('products').select('name_key, stock_qty, cost_price_ngn, selling_price_ngn').eq('business_id', actor.business.id).in('name_key', part.map((i) => nameKey(i.name)));
    for (const r of data ?? []) have.set(r.name_key as string, r as never);
  }
  const tk = token();
  await kv.set(key(actor.phone, tk), JSON.stringify({ kind: 'products', businessId: actor.business.id, items } satisfies Pending), 'EX', PENDING_TTL_S);
  const fresh = items.filter((i) => !have.has(nameKey(i.name))).length;
  const changes = items.filter((i) => { const o = have.get(nameKey(i.name)); return o && ((i.quantity !== undefined && i.quantity !== Number(o.stock_qty)) || (i.price !== undefined && i.price !== Number(o.selling_price_ngn)) || (i.cost !== undefined && i.cost !== Number(o.cost_price_ngn))); }).length;
  const eg = items.slice(0, 3).map((i) => `${i.name}${i.price ? ` ${ngn(i.price)}` : ''}${i.quantity !== undefined ? ` (${i.quantity} in stock)` : ''}`).join(', ');
  const r = reply(actor.phone)
    .text(`📦 *I read ${items.length} product${items.length === 1 ? '' : 's'} from ${note.file.slice(0, 40)}*`,
      `• ${fresh} new`,
      `• ${items.length - fresh} already on your list${changes ? `: *${changes} would change* (the stock, cost or price in the file REPLACES what I have)` : ' (nothing would change)'}`,
      `• ${items.filter((i) => i.price !== undefined).length} with a price · ${items.filter((i) => i.cost !== undefined).length} with a cost · ${items.filter((i) => i.quantity !== undefined).length} with a stock count`,
      ...(note.noName ? [`• ${note.noName} row${note.noName === 1 ? '' : 's'} skipped (no name)`] : []),
      ...(note.unreadable ? [`• ${note.unreadable} number${note.unreadable === 1 ? '' : 's'} I could not read (left out)`] : []),
      ...(note.costAbovePrice ? [`• ⚠️ ${note.costAbovePrice} product${note.costAbovePrice === 1 ? '' : 's'} cost more than ${note.costAbovePrice === 1 ? 'it sells' : 'they sell'} for. Check the file first if cost is a *total*, not per piece.`] : []),
      '', ...(note.verify ? checkLines(items.slice(0, VERIFY_LINES).map((i) => `${i.name}${i.price ? ` · ${ngn(i.price)}` : ''}${i.cost ? ` · cost ${ngn(i.cost)}` : ''}${i.quantity !== undefined ? ` · ${i.quantity} in stock` : ''}`), items.length) : [`For example: ${eg}${items.length > 3 ? '…' : ''}`]), '',
      ...(note.extra ?? []).flatMap((x) => [x, '']),
      'This only sets the numbers. It is not counted as a sale or a purchase, and nobody is messaged.');
  return r.button(`ACTOK:${tk}`, fresh && !changes ? `✅ Add ${fresh} new` : '✅ Confirm').button(`ACTNO:${tk}`, '✖ Cancel');
}

// ═════════════════════════ CONFIRM / CANCEL / UNDO ═════════════════════════

type Undo =
  | { kind: 'debts'; rows: { id: string; added: number; prevSince: string | null; prevDue: string | null }[] }
  | { kind: 'products'; rows: { id: string; created: boolean; prev: { stock: number; cost: number; price: number } }[] }
  | { kind: 'clients'; rows: { id: string; created: boolean; prevPhone: string | null }[] }
  | { kind: 'catalogue'; rows: { id: string; created: boolean; prev: { cost: number; price: number; prevCost: number | null; applied?: { price?: number; cost?: number } } }[] };

const CHUNK = 200;
const chunks = <T,>(a: T[], n = CHUNK): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_v, i) => a.slice(i * n, (i + 1) * n));

/**
 * Save a customer list in chunks (a file can hold thousands, so one-by-one would time out).
 * Someone already on the list is never duplicated or renamed; a phone number given for them is added or updated, and what it was before is remembered for Undo.
 */
export async function applyClients(businessId: string, items: ClientItem[], undoRows: { id: string; created: boolean; prevPhone: string | null }[]) {
  const stats = { created: 0, existing: 0, phones: 0 };
  for (const part of chunks(items)) {
    const { data } = await db.from('customers').select('id, name_key, phone_number').eq('business_id', businessId).in('name_key', part.map((i) => nameKey(i.name)));
    const have = new Map((data ?? []).map((c) => [c.name_key as string, c as { id: string; phone_number: string | null }]));
    const fresh = part.filter((i) => !have.has(nameKey(i.name)));
    if (fresh.length) {
      const ins = await db.from('customers').insert(fresh.map((i) => ({ business_id: businessId, name: normName(i.name), phone_number: i.phone }))).select('id, name_key');
      if (!ins.error && ins.data) {
        for (const c of ins.data) undoRows.push({ id: c.id as string, created: true, prevPhone: null });
        stats.created += ins.data.length;
      } else {
        for (const i of fresh) {                                           // somebody was added at the same moment: save one at a time instead
          const id = await upsertCustomer(businessId, i.name);
          if (i.phone) await db.from('customers').update({ phone_number: i.phone }).eq('id', id).eq('business_id', businessId);
          undoRows.push({ id, created: true, prevPhone: null }); stats.created++;
        }
      }
    }
    for (const i of part) {
      const ex = have.get(nameKey(i.name)); if (!ex) continue;
      stats.existing++;
      const prevPhone = ex.phone_number ?? null;                         // read BEFORE it is overwritten
      if (i.phone && i.phone !== prevPhone) {
        await db.from('customers').update({ phone_number: i.phone }).eq('id', ex.id).eq('business_id', businessId);
        stats.phones++;
      }
      undoRows.push({ id: ex.id, created: false, prevPhone });
    }
  }
  return stats;
}

const SKU_CHARS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const newSku = (used: Set<string>) => { for (;;) { const c = `UNB-${Array.from({ length: 3 }, () => SKU_CHARS[crypto.randomInt(SKU_CHARS.length)]).join('')}`; if (!used.has(c)) { used.add(c); return c; } } };

/**
 * Save a product list in chunks. A product already on the list keeps its code and name; only the numbers given in the list are set
 * (stock, cost, price), and what they were before is remembered for Undo. None of this is a sale or a purchase.
 */
export async function applyProducts(businessId: string, items: ProductItem[], undoRows: { id: string; created: boolean; prev: { stock: number; cost: number; price: number } }[]) {
  const stats = { created: 0, updated: 0 };
  const used = new Set<string>();
  for (const part of chunks(items)) {
    const { data } = await db.from('products').select('id, name_key, stock_qty, cost_price_ngn, selling_price_ngn').eq('business_id', businessId).in('name_key', part.map((i) => nameKey(i.name)));
    const have = new Map((data ?? []).map((r) => [r.name_key as string, r as Record<string, any>]));
    const fresh = part.filter((i) => !have.has(nameKey(i.name)));
    if (fresh.length) {
      const ins = await db.from('products').insert(fresh.map((i) => ({ business_id: businessId, name: normName(i.name), sku_code: newSku(used), stock_qty: i.quantity ?? 0, cost_price_ngn: i.cost ?? 0, selling_price_ngn: i.price ?? 0 }))).select('id, name_key');
      if (!ins.error && ins.data) {
        for (const r of ins.data) undoRows.push({ id: r.id as string, created: true, prev: { stock: 0, cost: 0, price: 0 } });
        stats.created += ins.data.length;
      } else {
        for (const i of fresh) {                                           // a code or a name clashed: save one at a time, which retries with a new code
          const prod = await upsertProduct(businessId, i.name);
          await db.from('products').update({ stock_qty: i.quantity ?? Number(prod.stock_qty ?? 0), cost_price_ngn: i.cost ?? Number(prod.cost_price_ngn ?? 0), selling_price_ngn: i.price ?? Number(prod.selling_price_ngn ?? 0) }).eq('id', prod.id).eq('business_id', businessId);
          undoRows.push({ id: prod.id as string, created: true, prev: { stock: 0, cost: 0, price: 0 } }); stats.created++;
        }
      }
    }
    const old = part.filter((i) => have.has(nameKey(i.name)));
    for (const grp of chunks(old, 10)) {
      await Promise.all(grp.map(async (i) => {
        const ex = have.get(nameKey(i.name))!;
        const prev = { stock: Number(ex.stock_qty ?? 0), cost: Number(ex.cost_price_ngn ?? 0), price: Number(ex.selling_price_ngn ?? 0) };
        const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (i.quantity !== undefined) patch.stock_qty = i.quantity;
        if (i.cost !== undefined) { patch.cost_price_ngn = i.cost; patch.previous_cost_price_ngn = prev.cost > 0 ? prev.cost : null; }
        if (i.price !== undefined) patch.selling_price_ngn = i.price;
        await db.from('products').update(patch).eq('id', ex.id).eq('business_id', businessId);
        undoRows.push({ id: ex.id as string, created: false, prev }); stats.updated++;
      }));
    }
  }
  return stats;
}

export async function revertClients(businessId: string, rows: { id: string; created: boolean; prevPhone: string | null }[]): Promise<void> {
    const made = rows.filter((r) => r.created);
    for (const part of chunks(made)) {
      const del = await db.from('customers').delete().eq('business_id', businessId).in('id', part.map((r) => r.id));
      if (!del.error) continue;
      for (const r of part) {                                              // one of them is already used by a sale: delete the rest, keep that one
        const one = await db.from('customers').delete().eq('id', r.id).eq('business_id', businessId);
        if (one.error) await db.from('customers').update({ phone_number: r.prevPhone }).eq('id', r.id).eq('business_id', businessId);
      }
    }
    for (const r of rows.filter((x) => !x.created)) await db.from('customers').update({ phone_number: r.prevPhone }).eq('id', r.id).eq('business_id', businessId);
}

export type ProductUndoRow = { id: string; created: boolean; prev: { stock: number; cost: number; price: number } };
export async function revertProducts(businessId: string, rows: ProductUndoRow[]): Promise<void> {
  for (const part of chunks(rows.filter((r) => r.created))) {
    const del = await db.from('products').delete().eq('business_id', businessId).in('id', part.map((r) => r.id));
    if (!del.error) continue;
    for (const r of part) {                                                // one of them is already used by a sale or video: delete the rest, put that one back
      const one = await db.from('products').delete().eq('id', r.id).eq('business_id', businessId);
      if (one.error) await db.from('products').update({ stock_qty: r.prev.stock, cost_price_ngn: r.prev.cost, selling_price_ngn: r.prev.price, updated_at: new Date().toISOString() }).eq('id', r.id).eq('business_id', businessId);
    }
  }
  for (const r of rows.filter((x) => !x.created)) await db.from('products').update({ stock_qty: r.prev.stock, cost_price_ngn: r.prev.cost, selling_price_ngn: r.prev.price, updated_at: new Date().toISOString() }).eq('id', r.id).eq('business_id', businessId);
}

export async function confirmAction(actor: Actor, kv: KV, tk: string): Promise<Reply> {
  if (!can(actor, 'confirm_record_action')) return ownerOnlyReply(actor, 'confirm_record_action');   // owner only: checked before anything is read or written
  const raw = await kv.getdel(key(actor.phone, tk)); // atomic: a double-tap can only apply once
  if (!raw) return (await interruptedSaveReply(actor, kv, tk)) ?? reply(actor.phone).text('That one has expired or was already handled. Send it again.');
  const p = JSON.parse(raw) as Pending;
  if (p.businessId !== actor.business.id) return reply(actor.phone).text('That one has expired. Send it again.');

  const undoToken = token();
  if (p.kind === 'debts') {
    const undo: Undo = { kind: 'debts', rows: [] };
    const since = new Date().toISOString();
    for (const d of p.items) {
      const id = await upsertCustomer(actor.business.id, d.name);
      const { data: c } = await db.from('customers').select('outstanding_debt_ngn, debt_since, debt_due_date').eq('id', id).single();
      const prev = Number(c?.outstanding_debt_ngn ?? 0);
      await db.from('customers').update({
        outstanding_debt_ngn: prev + d.amount,
        debt_since: (c?.debt_since as string | null) ?? (d.since ? `${d.since}T12:00:00Z` : since),
        debt_due_date: d.due ?? ((c?.debt_due_date as string | null) ?? null),
      }).eq('id', id);
      undo.rows.push({ id, added: d.amount, prevSince: (c?.debt_since as string | null) ?? null, prevDue: (c?.debt_due_date as string | null) ?? null });
    }
    await kv.set(undoKey(actor.phone, undoToken), JSON.stringify(undo), 'EX', UNDO_TTL_S);
    const total = p.items.reduce((a, i) => a + i.amount, 0);
    return reply(actor.phone)
      .text(`✅ Added ${p.items.length} ${p.items.length === 1 ? 'debt' : 'debts'}: *${ngn(total)}* owed to you.`, '', 'Say *WHO DEY OWE ME* to see them, or *ASK FOR MONEY* for ready-to-send reminders.')
      .button(`ACTUNDO:${undoToken}`, '↩️ Undo');
  }

  if (p.kind === 'clients') {
    const undo: Undo = { kind: 'clients', rows: [] };
    const stats = await applyClients(actor.business.id, p.items, undo.rows);
    await kv.set(undoKey(actor.phone, undoToken), JSON.stringify(undo), 'EX', UNDO_TTL_S);
    const n = p.items.length;
    return reply(actor.phone)
      .text(n > MAX_RECORD_LINES
        ? `✅ *${stats.created} new ${stats.created === 1 ? 'customer' : 'customers'} added.*${stats.existing ? ` ${stats.existing} already on your list${stats.phones ? ` (${stats.phones} got a phone number)` : ''}.` : ''}`
        : `✅ ${n} ${n === 1 ? 'customer' : 'customers'} on your list.`, '', 'Say *MY CLIENTS* to see them, or *WIN BACK* when some go quiet.')
      .button(`ACTUNDO:${undoToken}`, '↩️ Undo');
  }

  if (p.kind === 'catalogue') return applyCatalogue(actor, kv, p, undoToken, tk);

  const undo: Undo = { kind: 'products', rows: [] };
  const stats = await applyProducts(actor.business.id, p.items, undo.rows);
  await kv.set(undoKey(actor.phone, undoToken), JSON.stringify(undo), 'EX', UNDO_TTL_S);
  const many = p.items.length > MAX_RECORD_LINES;
  return reply(actor.phone)
    .text(many ? `✅ *${stats.created} new ${stats.created === 1 ? 'product' : 'products'} added*${stats.updated ? `, ${stats.updated} updated` : ''}.` : `✅ Updated ${p.items.length} ${p.items.length === 1 ? 'product' : 'products'}: ${p.items.map((i) => i.name).join(', ')}.`)
    .button(`ACTUNDO:${undoToken}`, '↩️ Undo');
}

export async function cancelAction(actor: Actor, kv: KV, tk: string): Promise<Reply> {
  if (!can(actor, 'confirm_record_action')) return ownerOnlyReply(actor, 'confirm_record_action');
  const gone = await kv.getdel(key(actor.phone, tk));
  if (gone && (JSON.parse(gone) as Pending).kind === 'catalogue') await track(kv, 'cancelled', actor.business.id);
  return reply(actor.phone).text('👍 Cancelled. Nothing was changed.');
}

export async function undoAction(actor: Actor, kv: KV, tk: string): Promise<Reply> {
  if (!can(actor, 'confirm_record_action')) return ownerOnlyReply(actor, 'confirm_record_action');
  const raw = await kv.getdel(undoKey(actor.phone, tk));
  if (!raw) return reply(actor.phone).text('Nothing to undo. Undo works for 10 minutes after confirming.');
  const u = JSON.parse(raw) as Undo;
  if (u.kind === 'debts') {
    for (const r of u.rows) {
      const { data: c } = await db.from('customers').select('outstanding_debt_ngn').eq('id', r.id).eq('business_id', actor.business.id).maybeSingle();
      if (!c) continue;
      const left = Math.max(0, Number(c.outstanding_debt_ngn) - r.added);
      await db.from('customers').update({ outstanding_debt_ngn: left, debt_since: left > 0 ? undefined : null, debt_due_date: r.prevDue }).eq('id', r.id).eq('business_id', actor.business.id);
    }
    return reply(actor.phone).text('↩️ Done. Those debts are removed.');
  }
  if (u.kind === 'catalogue') return undoCatalogue(actor, kv, u.rows);
  if (u.kind === 'clients') {
    await revertClients(actor.business.id, u.rows);
    return reply(actor.phone).text('↩️ Done. Your customer list is back as it was.');
  }
  await revertProducts(actor.business.id, u.rows as ProductUndoRow[]);
  return reply(actor.phone).text('↩️ Done. Your products are back as they were.');
}

// ═════════════════════════ CUSTOMER PHONE ═════════════════════════

/** 0803… / 803… / +234 803… → 234803…; anything else → null. */
export { normalisePhone };

export async function saveCustomerPhone(actor: Actor, nameRaw: string, phoneRaw: string): Promise<Reply> {
  if (!can(actor, 'update_customer')) return ownerOnlyReply(actor, 'update_customer');   // owner only: checked before anything is read or written
  const name = normName(nameRaw).slice(0, 60);
  const phone = normalisePhone(phoneRaw);
  if (name.length < 2) return reply(actor.phone).text('Whose number is it? Try: _Femi\'s number is 08031234567_');
  if (!phone) return reply(actor.phone).text(`That number doesn't look right (${phoneRaw.slice(0, 20)}). Send the 11 digits, like 08031234567.`);
  const id = await upsertCustomer(actor.business.id, name);
  await db.from('customers').update({ phone_number: phone }).eq('id', id).eq('business_id', actor.business.id);
  return reply(actor.phone).text(`✅ Saved ${name}'s number: ${phone}.`, 'In your dashboard, the reminder button for them now opens their WhatsApp directly.');
}

// ═════════════════════════ HONEST "NOT YET" REPLIES ═════════════════════════

export function notSupportedReply(phone: string, kind: string | undefined): Reply {
  switch (kind) {
    case 'I_OWE_SUPPLIER':
      return reply(phone).text('I don\'t track money *you* owe suppliers yet, so I haven\'t recorded this.', 'To record stock you bought, say: _bought 10 lace 15k each_ (add _paid 100k_ if you only paid part).');
    case 'OPENING_CASH':
    case 'BANK_BALANCE':
      return reply(phone).text('I track your sales and spending, not your cash or bank balance, so I haven\'t recorded this.', 'At the end of the day say *CLOSE* and I\'ll tell you the cash you should be holding.');
    case 'PERSONAL_SPENDING':
      return reply(phone).text('That sounds like personal money, so I haven\'t counted it against your shop profit.', 'If it was a shop cost, tell me what it was for and I\'ll record it.');
    case 'INVOICE':
      return reply(phone).text('I can\'t send invoices yet. I make *customer receipts*: tap 🧾 after a sale, or say *RECEIPT*.');
    default:
      return reply(phone).text('I can\'t do that one yet. I can log sales and expenses, track who owes you, make sales videos and check transfer alerts. Type *MENU* to see everything.');
  }
}

export const ACKNOWLEDGE_REPLY = '🙏 Anytime. Send a voice note whenever you sell or spend.';
export const CORRECT_LAST_REPLY = 'To fix the last entry: reply *UNDO* (works for 5 minutes after saving), then send it again with the right amount.\nAn older entry (a duplicate, a wrong amount)? Send *REMOVE ENTRY*, pick it, and I take it out of your books.';

/** Compact text of who owes, for the AI's context ("Femi ₦14,000"). */
export function owingContext(list: { name: string; outstanding_debt_ngn: number; unnamed?: boolean }[]): string[] {
  // A placeholder is never offered to the AI as someone who owes (it would attract more sales).
  return list.filter((d) => d.outstanding_debt_ngn > 0 && !d.unnamed).slice(0, 30).map((d) => `${d.name} ${ngn(d.outstanding_debt_ngn)}`);
}
