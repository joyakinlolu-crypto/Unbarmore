import { createHash } from 'node:crypto';
import { recordLimitHit } from '../lib/limitHits.js';
import { env } from '../config/env.js';
import { namedOpRef } from '../lib/opScope.js';
import { PLANS, PRICES_NGN } from '../config/plans.js';
import { consumeQuota, db, getBatchRows, refundQuota, refundUnlessLedgered, setReceiptUrl, signedUrl, uploadFile, type Actor } from '../db/supabase.js';
import { businessContact } from '../lib/contact.js';
import { ngn, ngnShort } from '../lib/money.js';
import { displayPhone, maskPhone } from '../lib/phone.js';
import { receiptPdf } from '../services/pdfGenerator.js';
import { reply, type Reply } from '../services/whatsapp.js';
import { loadLogo, logoPrompt } from './branding.js';
import { BTN, canTouchBatch, quotaReply } from './ledger.js';
import { can } from '../lib/permissions.js';
import { needsBusinessName, nameFirstReply } from '../lib/nameGate.js';
import { brandFor } from '../lib/brandColour.js';

export interface ReceiptLine { description: string; quantity: number; unitPrice: number | null; amount: number }

/** The text that travels with the PDF when the owner forwards it — readable even if the customer never opens the file. */
export function receiptCaption(o: { businessName: string; receiptNumber: string; customer: string | null; lines: ReceiptLine[]; amountPaid: number; method: string; remaining: number; date: string; /** 'total' (owner: the customer's whole balance), 'entry' (staff: this sale's unpaid part), 'hidden' (staff payment receipt). */ balanceScope?: 'total' | 'entry' | 'hidden' }): string {
  return [
    `🧾 *Receipt #${o.receiptNumber}*`,
    `*${o.businessName}*`,
    `Customer: ${o.customer ?? 'Walk-in customer'}`,
    ...o.lines.map((l) => `• ${l.description} — ${ngn(l.amount)}`),
    `Paid: ${ngn(o.amountPaid)}${o.method ? ` (${o.method})` : ''}`,
    ...(o.balanceScope === 'hidden' ? [] : [o.remaining > 0 ? `*${o.balanceScope === 'entry' ? 'Balance on this sale' : 'Balance remaining'}: ${ngn(o.remaining)}*` : `*${o.balanceScope === 'entry' ? 'Balance on this sale' : 'Balance remaining'}: ₦0 — fully paid ✅*`]),
    `Date: ${o.date}`,
    'Thank you for your patronage 🙏',
  ].join('\n');
}

