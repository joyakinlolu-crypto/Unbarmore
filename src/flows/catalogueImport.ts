import crypto from 'node:crypto';
import { db, type Actor } from '../db/supabase.js';
import { applyEdit, buildReview, parseReviewCommand, readyLine, renderReview, saveButtonTitle, statusOf, summarise, changesOf, nameKey, type CatalogueProduct, type Review, type ReviewRow } from '../lib/catalogueReview.js';
import { can, ownerOnlyReply } from '../lib/permissions.js';
import { formatStats, readStats, track, type StatsRedis } from '../lib/catalogueStats.js';
import { applyingKey, newToken, pendingKey, undoKey } from '../lib/pendingKeys.js';
import type { ListPhoto } from '../services/geminiBrain.js';
import { reply, type Reply } from '../services/whatsapp.js';
import type { KV } from './records.js';

/**
 * A photo of a product list, reviewed line by line before anything is saved (rules in lib/catalogueReview.ts).
 * What is stored while the owner reviews is only this shop's own list of lines, in Redis for 30 minutes: the photo itself is never kept.
 */
export interface CataloguePending { kind: 'catalogue'; businessId: string; supplier?: string; rows: ReviewRow[]; /** lines on the page that were not reviewed (page over the limit) */ beyondCap?: number }
export interface ReviewKV extends KV { get(key: string): Promise<string | null>; hincrby?(key: string, field: string, n: number): Promise<unknown>; expire?(key: string, s: number): Promise<unknown> }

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

const toReview = (p: CataloguePending): Review => ({ rows: p.rows, supplier: p.supplier, beyondCap: p.beyondCap ?? 0, skippedNoName: 0 });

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
  const replaced = old ? await kv.getdel(pendingKey(actor.phone, old)) : null;   // a newer photo replaces the older review: its Save button stops working
  const tk = newToken();
  const pending: CataloguePending = { kind: 'catalogue', businessId: actor.business.id, supplier: rv.supplier, rows: rv.rows, beyondCap: rv.beyondCap };
  await kv.set(pendingKey(actor.phone, tk), JSON.stringify(pending), 'EX', REVIEW_TTL_S);
  await kv.set(REVIEW_KEY(actor.phone), tk, 'EX', REVIEW_TTL_S);
  const s = summarise(rv);
  const bigs = rv.rows.reduce((n, r) => n + changesOf(r).filter((c) => c.big).length, 0);
  await track(kv, 'opened', actor.business.id);
  await track(kv, 'lines_read', actor.business.id, rv.rows.length);
  await track(kv, 'lines_held', actor.business.id, s.held + s.nearMatch + s.duplicates);
  await track(kv, 'lines_existing', actor.business.id, s.existing);
  await track(kv, 'lines_big_change', actor.business.id, bigs);
  if (replaced) await track(kv, 'replaced', actor.business.id);
  if (rv.beyondCap) await track(kv, 'over_limit', actor.business.id);
  return reply(actor.phone)
    .text(...(replaced ? ['🔁 Your earlier list was not saved. This new photo replaced it.', ''] : []), renderReview(rv))
    .followUp(buttonsReply(actor.phone, rv, tk));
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
  if (!raw) { await kv.set(REVIEW_KEY(actor.phone), '', 'EX', 1); await track(kv, 'expired', actor.business.id); return reply(actor.phone).text('That list has expired or was already saved. Nothing more was changed. If you still need it, send the photo again.'); }
  const pending = JSON.parse(raw) as CataloguePending;
  if (pending.businessId !== actor.business.id) { await kv.set(REVIEW_KEY(actor.phone), '', 'EX', 1); return reply(actor.phone).text('That list has expired. Send the photo again.'); }
  const rv = toReview(pending);
  const catalog = cmd.t === 'fix' && cmd.field === 'name' ? await loadCatalog(actor.business.id) : [];
  const lines = applyEdit(rv, cmd, catalog);
  await track(kv, ({ fix: 'edit_fix', remove: 'edit_remove', ok: 'edit_ok', apply: 'edit_apply', keep: 'edit_keep', same: 'edit_same_new', new: 'edit_same_new', show: null } as const)[cmd.t] ?? 'edit_ok', actor.business.id, cmd.t === 'show' ? 0 : 'ns' in cmd && Array.isArray(cmd.ns) ? cmd.ns.length : 1);
  await kv.set(pendingKey(actor.phone, tk), JSON.stringify({ ...pending, rows: rv.rows } satisfies CataloguePending), 'EX', REVIEW_TTL_S);
  await kv.set(REVIEW_KEY(actor.phone), tk, 'EX', REVIEW_TTL_S);
  if (cmd.t === 'show') return reply(actor.phone).text(renderReview(rv)).followUp(buttonsReply(actor.phone, rv, tk));
  return buttonsReply(actor.phone, rv, tk, lines.slice(0, 6));
}

