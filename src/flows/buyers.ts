import { db, getBatchRows, missingFunction, setSession, undoBatch, upsertCustomer, type Actor } from '../db/supabase.js';
import { reply, type Reply } from '../services/whatsapp.js';
import { ngn } from '../lib/money.js';
import { parseBuyerSpec, type BuyerSpec } from '../lib/buyerSpec.js';
import { parseLineBuyers } from '../lib/lineBuyers.js';
import { extractPhones } from '../lib/buyerPhone.js';
import { canTouchBatch } from './ledger.js';
import { BUYER_WINDOW_MS, describeSale, findUnnamedSaleBatch, OFFER_WINDOW_MS, type SaleBatch, type UnnamedSale } from './buyerOffer.js';

/**
 * Putting a buyer's name on a sale that is ALREADY recorded (so the customer's total, their debt and the "who has gone quiet" list learn about it),
 * instead of recording the sale again. Three ways in, one engine (the database function attach_sale_buyers, migration 028, does the money in one atomic step):
 *   - the [👤 Add buyer] button under a confirmed sale, then the name(s) in the next message (state AWAITING_BUYER)
 *   - typing  BUYER Segun Obanla  /  BUYER 3 Segun, 2 Mrs Olanrewaju  /  that was for Segun
 *   - [👥 Use as buyers] under new entries that look like the buyers of the last sale (see buyerOffer.ts)
 * Nothing is overwritten (a sale that already has a buyer is refused), nothing is guessed (the names must be clear and a split must add up), and a staff member
 * can only do this on entries they logged.
 */
const GUIDE = 'Send the buyer\'s name, and their phone number if you have it, like *Segun Obanla 08031234567*. If it went to several people, send how many each, like *3 Segun Obanla, 2 Mrs Olanrewaju*.';
const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const qtyText = (n: number) => String(Number(n.toFixed(2)));

interface AttachRow { id: string; customer_id: string; quantity: number; total: number; paid: number }
type AttachResult = { ok: true; rows: AttachRow[] } | { ok: false; reason: string };

async function attach(actor: Actor, txId: string, parts: { customer_id: string; quantity: number }[]): Promise<AttachResult | 'unavailable'> {
  const { data, error } = await db.rpc('attach_sale_buyers', { p_business_id: actor.business.id, p_tx_id: txId, p_parts: parts });
  if (error) { if (missingFunction(error)) return 'unavailable'; throw new Error(`[buyers] attach failed: ${error.message}`); }
  const r = data as { ok?: boolean; reason?: string; rows?: AttachRow[] } | null;
  return r?.ok ? { ok: true, rows: r.rows ?? [] } : { ok: false, reason: r?.reason ?? 'unknown' };
}

const UNAVAILABLE = (actor: Actor) => reply(actor.phone).text('Adding a buyer to a recorded sale is not switched on yet. Please try again later. Your sale is safe.');
const NOTHING = (actor: Actor) => reply(actor.phone).text('I could not find a recent sale without a buyer\'s name. (I look back one day.) Send *BUYER* right after you record a sale, or tap *Add buyer* under it.');
const REFUSED: Record<string, string> = {
  already_named: 'That sale already has a buyer, so I left it alone.',
  not_found: 'I could not find that sale any more.', not_confirmed: 'That sale is not confirmed yet. Confirm it first.', not_a_sale: 'Only sales can have a buyer.',
  customer_not_found: 'I could not find one of those customers. Please try again.', bad_parts: 'I could not read those names and quantities. Please try again.', bad_quantity: 'That sale has no quantity to share.',
};

async function customerFor(actor: Actor, name: string): Promise<{ id: string; isNew: boolean }> {
  const { data } = await db.from('customers').select('id').eq('business_id', actor.business.id).eq('name_key', norm(name)).maybeSingle();
  if (data?.id) return { id: String(data.id), isNew: false };
  return { id: await upsertCustomer(actor.business.id, name), isNew: true };
}

