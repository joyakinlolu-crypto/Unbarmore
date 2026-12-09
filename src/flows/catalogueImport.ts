import crypto from 'node:crypto';
import { db, type Actor } from '../db/supabase.js';
import { applyEdit, buildReview, parseReviewCommand, readyLine, renderReview, saveButtonTitle, statusOf, summarise, changesOf, nameKey, type CatalogueProduct, type Review, type ReviewRow } from '../lib/catalogueReview.js';
import { can, ownerOnlyReply } from '../lib/permissions.js';
import { newToken, pendingKey, undoKey } from '../lib/pendingKeys.js';
import type { ListPhoto } from '../services/geminiBrain.js';
import { reply, type Reply } from '../services/whatsapp.js';
import type { KV } from './records.js';

/**
 * A photo of a product list, reviewed line by line before anything is saved (rules in lib/catalogueReview.ts).
 * What is stored while the owner reviews is only this shop's own list of lines, in Redis for 30 minutes: the photo itself is never kept.
 */
export interface CataloguePending { kind: 'catalogue'; businessId: string; supplier?: string; rows: ReviewRow[] }
export interface ReviewKV extends KV { get(key: string): Promise<string | null> }

/** Which pending review (if any) this owner is editing right now. Empty string = none. */
export const REVIEW_KEY = (phone: string) => `catreview:${phone}`;
const REVIEW_TTL_S = 30 * 60;
const UNDO_TTL_S = 10 * 60;
const CHUNK = 200;
const SKU_CHARS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const newSku = () => `UNB-${Array.from({ length: 3 }, () => SKU_CHARS[crypto.randomInt(SKU_CHARS.length)]).join('')}`;

async function loadCatalog(businessId: string): Promise<CatalogueProduct[]> {
  const { data } = await db.from('products').select('id, name, name_key, stock_qty, cost_price_ngn, selling_price_ngn').eq('business_id', businessId).limit(3000);
  return (data ?? []) as CatalogueProduct[];
}

const toReview = (p: CataloguePending): Review => ({ rows: p.rows, supplier: p.supplier, beyondCap: 0, skippedNoName: 0 });

function buttonsReply(phone: string, rv: Review, tk: string, lead: string[] = []): Reply {
  const r = reply(phone).text(...lead, ...(lead.length ? [''] : []), readyLine(rv));
  if (summarise(rv).saveable) r.button(`ACTOK:${tk}`, saveButtonTitle(summarise(rv)));
  return r.button(`ACTNO:${tk}`, '✖ Cancel');
}

/** Read a product-list photo into a review. Returns null when no usable line was found (the caller then gives the photo reading back). */
export async function proposeCatalogueReview(actor: Actor, kv: ReviewKV, read: ListPhoto): Promise<Reply | null> {
  if (!can(actor, 'set_products')) return ownerOnlyReply(actor, 'set_products');   // owner only: checked before anything is read or written
  const catalog = await loadCatalog(actor.business.id);
  const rv = buildReview(read.rows, catalog, read.supplier);
  if (!rv.rows.length) return null;
  const old = await kv.get(REVIEW_KEY(actor.phone));
  if (old) await kv.getdel(pendingKey(actor.phone, old));           // a newer photo replaces the older review: its Confirm button stops working
  const tk = newToken();
  const pending: CataloguePending = { kind: 'catalogue', businessId: actor.business.id, supplier: rv.supplier, rows: rv.rows };
  await kv.set(pendingKey(actor.phone, tk), JSON.stringify(pending), 'EX', REVIEW_TTL_S);
  await kv.set(REVIEW_KEY(actor.phone), tk, 'EX', REVIEW_TTL_S);
  return reply(actor.phone).text(renderReview(rv)).followUp(buttonsReply(actor.phone, rv, tk));
}

/**
 * The owner typed something while a review is open. Returns null when it is not a review command or no review is open (the message then goes on to the normal router).
 * One edit = one short reply with the Save / Cancel buttons; SHOW sends the whole list again.
 */