// ───────────── Confirm ─────────────

type Prev = { cost: number; price: number; prevCost: number | null; /** what this import wrote: Undo only puts back a field that still holds this */ applied?: { price?: number; cost?: number } };
type UndoRow = { id: string; created: boolean; prev: Prev };
const APPLYING_TTL_S = 10 * 60;

/** A second tap on Save while the first is still saving, or after a crash mid-save: say so honestly instead of "expired", and offer Undo. Null when no save is in progress. */
export async function interruptedSaveReply(actor: Actor, kv: KV, tk: string): Promise<Reply | null> {
  const get = (kv as Partial<ReviewKV>).get;
  if (typeof get !== 'function') return null;
  const undoToken = await get.call(kv, applyingKey(actor.phone, tk));
  if (!undoToken) return null;
  await track(kv, 'save_interrupted', actor.business.id);
  return reply(actor.phone)
    .text('⏳ I am saving this list, or I was interrupted while saving it. Some products may already be added.', 'Wait a minute, then say *MY PRODUCTS* to see your list. If something looks wrong, tap Undo to remove what was added.')
    .button(`ACTUNDO:${undoToken}`, '↩️ Undo');
}

/**
 * Save what the owner approved, and only that. Every product is read again first, so a product that changed (or appeared) since the review is never overwritten:
 *  - new line → inserted, unless the name now exists (then skipped, nothing touched);
 *  - product already on the list → ONLY the price and/or cost the owner typed APPLY for, and only if it is still what the review showed; stock is never written.
 * The Undo record is written after every step, and a marker is left while saving, so a crash half-way never leaves products added with no way back.
 */