/** The sale line(s) to name: those of the given batch (button / state), or the most recent unnamed sale. Ownership-checked; null = nothing to do. */
async function targetBatch(actor: Actor, batchId?: string | null): Promise<SaleBatch | null> {
  if (!batchId) return findUnnamedSaleBatch(actor, BUYER_WINDOW_MS);
  const all = await getBatchRows(batchId);
  if (!canTouchBatch(actor, all)) return null;
  const rows = all.filter((r) => r.tx_type === 'sale' && r.status === 'confirmed' && !r.customer_id && r.confirmed_at && Date.now() - Date.parse(r.confirmed_at) <= BUYER_WINDOW_MS);
  if (!rows.length) return null;
  const mapped: UnnamedSale[] = rows.map((r) => ({ id: r.id, batch_id: batchId, description: r.description, quantity: Number(r.quantity), total_amount_ngn: Number(r.total_amount_ngn), product_id: r.product_id, product_name: null, confirmed_at: r.confirmed_at!, logged_by_user_id: r.logged_by_user_id }));
  return { batchId, rows: mapped, confirmedAt: mapped[0]!.confirmed_at };
}

const INVALID: Record<string, string> = {
  empty: GUIDE, no_name: GUIDE, bad_name: `I could not read that as a name. ${GUIDE}`,
  several_names_no_quantities: `I see more than one name. Say how many each, like *3 Segun Obanla, 2 Mrs Olanrewaju*, or send just one name for the whole sale.`,
  mixed: 'Please give a quantity for every name, like *3 Segun Obanla, 2 Mrs Olanrewaju*, or send just one name.',
};

function summary(actor: Actor, names: Map<string, string>, isNew: Set<string>, rows: AttachRow[], single: boolean, desc: string, batchId: string): Reply {
  const nameOf = (id: string) => names.get(id) ?? 'the buyer';
  const fresh = [...isNew].map((id) => nameOf(id));
  const r = reply(actor.phone);
  if (single) r.text(`✅ Done. *${nameOf(rows[0]!.customer_id)}* is now the buyer of ${desc}.`);
  else r.text('✅ Done. I shared the sale between the buyers:', ...rows.map((x) => `• ${qtyText(x.quantity)} → *${nameOf(x.customer_id)}* (${ngn(x.total)})`), `The total is still ${ngn(rows.reduce((t, x) => t + x.total, 0))}: nothing was counted twice.`);
  if (fresh.length) r.text('', `🆕 New ${fresh.length > 1 ? 'customers' : 'customer'} added: ${fresh.map((n) => `*${n}*`).join(', ')}.`);
  r.text('', 'Now I can follow each buyer\'s total and tell you when someone has gone quiet.');
  // Carry straight on: the receipt is the next thing the owner wants (one button for one buyer; one per buyer for a split, up to three)
  const buyers = [...new Set(rows.map((x) => x.customer_id))];
  if (buyers.length === 1) r.button(`RCPT:${batchId}`, '🧾 Customer Receipt');
  else if (buyers.length <= 3) for (const id of buyers) r.button(`RCPT:${batchId}:C${id}`, `🧾 ${nameOf(id)}`);
  else r.button(`RCPT:${batchId}`, '🧾 Receipts');
  return r;
}


// ───────────── naming each line of a long batch ("1 Ada, 2 Femi, 3 Femi") ─────────────

interface SaleLine { id: string; no: number; description: string; quantity: number; total: number; customerId: string | null; buyer: string | null }

/**
 * Every confirmed sale line of a batch, numbered 1, 2, 3 … in the order they were typed. The numbers include lines that already have a buyer, so a number
 * means the same line every time ("3" never moves because "1" was named), and the owner can name them in several messages.
 */
async function saleLines(actor: Actor, batchId: string): Promise<SaleLine[]> {
  const all = await getBatchRows(batchId);
  if (!canTouchBatch(actor, all)) return [];
  return all.filter((r) => r.tx_type === 'sale' && r.status === 'confirmed')
    .map((r, i) => ({ id: r.id, no: i + 1, description: r.description, quantity: Number(r.quantity), total: Number(r.total_amount_ngn), customerId: r.customer_id, buyer: r.customers?.name ?? null }));
}
const lineText = (l: SaleLine) => `${l.no}. ${l.description}, ${ngn(l.total)}${l.buyer ? ` ✅ ${l.buyer}` : l.customerId ? ' ✅' : ''}`;
const LINES_GUIDE = 'Reply with the number and the name, like *1 Ada, 2 Femi, 3 Femi*. The same buyer for several in a row: *1-5 Ada*. One name for all of them: *ALL Ada*.';
const LINE_INVALID: Record<string, (d?: string) => string> = {
  mixed: () => `Please put a number before every name, like *1 Ada, 2 Femi*, or send just one name for all. ${''}`.trim(),
  bad_name: (d) => `I could not read "${d ?? ''}" as a name. Reply like *1 Ada, 2 Femi*.`,
  out_of_range: (d) => `There is no line ${d ?? ''} in that list. Nothing was changed.`,
  conflict: (d) => `Line ${d ?? ''} has two different names. Nothing was changed.`,
  bad_range: (d) => `I could not read "${d ?? ''}" as a range, like *1-5 Ada*. Nothing was changed.`,
};