const fmtDate = (iso: string) => new Date(new Date(iso).getTime() + 3600_000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Most recent confirmed sale / debt payment (optionally for one customer). */
export async function latestReceiptBatch(actor: Actor, customerName?: string): Promise<string | null> {
  let q = db.from('transactions').select('batch_id').eq('business_id', actor.business.id).eq('status', 'confirmed')
    .in('tx_type', ['sale', 'debt_repayment']).order('confirmed_at', { ascending: false, nullsFirst: false }).limit(1);
  if (actor.isStaff) q = q.eq('logged_by_user_id', actor.user.id);   // staff: only receipts for what they logged themselves
  const name = (customerName ?? '').replace(/[^\p{L}\p{N} .'-]/gu, '').trim();
  if (name) {
    const { data: cs } = await db.from('customers').select('id').eq('business_id', actor.business.id).ilike('name', `%${name}%`).limit(20);
    const ids = (cs ?? []).map((c) => c.id as string);
    if (!ids.length) return null;
    q = q.in('customer_id', ids);
  }
  const { data } = await q.maybeSingle();
  const confirmed = (data?.batch_id as string | undefined) ?? null;
  if (name) return confirmed;
  // "RECEIPT" with no name means the entry the owner is working on NOW. If a newer entry is still waiting for Confirm, it is that one: handing back
  // an older customer's receipt instead is the wrong receipt, to the wrong person.
  let p = db.from('transactions').select('batch_id, created_at').eq('business_id', actor.business.id).eq('status', 'pending_confirm')
    .in('tx_type', ['sale', 'debt_repayment']).gte('created_at', new Date(Date.now() - 6 * 3_600_000).toISOString()).order('created_at', { ascending: false }).limit(1);
  if (actor.isStaff) p = p.eq('logged_by_user_id', actor.user.id);
  const { data: waiting } = await p.maybeSingle();
  if (!waiting) return confirmed;
  if (!confirmed) return waiting.batch_id as string;
  const { data: last } = await db.from('transactions').select('confirmed_at').eq('batch_id', confirmed).order('confirmed_at', { ascending: false, nullsFirst: false }).limit(1).maybeSingle();
  const lastAt = last?.confirmed_at ? Date.parse(last.confirmed_at as string) : 0;
  return Date.parse(waiting.created_at as string) > lastAt ? (waiting.batch_id as string) : confirmed;
}

type ReceiptRow = Awaited<ReturnType<typeof getBatchRows>>[number];
/** Sends one extra WhatsApp message now (the worker's own safe sender). The bulk send is the one place a single tap produces several messages. */
export type BulkSender = (r: Reply, key: string) => Promise<boolean>;
const short = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1) + '…' : t);
const lineTitle = (t: ReceiptRow) => `${t.tx_type === 'debt_repayment' ? 'Payment' : t.description} ${ngnShort(Number(t.tx_type === 'debt_repayment' ? t.amount_paid_ngn : t.total_amount_ngn))}`;

/**
 * One document message: the customer receipt PDF + a forward-ready caption.
 * Regenerated each time (so the remaining balance is current), but only the FIRST generation counts toward the PDF quota.
 *
 * `mode`: undefined = decide; 'one' = all lines on one receipt; 'pick' = let the owner choose a sale; 'L<n>' = just sale number n.
 * Several sales in one message with no single named customer are never assumed to belong to one person: we ask.
 */
export async function customerReceiptReply(actor: Actor, batchId: string | null, forName?: string, mode?: string, send?: BulkSender): Promise<Reply> {
  if (needsBusinessName(actor.business)) return nameFirstReply(actor, 'receipt');   // the name is asked after the first win: never print "My Business" for a customer
  if (!batchId) {
    return reply(actor.phone).text(forName ? `I can't find a recent sale or payment for "${forName}".` : 'No receipt yet — log a sale first (e.g. "sold 2 lace 50k cash"), then tap 🧾 Customer Receipt.');
  }
  // "+anon" on the mode means the owner already heard "no buyer name" and chose to go ahead.
  const anonOk = mode === 'anon' || /\+anon$/.test(mode ?? '');
  if (anonOk) mode = mode === 'anon' ? undefined : mode!.replace(/\+anon$/, '');
  const all = await getBatchRows(batchId);
  // Own business only, and a staff member only for entries THEY logged: a receipt carries the customer's remaining balance, so it is not a way to look up other people's sales.
  if (!canTouchBatch(actor, all)) return reply(actor.phone).text('I can\'t find that entry any more.');
  let rows = all.filter((t) => t.status === 'confirmed' && (t.tx_type === 'sale' || t.tx_type === 'debt_repayment'));
  if (!rows.length) {
    const waiting = all.filter((t) => t.status === 'pending_confirm');
    const what = waiting.slice(0, 2).map((t) => `${t.description}${t.customers?.name ? ` for ${t.customers.name}` : ''} (${ngn(Number(t.total_amount_ngn))})`).join(' · ');
    return reply(actor.phone).text(`⏳ ${what ? `Your latest entry, *${what}*, ` : 'That entry '}isn't confirmed yet, so I can't make its receipt.`, 'Tap ✅ Confirm, then ask for the receipt again.')
      .button(BTN.confirm(batchId), '✅ Confirm');
  }
  // The latest CONFIRMED sale is old: say whose it is before sending, so an old customer's receipt is never handed over as if it were the new one.
  const stamps = rows.map((t) => (t.confirmed_at ? Date.parse(String(t.confirmed_at)) : NaN)).filter((n) => Number.isFinite(n));
  const ageMs = stamps.length ? Date.now() - Math.max(...stamps) : 0;                  // no confirmation time recorded: do not guess it is old
  if (mode === 'old') mode = undefined;
  else if (!forName && !mode && !send && ageMs > 20 * 3_600_000) {
    const who = rows.find((t) => t.customers?.name)?.customers?.name ?? 'a walk-in customer';
    return reply(actor.phone)
      .text(`🧾 Your latest *confirmed* sale is *${who}*, ${fmtDate(String(rows[0]!.transaction_date))} (${short(rows[0]!.description, 40)} ${ngn(Number(rows[0]!.total_amount_ngn))}).`, 'Is that the receipt you want?', 'For someone else, say *RECEIPT* and their name, like _RECEIPT Ibrahim_.')
      .button(`RCPT:${batchId}:old`, '✅ Yes, this one');
  }

  // "RECEIPT Mama" on a batch with several people: only her lines.
  if (forName) {
    const mine = rows.filter((t) => t.customers?.name && t.customers.name.toLowerCase().includes(forName.toLowerCase()));
    if (mine.length) rows = mine;
  }

  // One-time question: a logo (or "use my name"). Staff can't change branding, so they skip it.
  if (!actor.isStaff && actor.business.logo_url == null) return logoPrompt(actor.phone, batchId);

  // 'C<customer id>' = just that buyer's lines (the buttons shown right after naming the buyers of a sale)
  const buyer = /^C([0-9a-f-]{36})$/i.exec(mode ?? '');
  if (buyer) {
    rows = rows.filter((t) => t.customer_id === buyer[1]);
    if (!rows.length) return reply(actor.phone).text('I can\'t find that buyer\'s sale any more. Say *RECEIPT* and I will help.');
  }
  const sales = rows.filter((t) => t.tx_type === 'sale');
  const sameCustomer = rows.every((t) => t.customer_id && t.customer_id === rows[0]!.customer_id);
  if (!mode && sales.length >= 2 && !sameCustomer) {
    return reply(actor.phone)
      .text(`You logged *${sales.length} sales* in that message.`, 'Are they all for the *same customer*?')
      .button(`RCPT:${batchId}:one`, '✅ Same customer')
      .button(`RCPT:${batchId}:pick`, '👥 Different customers')
      .button(`RCPT:${batchId}:all`, '📤 Send all');
  }
  // Several sales for DIFFERENT people (the owner said so, or asked for every receipt) and some still have no buyer name: bring those to the table BEFORE any
  // receipt is made, so no receipt goes to the wrong person and none is made for "a walk-in" by accident. "Receipts anyway" skips this once.
  const unnamedSales = sales.filter((t) => !t.customer_id);
  if (!anonOk && !forName && sales.length >= 2 && unnamedSales.length > 0 && /^(?:all|pick\d*)$/.test(mode ?? '')) {
    return reply(actor.phone)
      .text(`👥 *${unnamedSales.length} of your ${sales.length} sales have no buyer name yet:*`, ...unnamedSales.slice(0, 6).map((t) => `• ${short(t.description, 40)}, ${ngn(Number(t.total_amount_ngn))}`),
        ...(unnamedSales.length > 6 ? [`…and ${unnamedSales.length - 6} more`] : []), '', 'Add the names first, so each receipt goes to the right person.')
      .button(BTN.buyer(batchId), '👤 Add names')
      .button(`RCPT:${batchId}:${mode}+anon`, '🧾 Receipts anyway');
  }
  const pickPage = /^pick(\d*)$/.exec(mode ?? '');
  if (pickPage) {
    const r = reply(actor.phone).text('Which sale is this receipt for?');
    // the buyer's NAME tells the buttons apart (the amount at the end of a long description used to be cut off, leaving identical buttons)
    const label = (t: (typeof rows)[number], n: number) => short(t.customers?.name ?? lineTitle(t), n);
    if (rows.length <= 3) rows.forEach((t, i) => r.button(`RCPT:${batchId}:L${i}`, `🧾 ${label(t, 17)}`));
    else {
      // WhatsApp lists hold 10 rows. Nine sales and a "next" row per page, except a last page that fits whole (so no sale is ever out of reach).
      const page = Number(pickPage[1] || 0), { from, to, hasNext } = pickWindow(rows.length, page);
      const menu = rows.slice(from, to).map((t, k) => ({ id: `RCPT:${batchId}:L${from + k}`, title: label(t, 24), description: short(lineTitle(t), 72) }));
      if (hasNext) menu.push({ id: `RCPT:${batchId}:pick${page + 1}`, title: `➡ Next ${Math.min(9, rows.length - to)} of ${rows.length - to}`.slice(0, 24), description: `Sales ${to + 1} to ${rows.length}`.slice(0, 72) });
      r.listMenu(page === 0 ? 'Choose a sale' : `Sales ${from + 1}-${to}`.slice(0, 20), menu);
    }
    return r;
  }
  // "Send all": one receipt per buyer. The first tap only COUNTS and checks the plan; nothing is sent until the owner taps the button it shows.
  const bulk = /^(all|go)(\d+)?$/.exec(mode ?? '');
  if (bulk) return bulk[1] === 'all' ? bulkPreview(actor, batchId, rows) : bulkSend(actor, batchId, rows, bulk[2] ? Number(bulk[2]) : Infinity, send);
  const line = /^L(\d+)$/.exec(mode ?? '');
  if (line) {
    const one = rows[Number(line[1])];
    if (!one) return reply(actor.phone).text('I can\'t find that sale. Say RECEIPT to try again.');
    rows = [one];
  }

  // A receipt with no buyer cannot be followed up later (no history, no chasing, no thanking). Ask once; "Receipt anyway" goes ahead.
  if (!anonOk && !rows.some((t) => t.customers?.name)) {
    return reply(actor.phone)
      .text('👤 *This receipt has no customer name.*', 'With a name, you can follow up on them later: their history, what they owe, and a thank-you or win-back message.', 'Add the buyer (name, and phone number if you have it), or make the receipt as it is.')
      .button(BTN.buyer(batchId), '👤 Add buyer')
      .button(`RCPT:${batchId}:${mode ? `${mode}+anon` : 'anon'}`, '🧾 Receipt anyway');
  }

  const made = await makeReceipt(actor, batchId, rows, { suffix: line ? `-${Number(line[1]) + 1}` : buyer ? `-${createHash('sha1').update(buyer[1]!.toLowerCase()).digest('hex').slice(0, 5).toUpperCase()}` : '', quotaTag: mode ?? '' });
  if (!made.ok) return quotaReply(actor, 'pdf_receipts_used_this_month');
  return reply(actor.phone).document(made.url, `Receipt-${made.receiptNumber}.pdf`).text(made.caption);
}

// ───────────── making the receipt PDF ─────────────

export type MadeReceipt = { ok: true; url: string; receiptNumber: string; caption: string } | { ok: false };

/**
 * Makes the receipt PDF for these confirmed rows (the one place receipts are made, for WhatsApp and for the app): the same layout, the customer's balance rules,
 * the owner's logo and colour, the plan's allowance (only the FIRST making of a receipt counts) and the stored copy. `suffix` tells receipts of the same entry apart.
 */
export async function makeReceipt(actor: Actor, batchId: string, rows: ReceiptRow[], opts: { suffix: string; quotaTag: string }): Promise<MadeReceipt> {
  const firstTime = !rows.some((t) => t.receipt_pdf_url);
  if (firstTime && !(await consumeQuota(actor.business, 'pdf_receipts_used_this_month', 1, namedOpRef(`batch:${batchId}:receipt:${opts.quotaTag}`)))) return { ok: false };
  // INTERIM (replaced by the usage ledger): a PDF that could not be made must not use up the monthly allowance.
  try {

    const customerId = rows.find((t) => t.customer_id)?.customer_id ?? null;
    const customer = rows.find((t) => t.customers?.name)?.customers?.name ?? null;
    let remaining = rows.reduce((a, t) => a + Math.max(0, Number(t.total_amount_ngn) - Number(t.amount_paid_ngn)), 0); // unnamed customer: this sale's unpaid part
    // The owner's receipt shows the customer's TOTAL balance. A staff member's must not: logging a ₦1 sale and asking for the receipt would otherwise
    // reveal what a customer owes overall, which staff are only allowed to learn as a yes/no. Staff get this entry's own unpaid part, and a payment
    // receipt (no sale on it) shows no balance at all.
    if (customerId && can(actor, 'customer_balance')) {
      const { data } = await db.from('customers').select('outstanding_debt_ngn').eq('id', customerId).maybeSingle();
      if (data) remaining = Number(data.outstanding_debt_ngn);
    }
    const balanceScope: 'total' | 'entry' | 'hidden' = can(actor, 'customer_balance') ? 'total' : rows.some((t) => t.tx_type === 'sale') ? 'entry' : 'hidden';
    const lines: ReceiptLine[] = rows.map((t) => t.tx_type === 'debt_repayment'
      ? { description: 'Payment towards your balance', quantity: 1, unitPrice: null, amount: Number(t.amount_paid_ngn) }
      : { description: t.description, quantity: Number(t.quantity), unitPrice: t.unit_price_ngn ? Number(t.unit_price_ngn) : null, amount: Number(t.total_amount_ngn) });
    const amountPaid = rows.reduce((a, t) => a + Number(t.amount_paid_ngn), 0);
    const method = rows.find((t) => t.payment_method)?.payment_method ?? '';
    const saleDate = rows[0]!.transaction_date;
    const receiptNumber = `${new Date(new Date(saleDate).getTime() + 3600_000).toISOString().slice(2, 10).replace(/-/g, '')}-${batchId.slice(0, 4).toUpperCase()}${opts.suffix}`;
    const date = fmtDate(saleDate);

    const pdf = await receiptPdf({
      businessName: actor.business.name, rcNumber: actor.business.rc_number, receiptNumber, dateWat: date, customerName: customer,
      // A transaction row carries no phone number: this one is ALWAYS the customer's stored number. Staff are not given customer phone numbers, so it is masked for them.
      customerPhone: ((p) => (can(actor, 'view_customers') ? p : maskPhone(p)))(displayPhone(rows.find((t) => t.customers?.phone_number)?.customers?.phone_number ?? null)), businessContact: businessContact(actor.business),
      lines, amountPaid, paymentMethod: method || '—', remainingBalance: remaining, balanceAsAt: fmtDate(new Date().toISOString()), balanceScope,
      logo: await loadLogo(actor.business),
      brand: brandFor(actor.business)?.primary ?? null,   // the owner's own colour on Starter and Growth; default green otherwise
      promo: PLANS[actor.business.subscription_tier].watermark === 'none' ? null : { botNumber: env.WHATSAPP_DISPLAY_NUMBER, referralCode: actor.business.referral_code, businessName: actor.business.name },
    });
    const path = await uploadFile('pdf-receipts', `${actor.business.id}/${receiptNumber}.pdf`, pdf, 'application/pdf');
    await setReceiptUrl(batchId, path);
    return { ok: true, url: await signedUrl('pdf-receipts', path), receiptNumber, caption: receiptCaption({ businessName: actor.business.name, receiptNumber, customer, lines, amountPaid, method, remaining, date, balanceScope }) };
  } catch (e) {
    if (firstTime) await refundUnlessLedgered(() => refundQuota(actor.business.id, 'pdf_receipts_used_this_month')).catch(() => undefined);
    throw e;
  }
}

// ───────────── a receipt for everybody (catch-up) ─────────────

/** Where a page of the "which sale?" list starts and ends. Pages hold 9 (the 10th row is "next"); a last page that fits in 10 holds them all. */
export function pickWindow(total: number, page: number): { from: number; to: number; hasNext: boolean } {
  const from = Math.min(page * 9, Math.max(0, total - 1)), remaining = total - from;
  return remaining <= 10 ? { from, to: total, hasNext: false } : { from, to: from + 9, hasNext: true };
}

export const MAX_BULK_RECEIPTS = 30;
interface Target { mode: string; label: string; first: boolean }

/**
 * One receipt per BUYER (all of a named buyer's lines on one receipt) and one per unnamed sale (labelled "Walk-in customer"), in the order they were recorded.
 * `first` = no receipt was made for it yet, so making it uses one of the plan's monthly receipts.
 */
export function bulkTargets(rows: ReceiptRow[]): Target[] {
  const out: Target[] = []; const seen = new Set<string>();
  rows.forEach((t, i) => {
    if (t.customer_id) {
      if (seen.has(t.customer_id)) return; seen.add(t.customer_id);
      const mine = rows.filter((x) => x.customer_id === t.customer_id);
      out.push({ mode: `C${t.customer_id}`, label: t.customers?.name ?? 'Customer', first: !mine.some((x) => x.receipt_pdf_url) });
    } else out.push({ mode: `L${i}`, label: 'Walk-in customer', first: !t.receipt_pdf_url });
  });
  return out;
}

function receiptRoom(actor: Actor): number {
  const cap = PLANS[actor.business.subscription_tier].pdf_receipts_used_this_month;
  return cap < 0 ? Infinity : Math.max(0, cap - Number(actor.business.pdf_receipts_used_this_month ?? 0));
}

function bulkPreview(actor: Actor, batchId: string, rows: ReceiptRow[]): Reply {
  const targets = bulkTargets(rows);
  const sales = rows.filter((t) => t.tx_type === 'sale').length, named = targets.filter((t) => t.mode.startsWith('C')).length, walkIn = targets.length - named;
  const r = reply(actor.phone);
  if (targets.length > MAX_BULK_RECEIPTS) return r.text(`That is ${targets.length} receipts. I send up to ${MAX_BULK_RECEIPTS} at a time, so please make the rest one by one (say *RECEIPT Ada*).`);
  const need = targets.filter((t) => t.first).length, room = receiptRoom(actor);
  r.text(`📤 *${sales} sale${sales === 1 ? '' : 's'}, ${named} buyer${named === 1 ? '' : 's'}${walkIn ? ` and ${walkIn} with no name (they get a "Walk-in customer" receipt each)` : ''}.*`,
    `That is *${targets.length} receipt${targets.length === 1 ? '' : 's'}*, one PDF each, sent one after the other. Forward each to its buyer.`);
  if (need <= room) return r.button(`RCPT:${batchId}:go`, `📤 Send all ${targets.length}`.slice(0, 20));
  void recordLimitHit(actor.business, 'pdf_receipts_used_this_month');   // measurement only
  r.text('', `⚠️ Your plan has *${room}* free receipt${room === 1 ? '' : 's'} left this month and this needs *${need}*.`,
    room > 0 ? `I can send the first ${room} now. Starter (${ngn(PRICES_NGN.starter_5k.monthly)}/mo) has unlimited receipts.` : `Starter (${ngn(PRICES_NGN.starter_5k.monthly)}/mo) has unlimited receipts.`);
  if (room > 0) r.button(`RCPT:${batchId}:go${room}`, `📤 Send first ${room}`.slice(0, 20));
  return r.button('PLANS', '⭐ See plans');
}

async function bulkSend(actor: Actor, batchId: string, rows: ReceiptRow[], limit: number, send?: BulkSender): Promise<Reply> {
  const targets = bulkTargets(rows);
  if (!send) return reply(actor.phone).text('I could not send those just now. Please try again.');
  if (targets.length > MAX_BULK_RECEIPTS) return bulkPreview(actor, batchId, rows);
  const room = receiptRoom(actor), allowFirsts = Math.min(limit, room);
  let firsts = 0, done = 0; const failed: string[] = []; let stoppedAt: string | null = null; let ran = 0;
  const todo = targets.filter((t) => { if (!t.first) return true; if (firsts >= allowFirsts) return false; firsts++; return true; });
  const held = targets.length - todo.length;
  await send(reply(actor.phone).text(`📤 Sending ${todo.length} receipt${todo.length === 1 ? '' : 's'}…`), 'start');
  for (const t of todo) {
    ran++;
    try {
      const made = await customerReceiptReply(actor, batchId, undefined, `${t.mode}+anon`);
      if ((made.toPayload() as { type?: string }).type !== 'document') { stoppedAt = t.label; break; }      // the plan ran out, or the entry changed: stop, never half-guess
      if (await send(made, t.mode)) done++; else failed.push(t.label);
    } catch (e) {
      console.error('[receipts] bulk receipt failed', String((e as Error)?.message ?? e).slice(0, 160));
      failed.push(t.label);
    }
    if (ran % 5 === 0 && ran < todo.length) await send(reply(actor.phone).text(`…${ran} of ${todo.length} sent`), `p${ran}`);
  }
  const r = reply(actor.phone).text(`✅ *${done} of ${todo.length} receipt${todo.length === 1 ? '' : 's'} sent.* Forward each to its buyer.`);
  if (failed.length) r.text('', `⚠️ Could not make: ${failed.slice(0, 6).join(', ')}${failed.length > 6 ? ` and ${failed.length - 6} more` : ''}. Tap *Send all* again: the ones already made are not charged twice.`);
  if (stoppedAt) r.text('', `I stopped at ${stoppedAt}: your free receipts for this month ran out, or that entry changed.`);
  if (held > 0 || stoppedAt) r.text('', `${held > 0 ? `${held} receipt${held === 1 ? ' was' : 's were'} not sent. ` : ''}Starter (${ngn(PRICES_NGN.starter_5k.monthly)}/mo) has unlimited receipts.`).button('PLANS', '⭐ See plans');
  return r;
}