export async function catalogueEditReply(actor: Actor, kv: ReviewKV, text: string): Promise<Reply | null> {
  const cmd = parseReviewCommand(text);
  if (!cmd) return null;
  const tk = await kv.get(REVIEW_KEY(actor.phone));
  if (!tk) return null;
  if (!can(actor, 'set_products')) return ownerOnlyReply(actor, 'set_products');
  const raw = await kv.getdel(pendingKey(actor.phone, tk));
  if (!raw) { await kv.set(REVIEW_KEY(actor.phone), '', 'EX', 1); return reply(actor.phone).text('That list has expired or was already saved. Send the photo again.'); }
  const pending = JSON.parse(raw) as CataloguePending;
  if (pending.businessId !== actor.business.id) { await kv.set(REVIEW_KEY(actor.phone), '', 'EX', 1); return reply(actor.phone).text('That list has expired. Send the photo again.'); }
  const rv = toReview(pending);
  const catalog = cmd.t === 'fix' && cmd.field === 'name' ? await loadCatalog(actor.business.id) : [];
  const lines = applyEdit(rv, cmd, catalog);
  await kv.set(pendingKey(actor.phone, tk), JSON.stringify({ ...pending, rows: rv.rows } satisfies CataloguePending), 'EX', REVIEW_TTL_S);
  await kv.set(REVIEW_KEY(actor.phone), tk, 'EX', REVIEW_TTL_S);
  if (cmd.t === 'show') return reply(actor.phone).text(renderReview(rv)).followUp(buttonsReply(actor.phone, rv, tk));
  return buttonsReply(actor.phone, rv, tk, lines.slice(0, 6));
}

// ───────────── Confirm ─────────────

type Prev = { cost: number; price: number; prevCost: number | null };

/**
 * Save what the owner approved, and only that. Every product is read again first, so a product that changed (or appeared) since the review is never overwritten:
 *  - new line → inserted, unless the name now exists (then skipped, nothing touched);
 *  - product already on the list → ONLY the price and/or cost the owner typed APPLY for, and only if it is still what the review showed; stock is never written.
 */