async function applyLines(actor: Actor, batchId: string, lines: SaleLine[], assign: { line: number; name: string }[]): Promise<Reply> {
  const names = new Map<string, string>(); const isNew = new Set<string>();
  const done: { no: number; name: string }[] = []; const skipped: string[] = []; const failed: number[] = [];
  const ids = new Map<string, string>();                                       // one customer per distinct name, however many lines
  for (const a of assign) {
    const line = lines[a.line - 1]!;
    if (line.customerId) { skipped.push(`${a.line} (already ${line.buyer ?? 'named'})`); continue; }
    const key = a.name.toLowerCase();
    let id = ids.get(key);
    if (!id) { const c = await customerFor(actor, a.name); id = c.id; ids.set(key, id); names.set(id, a.name); if (c.isNew) isNew.add(id); }
    let res: Awaited<ReturnType<typeof attach>>;
    try { res = await attach(actor, line.id, [{ customer_id: id, quantity: line.quantity }]); }
    catch (e) { console.error('[buyers] naming one line failed', String((e as Error)?.message ?? e).slice(0, 160)); failed.push(a.line); continue; }
    if (res === 'unavailable') return UNAVAILABLE(actor);
    if (!res.ok) { if (res.reason === 'already_named') skipped.push(`${a.line} (already named)`); else failed.push(a.line); continue; }
    line.customerId = id; line.buyer = a.name; done.push({ no: a.line, name: a.name });
  }
  const left = lines.filter((l) => !l.customerId);
  const r = reply(actor.phone);
  if (done.length) r.text(`✅ *${done.length} sale${done.length === 1 ? '' : 's'} named:*`, ...done.map((d) => `${d.no} → ${d.name}`));
  else r.text('Nothing was named.');
  if (isNew.size) r.text('', `🆕 New ${isNew.size > 1 ? 'customers' : 'customer'} added: ${[...isNew].map((id) => `*${names.get(id)}*`).join(', ')}.`);
  if (skipped.length) r.text('', `Left as they were: ${skipped.join(', ')}.`);
  if (failed.length) r.text('', `⚠️ I could not name: ${failed.join(', ')}. Send them again.`);
  if (left.length) {
    r.text('', `*Still without a name (${left.length}):*`, ...left.map(lineText), '', 'Send more like that, or *cancel* when you are done.');
    return r;
  }
  r.text('', 'Every sale now has a buyer, so I can follow each buyer\'s total and tell you when someone has gone quiet.');
  return r.button(`RCPT:${batchId}:all`, '📤 Send receipts');
}