export async function applyCatalogue(actor: Actor, kv: KV, p: CataloguePending, undoToken: string, tk: string): Promise<Reply> {
  const businessId = actor.business.id;
  const rv = toReview(p);
  const toAdd = p.rows.filter((r) => statusOf(rv, r) === 'add' && r.match.kind === 'new');
  const toChange = p.rows.filter((r) => statusOf(rv, r) === 'existing' && changesOf(r).some((c) => c.taken));
  const undoRows: UndoRow[] = [];
  const stats = { added: 0, changed: 0, alreadyThere: 0, gone: 0, moved: 0 };
  const saveUndo = () => kv.set(undoKey(actor.phone, undoToken), JSON.stringify({ kind: 'catalogue', rows: undoRows }), 'EX', UNDO_TTL_S);
  await kv.set(applyingKey(actor.phone, tk), undoToken, 'EX', APPLYING_TTL_S);
  await saveUndo();
  let failed = false;
  try {
    const current = new Map<string, CatalogueProduct>();
    const names = [...toAdd, ...toChange].map((r) => nameKey(r.match.kind === 'existing' ? r.match.name : r.name));
    for (let i = 0; i < names.length; i += CHUNK) {
      const { data } = await db.from('products').select('id, name, name_key, stock_qty, cost_price_ngn, selling_price_ngn').eq('business_id', businessId).in('name_key', names.slice(i, i + CHUNK));
      for (const r of (data ?? []) as CatalogueProduct[]) current.set(r.name_key, r);
    }
    // 1. New products.
    const fresh = toAdd.filter((r) => { if (current.has(nameKey(r.name))) { stats.alreadyThere++; return false; } return true; });
    const rowOf = (r: ReviewRow) => ({ business_id: businessId, name: r.name, stock_qty: r.qty ?? 0, cost_price_ngn: r.cost ?? 0, selling_price_ngn: r.price ?? 0 });
    const created = (id: string): UndoRow => ({ id, created: true, prev: { cost: 0, price: 0, prevCost: null } });
    for (let i = 0; i < fresh.length; i += CHUNK) {
      const part = fresh.slice(i, i + CHUNK);
      const ins = await db.from('products').insert(part.map((r) => ({ ...rowOf(r), sku_code: newSku() }))).select('id');
      if (!ins.error && ins.data) { for (const x of ins.data) undoRows.push(created(x.id as string)); stats.added += ins.data.length; await saveUndo(); continue; }
      for (const r of part) {                                                // a code or name clashed: one at a time, never touching a product that exists
        let done = false;
        for (let t = 0; t < 4 && !done; t++) {
          const one = await db.from('products').insert({ ...rowOf(r), sku_code: newSku() }).select('id');
          if (!one.error && one.data?.[0]) { undoRows.push(created(one.data[0].id as string)); stats.added++; done = true; await saveUndo(); }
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
      const applied: { price?: number; cost?: number } = {};
      let moved = false;
      for (const c of changesOf(r)) {
        if (!c.taken) continue;
        if (c.field === 'price') { if (Number(cur.selling_price_ngn) !== m.price) { moved = true; continue; } patch.selling_price_ngn = c.to; applied.price = c.to; }
        else { if (Number(cur.cost_price_ngn) !== m.cost) { moved = true; continue; } patch.cost_price_ngn = c.to; patch.previous_cost_price_ngn = m.cost > 0 ? m.cost : null; applied.cost = c.to; }
      }
      if (moved) stats.moved++;
      if (!Object.keys(patch).length) continue;
      const { data: before } = await db.from('products').select('previous_cost_price_ngn').eq('id', cur.id).eq('business_id', businessId).maybeSingle();
      const prev: Prev = { cost: Number(cur.cost_price_ngn), price: Number(cur.selling_price_ngn), prevCost: (before?.previous_cost_price_ngn as number | null | undefined) ?? null, applied };   // everything Undo needs is read BEFORE writing
      patch.updated_at = new Date().toISOString();
      const up = await db.from('products').update(patch).eq('id', cur.id).eq('business_id', businessId);
      if (up.error) { stats.moved++; continue; }
      undoRows.push({ id: cur.id, created: false, prev });
      stats.changed++;
      await saveUndo();
    }
  } catch { failed = true; }
  await saveUndo();
  await kv.getdel(applyingKey(actor.phone, tk));
  await kv.set(REVIEW_KEY(actor.phone), '', 'EX', 1);

  const kept = p.rows.filter((r) => statusOf(rv, r) === 'existing').length - toChange.length;
  const notSaved = p.rows.filter((r) => ['held', 'near-match', 'duplicate'].includes(statusOf(rv, r))).length;
  const skipped = stats.alreadyThere + stats.moved + stats.gone;
  await track(kv, failed ? 'save_failed' : 'saved', businessId);
  await track(kv, 'saved_added', businessId, stats.added);
  await track(kv, 'saved_changed', businessId, stats.changed);
  await track(kv, 'saved_skipped_changed', businessId, skipped);
  const undoBtn = (r: Reply) => r.button(`ACTUNDO:${undoToken}`, '↩️ Undo');
  if (failed) {
    return undoBtn(reply(actor.phone).text(
      `⚠️ *Something went wrong while saving.* ${stats.added} new product${stats.added === 1 ? '' : 's'} ${stats.added === 1 ? 'was' : 'were'} added${stats.changed ? ` and ${stats.changed} price/cost updated` : ''} before it stopped. The rest was NOT saved.`,
      'Send the photo again to finish: anything already added shows as "already on your list" and is not changed. Or tap Undo to remove what was added.'));
  }
  return undoBtn(reply(actor.phone).text(
    `✅ *${stats.added} new product${stats.added === 1 ? '' : 's'} added*${stats.changed ? `, ${stats.changed} price/cost updated` : ''}.`,
    kept > 0 ? `${kept} already on your list ${kept === 1 ? 'was' : 'were'} left exactly as ${kept === 1 ? 'it was' : 'they were'}.` : '',
    'Stock of products already on your list was not changed.',
    notSaved ? `${notSaved} line${notSaved === 1 ? ' was' : 's were'} held and NOT saved. Send the photo again after fixing them.` : '',
    stats.alreadyThere ? `${stats.alreadyThere} ${stats.alreadyThere === 1 ? 'was' : 'were'} skipped because that name is already on your list.` : '',
    stats.moved || stats.gone ? `${stats.moved + stats.gone} ${stats.moved + stats.gone === 1 ? 'was' : 'were'} skipped because it changed after I read your photo.` : '',
    p.beyondCap ? `Your page had ${p.beyondCap} more line${p.beyondCap === 1 ? '' : 's'} than I check at once. Send a photo of just the lines that are left.` : '',
    '',
    'This only sets the numbers. It is not counted as a sale or a purchase, and past sales keep the cost they were sold at.',
    '_To undo this, tap the Undo button within 10 minutes. (Typing the word UNDO undoes your last sale, not this.)_',
  ));
}

/** Undo: remove the products this import added (any already used in a sale or video stay), and put back a price or cost only if it still holds what the import wrote. A price the owner changed again since is left alone. */
export async function undoCatalogue(actor: Actor, kv: KV, rows: UndoRow[]): Promise<Reply> {
  let kept = 0, leftAlone = 0, restored = 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const part = rows.slice(i, i + CHUNK).filter((r) => r.created);
    if (!part.length) continue;
    const del = await db.from('products').delete().eq('business_id', actor.business.id).in('id', part.map((r) => r.id));
    if (!del.error) continue;
    for (const r of part) { const one = await db.from('products').delete().eq('id', r.id).eq('business_id', actor.business.id); if (one.error) kept++; }   // already used by a sale or video: it stays
  }
  for (const r of rows.filter((x) => !x.created)) {
    const { data: cur } = await db.from('products').select('selling_price_ngn, cost_price_ngn').eq('id', r.id).eq('business_id', actor.business.id).maybeSingle();
    if (!cur) continue;
    const patch: Record<string, unknown> = {};
    const a = r.prev.applied;
    // Put a field back only if the import changed it AND it still holds what the import wrote (a field the owner edited again since stays as the owner left it).
    if (a?.price !== undefined) { if (Number(cur.selling_price_ngn) === a.price) patch.selling_price_ngn = r.prev.price; else leftAlone++; }
    if (a?.cost !== undefined) { if (Number(cur.cost_price_ngn) === a.cost) { patch.cost_price_ngn = r.prev.cost; patch.previous_cost_price_ngn = r.prev.prevCost; } else leftAlone++; }
    if (Object.keys(patch).length) { patch.updated_at = new Date().toISOString(); await db.from('products').update(patch).eq('id', r.id).eq('business_id', actor.business.id); restored++; }
  }
  await track(kv, 'undone', actor.business.id);
  if (leftAlone) await track(kv, 'undo_left_alone', actor.business.id, leftAlone);
  return reply(actor.phone).text('↩️ Done. Your products are back as they were.',
    ...(kept ? [`${kept} new product${kept === 1 ? '' : 's'} already used in a sale or video ${kept === 1 ? 'stays' : 'stay'} on your list.`] : []),
    ...(leftAlone ? [`${leftAlone} price/cost ${leftAlone === 1 ? 'was' : 'were'} left as it is now, because you changed ${leftAlone === 1 ? 'it' : 'them'} again after the import.`] : []));
}

/** Admin only (the caller checks): CATALOGUE STATS. Counts for the last 14 days, with business names for the top ten. */
export async function catalogueStatsReply(to: string, redis: StatsRedis): Promise<Reply> {
  const rep = await readStats(redis, 14);
  const ids = Object.keys(rep.byBusiness).slice(0, 50);
  const names: Record<string, string> = {};
  if (ids.length) {
    const { data } = await db.from('businesses').select('id, name').in('id', ids);
    for (const b of data ?? []) names[b.id as string] = b.name as string;
  }
  return reply(to).text(formatStats(rep, names));
}