export async function applyCatalogue(actor: Actor, kv: KV, p: CataloguePending, undoToken: string): Promise<Reply> {
  const businessId = actor.business.id;
  const rv = toReview(p);
  const toAdd = p.rows.filter((r) => statusOf(rv, r) === 'add' && r.match.kind === 'new');
  const toChange = p.rows.filter((r) => statusOf(rv, r) === 'existing' && changesOf(r).some((c) => c.taken));
  const undoRows: { id: string; created: boolean; prev: Prev }[] = [];
  const stats = { added: 0, changed: 0, alreadyThere: 0, gone: 0, moved: 0, kept: 0 };

  // 1. New products.
  const current = new Map<string, CatalogueProduct>();
  const names = [...toAdd, ...toChange].map((r) => nameKey(r.match.kind === 'existing' ? r.match.name : r.name));
  for (let i = 0; i < names.length; i += CHUNK) {
    const { data } = await db.from('products').select('id, name, name_key, stock_qty, cost_price_ngn, selling_price_ngn').eq('business_id', businessId).in('name_key', names.slice(i, i + CHUNK));
    for (const r of (data ?? []) as CatalogueProduct[]) current.set(r.name_key, r);
  }
  const fresh = toAdd.filter((r) => { if (current.has(nameKey(r.name))) { stats.alreadyThere++; return false; } return true; });
  const rowOf = (r: ReviewRow) => ({ business_id: businessId, name: r.name, stock_qty: r.qty ?? 0, cost_price_ngn: r.cost ?? 0, selling_price_ngn: r.price ?? 0 });
  for (let i = 0; i < fresh.length; i += CHUNK) {
    const part = fresh.slice(i, i + CHUNK);
    const ins = await db.from('products').insert(part.map((r) => ({ ...rowOf(r), sku_code: newSku() }))).select('id');
    if (!ins.error && ins.data) { for (const x of ins.data) undoRows.push({ id: x.id as string, created: true, prev: { cost: 0, price: 0, prevCost: null } }); stats.added += ins.data.length; continue; }
    for (const r of part) {                                                // a code or name clashed: one at a time, never touching a product that exists
      let done = false;
      for (let t = 0; t < 4 && !done; t++) {
        const one = await db.from('products').insert({ ...rowOf(r), sku_code: newSku() }).select('id');
        if (!one.error && one.data?.[0]) { undoRows.push({ id: one.data[0].id as string, created: true, prev: { cost: 0, price: 0, prevCost: null } }); stats.added++; done = true; }
      }
      if (!done) stats.alreadyThere++;
    }
  }

  // 2. Products already on the list: only approved price/cost, only if still as shown.
  for (const r of toChange) {
    const m = r.match as Extract<ReviewRow['match'], { kind: 'existing' }>;
    const cur = current.get(nameKey(m.name));
    if (!cur) { stats.gone++; continue; }
    const patch: Record<string, unknown> = {};
    let moved = false;
    for (const c of changesOf(r)) {
      if (!c.taken) continue;
      if (c.field === 'price') { if (Number(cur.selling_price_ngn) !== m.price) { moved = true; continue; } patch.selling_price_ngn = c.to; }
      else { if (Number(cur.cost_price_ngn) !== m.cost) { moved = true; continue; } patch.cost_price_ngn = c.to; patch.previous_cost_price_ngn = m.cost > 0 ? m.cost : null; }
    }
    if (moved) stats.moved++;
    if (!Object.keys(patch).length) continue;
    const { data: before } = await db.from('products').select('previous_cost_price_ngn').eq('id', cur.id).eq('business_id', businessId).maybeSingle();
    const prev: Prev = { cost: Number(cur.cost_price_ngn), price: Number(cur.selling_price_ngn), prevCost: (before?.previous_cost_price_ngn as number | null | undefined) ?? null };   // everything Undo needs is read BEFORE writing
    patch.updated_at = new Date().toISOString();
    const up = await db.from('products').update(patch).eq('id', cur.id).eq('business_id', businessId);
    if (up.error) { stats.moved++; continue; }
    undoRows.push({ id: cur.id, created: false, prev });
    stats.changed++;
  }
  stats.kept = p.rows.filter((r) => statusOf(rv, r) === 'existing').length - toChange.length;

  await kv.set(undoKey(actor.phone, undoToken), JSON.stringify({ kind: 'catalogue', rows: undoRows }), 'EX', UNDO_TTL_S);
  await kv.set(REVIEW_KEY(actor.phone), '', 'EX', 1);
  const notSaved = p.rows.filter((r) => ['held', 'near-match', 'duplicate'].includes(statusOf(rv, r))).length;
  return reply(actor.phone)
    .text(
      `✅ *${stats.added} new product${stats.added === 1 ? '' : 's'} added*${stats.changed ? `, ${stats.changed} price/cost updated` : ''}.`,
      stats.kept > 0 ? `${stats.kept} already on your list ${stats.kept === 1 ? 'was' : 'were'} left exactly as ${stats.kept === 1 ? 'it was' : 'they were'}.` : '',
      'Stock of products already on your list was not changed.',
      notSaved ? `${notSaved} line${notSaved === 1 ? ' was' : 's were'} held and NOT saved. Send the photo again after fixing them.` : '',
      stats.alreadyThere ? `${stats.alreadyThere} ${stats.alreadyThere === 1 ? 'was' : 'were'} skipped because that name is already on your list.` : '',
      stats.moved || stats.gone ? `${stats.moved + stats.gone} ${stats.moved + stats.gone === 1 ? 'was' : 'were'} skipped because it changed after I read your photo.` : '',
      '',
      'This only sets the numbers. It is not counted as a sale or a purchase, and past sales keep the cost they were sold at.',
    )
    .button(`ACTUNDO:${undoToken}`, '↩️ Undo');
}

export async function undoCatalogue(actor: Actor, rows: { id: string; created: boolean; prev: Prev }[]): Promise<Reply> {
  let kept = 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const part = rows.slice(i, i + CHUNK).filter((r) => r.created);
    if (!part.length) continue;
    const del = await db.from('products').delete().eq('business_id', actor.business.id).in('id', part.map((r) => r.id));
    if (!del.error) continue;
    for (const r of part) { const one = await db.from('products').delete().eq('id', r.id).eq('business_id', actor.business.id); if (one.error) kept++; }   // already used by a sale or video: it stays
  }
  for (const r of rows.filter((x) => !x.created)) {
    await db.from('products').update({ selling_price_ngn: r.prev.price, cost_price_ngn: r.prev.cost, previous_cost_price_ngn: r.prev.prevCost, updated_at: new Date().toISOString() }).eq('id', r.id).eq('business_id', actor.business.id);
  }
  return reply(actor.phone).text('↩️ Done. Your products are back as they were.', ...(kept ? [`${kept} new product${kept === 1 ? '' : 's'} already used in a sale or video ${kept === 1 ? 'stays' : 'stay'} on your list.`] : []));
}