/** Applies what the owner typed to the target sale. Never throws on bad input; returns the reply to send. */
async function applySpec(actor: Actor, target: SaleBatch, spec: BuyerSpec): Promise<Reply> {
  if (spec.kind === 'invalid') return reply(actor.phone).text(INVALID[spec.reason] ?? GUIDE);
  const names = new Map<string, string>(); const isNew = new Set<string>();
  const resolve = async (name: string) => { const c = await customerFor(actor, name); names.set(c.id, name); if (c.isNew) isNew.add(c.id); return c.id; };

  if (spec.kind === 'single') {
    const id = await resolve(spec.name); const done: AttachRow[] = [];
    for (const row of target.rows) {
      const res = await attach(actor, row.id, [{ customer_id: id, quantity: row.quantity }]);
      if (res === 'unavailable') return UNAVAILABLE(actor);
      if (!res.ok) { if (done.length) break; return reply(actor.phone).text(REFUSED[res.reason] ?? 'I could not add the buyer. Nothing was changed.'); }
      done.push(...res.rows);
    }
    return summary(actor, names, isNew, done, true, target.rows.length > 1 ? `${target.rows.length} items` : describeSale(target.rows[0]!), target.batchId);
  }

  // a split: only for one sale line, and the quantities must add up to what was sold
  if (target.rows.length !== 1) return reply(actor.phone).text('That entry has several items, so I cannot share it between buyers. Send one name for all of it, or record the items one by one.');
  const line = target.rows[0]!;
  const sum = spec.parts.reduce((t, p) => t + p.qty, 0);
  if (Math.abs(sum - line.quantity) > 0.005) {
    const diff = line.quantity - sum;
    return reply(actor.phone).text(`Those add up to ${qtyText(sum)}, but the sale was ${qtyText(line.quantity)} (${line.description}). ${diff > 0 ? `Who bought the other ${qtyText(diff)}?` : 'Please check the numbers.'}`, 'Send all the names again, like *3 Segun Obanla, 2 Mrs Olanrewaju*.');
  }
  const parts: { customer_id: string; quantity: number }[] = [];
  for (const p of spec.parts) parts.push({ customer_id: await resolve(p.name), quantity: p.qty });
  const res = await attach(actor, line.id, parts);
  if (res === 'unavailable') return UNAVAILABLE(actor);
  if (!res.ok) return reply(actor.phone).text(res.reason === 'quantity_mismatch' ? 'Those quantities do not add up to the sale. Nothing was changed.' : (REFUSED[res.reason] ?? 'I could not add the buyers. Nothing was changed.'));
  return summary(actor, names, isNew, res.rows, res.rows.length === 1, describeSale(line), target.batchId);
}

/** [👤 Add buyer] and a bare "BUYER": ask who bought it, and listen for the answer. */
export async function startAddBuyer(actor: Actor, batchId?: string | null): Promise<Reply> {
  const target = await targetBatch(actor, batchId);
  if (!target) return NOTHING(actor);
  await setSession(actor.phone, 'AWAITING_BUYER', { batch_id: target.batchId });
  const lines = await saleLines(actor, target.batchId);
  if (lines.length >= 2) return reply(actor.phone).text(`👤 *Who bought these ${lines.length} sales?*`, ...lines.map(lineText), '', LINES_GUIDE, '(Say *cancel* to leave them.)');
  const total = target.rows.reduce((t, r) => t + r.quantity, 0);
  return reply(actor.phone).text('👤 *Who bought it?*', target.rows.length === 1 ? describeSale(target.rows[0]!) : `${target.rows.length} items from that entry`, '', GUIDE, `(A split must add up to ${qtyText(total)}.) Say *cancel* to leave it without a name.`);
}

/** The names arrive (typed after "BUYER", or as the answer to the question above). */
export async function addBuyerFromText(actor: Actor, rawText: string, batchId?: string | null): Promise<Reply> {
  const found = extractPhones(rawText);
  const text = found.clean;                                    // the name(s), exactly as before; the numbers are handled after
  if (!text && found.unnamed.length) return reply(actor.phone).text('I need the buyer\'s *name* with that number.', GUIDE);
  const out0 = await addBuyerNames(actor, text, batchId);
  if (!found.pairs.length) return out0;
  const notes = await savePhones(actor, found.pairs);
  return notes.length ? out0.text('', ...notes) : out0;
}

/** Saves each buyer's number on their customer record. A number already saved is never overwritten here (that is *Femi's number is …*). */
async function savePhones(actor: Actor, pairs: { name: string; phone: string }[]): Promise<string[]> {
  const notes: string[] = [];
  for (const p of pairs) {
    const { data } = await db.from('customers').select('id, phone_number').eq('business_id', actor.business.id).eq('name_key', norm(p.name)).maybeSingle();
    if (!data) continue;                                        // the name was not accepted, so there is nobody to attach it to
    if (!data.phone_number) { await db.from('customers').update({ phone_number: p.phone }).eq('id', data.id).eq('business_id', actor.business.id); notes.push(`📞 Saved ${p.name}'s number.`); }
    else if (data.phone_number !== p.phone) notes.push(`📞 ${p.name} already has a different number saved. To change it, send: _${p.name}'s number is ${p.phone}_`);
  }
  return notes;
}

async function addBuyerNames(actor: Actor, text: string, batchId?: string | null): Promise<Reply> {
  const spec = parseBuyerSpec(text);
  if (spec.kind === 'invalid' && spec.reason === 'cancel') { await setSession(actor.phone, 'IDLE', {}); return reply(actor.phone).text('OK, I left that sale without a name. Send *BUYER* any time within a day to add one.'); }
  const target = await targetBatch(actor, batchId);
  if (!target) { await setSession(actor.phone, 'IDLE', {}); return NOTHING(actor); }
  // A long batch: "1 Ada, 2 Femi, 3 Femi" names line by line (the numbers are the ones shown when the owner tapped Add buyer)
  const lines = await saleLines(actor, target.batchId);
  const byLine = lines.length >= 2 ? parseLineBuyers(text, lines.length) : null;
  if (byLine) {
    if (byLine.kind === 'invalid') return reply(actor.phone).text(LINE_INVALID[byLine.reason]!(byLine.detail), '', LINES_GUIDE);       // keeps waiting: the owner can retype
    const out = await applyLines(actor, target.batchId, lines, byLine.assign);
    if (lines.every((l) => l.customerId)) await setSession(actor.phone, 'IDLE', {}); else await setSession(actor.phone, 'AWAITING_BUYER', { batch_id: target.batchId });
    return out;
  }
  // ONE name for SEVERAL unnamed sales is ambiguous: a single buyer of everything, or only one of several buyers? Never guess (a guess puts every sale on one
  // person, and every receipt after it is wrong). "ALL Ada" says it is everything.
  const everyone = /^all\s+(.{2,60})$/i.exec(text.trim());
  const effective: BuyerSpec = everyone ? parseBuyerSpec(everyone[1]!) : spec;
  if (!everyone && effective.kind === 'single' && target.rows.length >= 2) {
    await setSession(actor.phone, 'AWAITING_BUYER', { batch_id: target.batchId });
    const shown = await saleLines(actor, target.batchId);
    return reply(actor.phone).text(
      `👥 You gave one name, *${effective.name}*, but there are *${target.rows.length} sales* without a buyer. Did ${effective.name} buy all of them?`,
      `• If yes, reply *ALL ${effective.name}*`,
      '• If they went to different people, name each one with its number:',
      ...shown.map(lineText), '', 'Like *1 Ada, 2 Femi, 3 Femi*. I will not make receipts until every sale has the right name.',
    );
  }
  const out = await applySpec(actor, target, effective);
  const failed = effective.kind === 'invalid';
  if (!failed) await setSession(actor.phone, 'IDLE', {});       // done (or refused for a reason the owner cannot fix by retyping); an unreadable answer keeps waiting
  return out;
}

/** [👥 Use as buyers] under new entries: put THEIR names on the earlier unnamed sale, then drop the new entries so nothing is counted twice. */
export async function useAsBuyers(actor: Actor, pendingBatchId: string): Promise<Reply> {
  const rows = await getBatchRows(pendingBatchId);
  if (!rows.length || !canTouchBatch(actor, rows) || rows.some((r) => r.status !== 'pending_confirm' || r.tx_type !== 'sale' || !r.customer_id)) return reply(actor.phone).text('That entry has expired. Send it again.');
  const sale = await findUnnamedSaleBatch(actor, OFFER_WINDOW_MS);
  const line = sale?.rows.length === 1 ? sale.rows[0]! : null;
  const sum = rows.reduce((t, r) => t + Number(r.quantity), 0);
  if (!line || !line.product_id || rows.some((r) => r.product_id !== line.product_id) || Math.abs(sum - line.quantity) > 0.005) {
    return reply(actor.phone).text('Those no longer match the last sale, so I changed nothing. Tap *Confirm* if these are new sales, or *Edit* to fix them.');
  }
  const res = await attach(actor, line.id, rows.map((r) => ({ customer_id: r.customer_id!, quantity: Number(r.quantity) })));
  if (res === 'unavailable') return UNAVAILABLE(actor);
  if (!res.ok) return reply(actor.phone).text(`${REFUSED[res.reason] ?? 'I could not add the buyers.'} Your new entries are still waiting: tap *Confirm* if they are new sales.`);
  try { await undoBatch(pendingBatchId); } catch (e) { console.error('[buyers] could not drop the duplicate pending entries', String((e as Error)?.message ?? e).slice(0, 160)); }
  const names = new Map<string, string>(rows.map((r) => [r.customer_id!, r.customers?.name ?? 'the buyer']));
  return summary(actor, names, new Set(), res.rows, res.rows.length === 1, describeSale(line), sale!.batchId);
}
