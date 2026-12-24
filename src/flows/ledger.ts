import { coverageWarning, unaccountedAmounts } from '../lib/priceListCoverage.js';
import { winInquiriesFor } from './inquiry.js';
import { freeWallText, type WallFacts } from '../lib/walls.js';
import { realBuyerName } from '../lib/placeholderName.js';
import { chargedViaLedger, namedOpRef } from '../lib/opScope.js';
import { BOOST_PACKS, PLANS, PRICES_NGN } from '../config/plans.js';
import { debtPaymentMomentLine } from '../lib/upgradeMoments.js';
import { shareNudgeDue, shareNudgeKey, shareNudgeLine } from '../lib/shareNudge.js';
import { remindersOff } from './reminders.js';
import { recordLimitHit, recordPrompt } from '../lib/limitHits.js';
import {
  upsertCustomer, debtors, claimOutbound,
  confirmBatch, consumeQuota, createPendingBatch, db, findBankSessionReuse, getBatchRows, getProduct,
  refundOp, refundQuota, refundUnlessLedgered, undoBatch, undoCharge, updateBusiness,
  type Actor, type PayMethod, type SourceChannel, type TxnDraft, type TxnRow,
} from '../db/supabase.js';
import type { BankAlert, TxnLine } from '../services/geminiBrain.js';
import { appendLedgerRows } from '../services/googleSheets.js';
import { reply, type Reply } from '../services/whatsapp.js';
import { ngn, ngnShort } from '../lib/money.js';
import { cleanDetail } from '../lib/quote.js';
import { todayLine } from './insights.js';
import { moneyBack, moneyBackLine } from './moneyBack.js';
import { creditWarning } from './creditWarning.js';
import { priceWarning } from './priceWarning.js';
import { duplicateWarning } from './duplicateWarning.js';
import { applyEach, doubtfulRows, unitCheckText } from './unitCheck.js';
import { buyerOffer } from './buyerOffer.js';
import { can, ownerOnlyReply, txCapability } from '../lib/permissions.js';
import { notifyOwner } from './staffNotices.js';
import { watDateKey, watDayLabel } from '../lib/money.js';
import { dayLabel, lagosDay } from '../lib/dateSpec.js';

export const BTN = {
  confirm: (batch: string) => `TXC:${batch}`,
  paidInFull: (batch: string) => `TXF:${batch}`,     // 💵 Paid in full: a sale saved with money owed and nobody named was really paid, so nothing is owed
  edit: (batch: string) => `TXE:${batch}`,
  delivery: (batch: string) => `TXV:${batch}`,       // 🚚 Customer paid delivery: the delivery money is the customer's, so it goes on the sale and the receipt
  each: (batch: string) => `TXP:${batch}`,           // Each, not total: the figure said was the price of ONE unit
  discard: (batch: string) => `TXX:${batch}`,
  undo: (batch: string) => `TXU:${batch}`,
  buyer: (batch: string) => `TXB:${batch}`,          // 👤 Add buyer: name who bought a sale that is already recorded
  date: (batch: string) => `TXD:${batch}`,           // 📅 Change date: put entries that are still waiting on the day they really happened
  asBuyers: (pending: string) => `TXA:${pending}`,   // 👥 Use as buyers: these new entries are really the buyers of the last sale
  receipt: (batch: string) => `RCPT:${batch}`,
  marginAccept: (productId: string, price: number) => `MSA:${productId}:${price}`,
  marginKeep: (productId: string) => `MSK:${productId}`,
};

const CATEGORY_DEFAULT: Record<TxnDraft['tx_type'], string> = {
  sale: 'Sales', restock: 'Inventory Restock', expense: 'Other', debt_repayment: 'Debt Repayment',
};

export function linesToDrafts(lines: TxnLine[]): TxnDraft[] {
  return lines.map((l) => {
    const pm = l.payment_method === 'unknown' ? null : (l.payment_method as PayMethod);
    const desc =
      l.type === 'expense' ? (l.category ?? 'Expense')
      : l.type === 'debt_repayment' ? `Debt repayment${l.customer_name ? ` — ${l.customer_name}` : ''}`
      : `${l.quantity} × ${l.item_name ?? 'item'}${cleanDetail(l.item_detail) ? ` (${cleanDetail(l.item_detail)})` : ''}`;
    return {
      tx_type: l.type,
      description: desc,
      category: l.type === 'expense' ? (l.category ?? 'Other') : CATEGORY_DEFAULT[l.type],
      quantity: l.quantity,
      unit_price_ngn: l.unit_price_ngn ?? (l.quantity > 0 ? Math.round(l.amount_ngn / l.quantity) : null),
      total_amount_ngn: l.amount_ngn,
      amount_paid_ngn: Math.min(l.amount_paid_ngn, l.amount_ngn || l.amount_paid_ngn),
      payment_method: pm,
      item_name: l.item_name ?? null,
      customer_name: realBuyerName(l.customer_name),
    };
  });
}

const ICON: Record<TxnDraft['tx_type'], string> = { sale: '💰', expense: '💸', restock: '📦', debt_repayment: '🤝' };

export function draftLine(d: TxnDraft): string {
  const bal = d.total_amount_ngn - d.amount_paid_ngn;
  const method = d.payment_method ? ` ${d.payment_method}` : '';
  let s = `${ICON[d.tx_type]} ${d.description} — ${ngn(d.total_amount_ngn)}`;
  if ((d.tx_type === 'sale' || d.tx_type === 'restock') && d.quantity >= 2 && d.total_amount_ngn > 0) s += ` _(${ngnShort(Math.round(d.total_amount_ngn / d.quantity))} each)_`;
  if (d.tx_type === 'sale' && bal > 0) s += ` (paid ${ngnShort(d.amount_paid_ngn)}${method}, *${realBuyerName(d.customer_name) ?? '❓who'} owes ${ngnShort(bal)}*)`;
  else if (method) s += ` (${method.trim()})`;
  return s;
}

/**
 * Metering rule: ONE confirmed inbound message = ONE unit of `tx_logged_this_month`, however many line items
 * Gemini extracts from it ("sold 2 lace, buy fuel, collect from Tunde" = 1). Only voice, text and forwarded SMS count;
 * screenshots/receipts are already metered by the OCR quota and must not be charged twice.
 */
export const countsTowardTxQuota = (source: SourceChannel): boolean =>
  source === 'whatsapp_voice' || source === 'whatsapp_text' || source === 'sms_forward' || source === 'web_form';   // an entry counts the same wherever it is made

/** Soft guard so "1 message = 1 unit" can't be abused by pasting a whole notebook into a single message. */
export const MAX_LINES_PER_MESSAGE = 25;

/** Step 1 of HITL: parse → pending batch → one reply with summary + [Confirm] [Edit]. */
/**
 * May this person act on this batch of entries? It must belong to their business, and a staff member may only touch entries THEY logged
 * (the owner may touch any entry of their own business). Used by confirm, undo, discard, edit and receipts.
 */
export function canTouchBatch(actor: Pick<Actor, 'business' | 'user' | 'isStaff'>, rows: { business_id: string; logged_by_user_id?: string | null }[]): boolean {
  if (!rows.length || rows.some((r) => r.business_id !== actor.business.id)) return false;
  return !actor.isStaff || rows.every((r) => r.logged_by_user_id === actor.user.id);
}

/** Money still owed on sales that have nobody named: a debt nobody could chase. 0 when every owed balance has a customer. */
export function owedWithoutName(lines: { tx_type: string; total_amount_ngn: number | string; amount_paid_ngn: number | string; customer_name?: string | null; customer_id?: string | null }[]): number {
  return lines.filter((d) => d.tx_type === 'sale' && !d.customer_id && !realBuyerName(d.customer_name ?? null) && Number(d.total_amount_ngn) > Number(d.amount_paid_ngn))
    .reduce((a, d) => a + Number(d.total_amount_ngn) - Number(d.amount_paid_ngn), 0);
}
export const whoOwesQuestion = (owed: number) => `❓ *Who owes the ${ngn(owed)}?* Send their name, like _Mama Tunde_. If it was all paid, tap *Paid in full*.`;

export async function proposeBatch(
  actor: Actor, source: SourceChannel, drafts: TxnDraft[], opts: { clarification?: string; prefix?: string; occurredAt?: string; datedBy?: 'sent' | 'said' | 'kept'; dateDoubt?: string; /** what the owner wrote or said, so any amount that did not become an entry is named */ sourceText?: string; onCoverage?: (warned: boolean) => void } = {},
): Promise<Reply> {
  const r = reply(actor.phone);
  // Pre-check only (no charge yet): don't walk a user through Confirm just to block them at the end.
  // The atomic charge happens at confirmation, in confirmAndRespond.
  // Staff may record sales and customer payments. Expenses and restock need the owner's switch (checked here too, in case a new route reaches this function).
  const refused = drafts.map((d) => txCapability(d.tx_type)).find((c) => !can(actor, c));
  if (refused) return ownerOnlyReply(actor, refused);
  const cap = PLANS[actor.business.subscription_tier].tx_logged_this_month;
  if (countsTowardTxQuota(source) && cap >= 0 && actor.business.tx_logged_this_month >= cap) return quotaReply(actor, 'tx_logged_this_month', await wallFacts(actor));

  const { batchId, rows: pendingRows } = await createPendingBatch(actor, source, drafts, opts.occurredAt);
  // Safety net: every amount in the owner's message must be in an entry or named here (never dropped silently).
  const missing = opts.sourceText ? unaccountedAmounts(opts.sourceText, drafts.flatMap((d) => [d.total_amount_ngn, d.amount_paid_ngn, d.unit_price_ngn, d.total_amount_ngn - d.amount_paid_ngn])) : [];
  if (opts.sourceText) opts.onCoverage?.(missing.length > 0);
  r.text(opts.prefix, drafts.length > 1 ? `I got ${drafts.length} entries:` : 'I got:', ...drafts.map(draftLine), ...(missing.length ? ['', ...coverageWarning(missing, 'entries')] : []));
  if (opts.occurredAt) r.text(opts.datedBy === 'said' ? `📅 Dated *${dayLabel(opts.occurredAt)}*, as you said.` : opts.datedBy === 'kept' ? `📅 Dated *${dayLabel(opts.occurredAt)}*, same as before.` : `🕒 Dated *${watDayLabel(opts.occurredAt)}*, when you sent it.`);
  const price = await priceWarning(actor.business.id, drafts).catch(() => null);   // a sale priced far from what the item usually sells for
  if (price) r.text('', price);
  const unit = await doubtfulRows(actor.business.id, pendingRows as never).catch(() => []);   // "at the rate of 16,000": for all, or for each?
  const unitText = unitCheckText(unit);
  if (unitText) r.text('', unitText);
  const credit = await creditWarning(actor.business.id, drafts, { amounts: can(actor, 'view_debtors') }).catch(() => null);
  if (credit) r.text('', credit);
  const repeat = await duplicateWarning(actor.business.id, drafts, batchId).catch(() => null);   // the same entry saved (or waiting) in the last 24 hours
  if (repeat) r.text('', repeat);
  if (opts.clarification) r.text('', `⚠️ ${opts.clarification} Tap Edit to fix.`);
  // "Sold 3 to Segun and 2 to Mrs O" right after "sold 5 honey" is usually the buyers of that sale, not two new sales: say so, and offer the shortcut.
  const offer = await buyerOffer(actor, drafts).catch(() => null);
  if (offer) r.text('', offer);
  const delivery = deliveryOffer(drafts);
  if (delivery) r.text('', delivery.text);
  if (opts.dateDoubt && !opts.occurredAt) r.text('', `❓ *Was this sold today?* You wrote “${opts.dateDoubt}”, and I could not tell which day that is. Tap *Yes, today* to save it for today, or *Change date* to choose the day.`);
  // Money owed with nobody named can not be saved as it is: it would be a debt nobody can chase. Ask who, instead of offering Confirm.
  const noName = owedWithoutName(drafts);
  if (noName > 0) {
    return r.text('', whoOwesQuestion(noName), '', '_Reply UNDO within 5 min to reverse._')
      .button(BTN.paidInFull(batchId), '💵 Paid in full').button(BTN.edit(batchId), '✏️ Edit').button(BTN.date(batchId), '📅 Change date');
  }
  r.text('', '_Reply UNDO within 5 min to reverse._')
    .button(BTN.confirm(batchId), opts.dateDoubt && !opts.occurredAt ? '✅ Yes, today' : '✅ Confirm')
    .button(BTN.edit(batchId), '✏️ Edit');
  // Three buttons is the most WhatsApp allows: the buyer shortcut takes the third place when it applies (the day can still be set by typing DATE Monday)
  const doubtful = !!opts.dateDoubt && !opts.occurredAt;
  if (unit.length) r.button(BTN.each(batchId), '🔁 Each, not total');
  else if (delivery && !doubtful) r.button(BTN.delivery(batchId), '🚚 Customer paid it');
  else r.button(offer && !doubtful ? BTN.asBuyers(batchId) : BTN.date(batchId), offer && !doubtful ? '👥 Use as buyers' : '📅 Change date');
  return r;
}

// ───────────── Low-stock warning ─────────────

export const LOW_STOCK_AT = 2;
export interface StockSnap { name: string; stock: number; cost: number }

async function stockSnapshot(rows: TxnRow[]): Promise<Map<string, StockSnap>> {
  const ids = [...new Set(rows.filter((t) => t.tx_type === 'sale' && t.product_id).map((t) => t.product_id!))];
  const out = new Map<string, StockSnap>();
  for (const id of ids) { const p = await getProduct(id); out.set(id, { name: p.name, stock: Number(p.stock_qty), cost: Number(p.cost_price_ngn) }); }
  return out;
}

/**
 * Warn when a sale leaves a TRACKED product at LOW_STOCK_AT units or fewer. "Tracked" = the owner has restocked it at some point
 * (it had stock before this sale, or a recorded cost). A product that was never restocked just sits at 0/negative and would
 * otherwise trigger a warning on every sale, which would train the owner to ignore the warnings that matter.
 */
export function lowStockLines(before: Map<string, StockSnap>, after: Map<string, StockSnap>): string[] {
  const lines: string[] = [];
  for (const [id, b] of before) {
    const a = after.get(id);
    if (!a || !(b.stock > 0 || b.cost > 0 || a.cost > 0) || a.stock > LOW_STOCK_AT) continue;
    lines.push(a.stock <= 0 ? `⚠️ *${a.name}* is sold out — restock soon.` : `⚠️ *${a.name}*: only ${a.stock} left — restock soon.`);
  }
  if (!lines.length) return [];
  return [...lines.slice(0, 3), ...(lines.length > 3 ? [`…and ${lines.length - 3} more running low.`] : []), 'Restock: say "bought 10 lace 15k each".'];
}

/** Step 2: confirm → apply → ONE reply carrying receipt PDF + today's profit (+ margin shield if a restock got dearer). */
/**
 * `askCostOnce(productId)`: returns true the first time we should ask about this product (the caller rate-limits it, e.g. once per 3 days).
 * Without a cost price a sale's profit is unknown, so after selling an item with no cost price we ask for it.
 */
/** A sale with no buyer's name cannot be won back later. True when this confirmation has such a sale, so the owner can be nudged to name the buyer. Pure. */
export const hasUnnamedSale = (rows: { tx_type: string; customer_id: string | null }[]): boolean => rows.some((t) => t.tx_type === 'sale' && !t.customer_id);

export async function confirmAndRespond(actor: Actor, batchId: string, askCostOnce?: (productId: string) => Promise<boolean>, nameTipOnce?: () => Promise<boolean>): Promise<Reply> {
  const before = await getBatchRows(batchId);
  if (!canTouchBatch(actor, before)) return reply(actor.phone).text('That entry has expired. Send it again.');
  // A pending entry made while the owner's switch was on must not be confirmed after it was switched off.
  const notAllowed = before.map((t) => txCapability(t.tx_type)).find((c) => !can(actor, c));
  if (notAllowed) { await undoBatch(batchId); return ownerOnlyReply(actor, notAllowed); }
  if (before.every((t) => t.status !== 'pending_confirm')) {
    return reply(actor.phone).text(before[0]!.status === 'confirmed' ? 'Already saved ✅' : 'That entry was cancelled.');
  }
  // An old Confirm button, or any other way in: a balance with nobody named is still not saved. Ask who, the same way.
  const noName = owedWithoutName(before.filter((t) => t.status === 'pending_confirm'));
  if (noName > 0) {
    return reply(actor.phone).text(whoOwesQuestion(noName))
      .button(BTN.paidInFull(batchId), '💵 Paid in full').button(BTN.edit(batchId), '✏️ Edit');
  }

  // Inflation Shield: capture old prices BEFORE confirm_batch overwrites cost_price_ngn.
  // Cost prices and margins are owner-only: staff are never shown the Inflation Shield, so it is not even computed for them.
  const shield = can(actor, 'view_cost_prices') ? await marginShieldCandidate(actor, before) : null;
  const stockBefore = await stockSnapshot(before); // for the low-stock warning

  // Charge exactly 1 unit per confirmed message (atomic cap check in SQL). Over the cap → discard the pending entry.
  const metered = countsTowardTxQuota(before[0]!.source_channel);
  if (metered && !(await consumeQuota(actor.business, 'tx_logged_this_month', 1, namedOpRef(`batch:${batchId}:tx`)))) {
    await undoBatch(batchId);
    return quotaReply(actor, 'tx_logged_this_month', await wallFacts(actor));
  }
  let applied = 0;
  try {
    applied = await confirmBatch(batchId);
  } catch (err) {
    // A retry confirms the same batch and reuses this charge (the ledger); only the older counters give it back here.
    if (metered) await refundUnlessLedgered(() => refundQuota(actor.business.id, 'tx_logged_this_month', 1));
    throw err;
  }
  if (applied === 0) { // lost a race with a concurrent confirm: nothing was confirmed by us, so don't keep the charge
    if (metered) {
      if (chargedViaLedger()) {
        // With the ledger both confirms share ONE charge for this batch: the loser must not refund the winner's. If NOBODY confirmed it
        // (the entry was undone or cancelled in between), the charge is for nothing and goes back now.
        if (!(await getBatchRows(batchId)).some((t) => t.status === 'confirmed')) await refundOp(`batch:${batchId}:tx`);
      } else await refundQuota(actor.business.id, 'tx_logged_this_month', 1);
    }
    return reply(actor.phone).text('Already saved ✅');
  }
  const rows = await getBatchRows(batchId);
  const r = reply(actor.phone);

  // The owner sees the day's totals after every entry. Staff get only a confirmation of THEIR entry: no sales, spending or profit of the business.
  if (can(actor, 'view_business_totals')) r.text(`✅ Saved ${rows.length > 1 ? `${rows.length} entries` : ''}`.trim(), await todayLine(actor.business.id));
  else r.text(`✅ Saved ${rows.length > 1 ? `${rows.length} entries` : ''}`.trim(), ...rows.map((t) => `• ${t.description}: ${ngn(Number(t.total_amount_ngn))}`));
  // Entries for another day do not change today's totals above: say which day they went to, so a catch-up never looks like a lost sale.
  if (rows[0]?.transaction_date && lagosDay(rows[0].transaction_date) !== watDateKey()) r.text(`📅 Counted on *${dayLabel(rows[0].transaction_date)}*, not today.`);

  // Very first entry ever: celebrate and point at the next step (keeps new owners from stalling after one try).
  if (actor.business.tx_logged_this_month === 0 && metered && !actor.isStaff && Date.now() - new Date(actor.business.created_at ?? Date.now()).getTime() < 3 * 86_400_000) {
    r.text('', '🎉 *First entry saved!* Next: tell me who owes you, like _Femi owes me 14k_');
  }

  // A sale to someone who had asked about it: close their inquiry, in one line of this same message (owner only: the notebook is the owner's pipeline).
  if (!actor.isStaff) {
    const byBuyer = new Map<string, number>();
    for (const t of rows) if (t.tx_type === 'sale' && t.customers?.name) byBuyer.set(t.customers.name, (byBuyer.get(t.customers.name) ?? 0) + Number(t.total_amount_ngn));
    const won = byBuyer.size ? await winInquiriesFor(actor.business.id, [...byBuyer].map(([name, amount]) => ({ name, amount }))) : [];
    if (won.length) r.text('', `🎯 ${won.join(', ')} asked about this earlier, and it is now a sale. Well done!`);
  }

  // The moment that sells the app: money owed to them just came in.
  const collected = rows.filter((t) => t.tx_type === 'debt_repayment').reduce((a, t) => a + Number(t.amount_paid_ngn), 0);
  if (collected > 0 && can(actor, 'view_business_totals')) {      // owner only: the all-time debt payments total is a business total
    const mbLine = await moneyBack(actor.business).then(moneyBackLine).catch(() => null);
    r.text('', `🎉 ${ngn(collected)} debt payment recorded.`, ...(mbLine ? [mbLine] : []));
    // The first recorded debt payment is a real result: say once what Starter keeps doing (trial and free only). Entries are never blocked.
    const moment = debtPaymentMomentLine(actor.business.subscription_tier);
    const upsellShown = !!moment && (await claimOutbound(actor.business.id, 'upsell_debt_payment', 'once').catch(() => false));
    if (upsellShown) { r.text('', moment!); void recordPrompt(actor.business, 'debts'); }
    // Once a month at most, and never beside the upgrade line: invite them to bring another shop (a line of this same reply, so it costs no extra message).
    const ageDays = (Date.now() - new Date(actor.business.created_at ?? Date.now()).getTime()) / 86_400_000;
    if (shareNudgeDue({ ageDays, upsellShownNow: upsellShown }) && !(await remindersOff(actor.business.id).catch(() => true)) && (await claimOutbound(actor.business.id, 'share_nudge', shareNudgeKey()).catch(() => false))) r.text('', shareNudgeLine());
  }

  // Low stock after this sale?
  const stockAfter = await stockSnapshot(rows);
  const lows = lowStockLines(stockBefore, stockAfter);
  if (lows.length) r.text('', ...lows);

  // Profit needs the cost price. Ask (rarely) for items sold without one.
  if (askCostOnce && can(actor, 'view_cost_prices')) {      // staff are never asked for, or told about, cost prices
    const unknown: string[] = [];
    for (const [id, p] of stockAfter) if (p.cost <= 0 && (await askCostOnce(id).catch(() => false))) unknown.push(p.name);
    if (unknown.length) {
      const list = unknown.slice(0, 2).map((n) => `*${n}*`).join(' and ');
      r.text('', `💡 What ${unknown.length > 1 ? 'do' : 'does'} ${list} cost you? Say _${unknown[0]!.toLowerCase()} costs me 15k_ and I'll be able to work out your profit, not just your sales.`);
    }
  }

  // Win-back only works for customers we know. Once in a while, when a sale had no buyer's name, say how to add one.
  if (nameTipOnce && !actor.isStaff && hasUnnamedSale(rows) && (await nameTipOnce().catch(() => false))) {
    r.text('', '💡 Add the buyer\'s name, like _sold 2 lace 50k to Mama Tunde_. Forgot it this time? Tap *Add buyer* below (or send *BUYER Mama Tunde*) and I\'ll put the name on this sale. Then I can tell you when she has gone quiet and write the message to bring her back.');
  }

  // Customer receipt is on demand (button / RECEIPT): saves the free-plan PDF quota and keeps this reply fast.
  const hasReceipt = rows.some((t) => t.tx_type === 'sale' || t.tx_type === 'debt_repayment');

  if (shield) {
    r.text(
      '',
      `🛡️ *Price-rise alert:* ${shield.name} now costs you ${ngn(shield.newCost)} (it was ${ngn(shield.oldCost)}, up ${shield.pct}%).`,
      `If you still sell at ${ngn(shield.oldSell)}, you lose ${ngn(shield.lossPerUnit)} profit on every one.`,
      `Suggested new price: *${ngn(shield.suggested)}*`,
    );
    r.button(BTN.marginAccept(shield.productId, shield.suggested), `Update to ${ngnShort(shield.suggested)}`);
    r.button(BTN.marginKeep(shield.productId), 'Keep old price');
    if (hasReceipt) r.button(BTN.receipt(batchId), '🧾 Customer Receipt');
  } else {
    if (hasUnnamedSale(rows)) r.button(BTN.buyer(batchId), '👤 Add buyer');      // never a dead end: a sale logged without a name can be given one now
    if (hasReceipt) r.button(BTN.receipt(batchId), '🧾 Customer Receipt');
    r.button(BTN.undo(batchId), '↩️ Undo');
  }

  // Fire-and-forget side effects (never block or duplicate the user's reply).
  // For staff the owner notice is awaited (it is the audit trail); for owners it stays fire-and-forget.
  if (actor.isStaff) await afterConfirm(actor, rows).catch(() => undefined);
  else void afterConfirm(actor, rows).catch(() => undefined);
  return r;
}

export async function afterConfirm(actor: Actor, rows: (TxnRow & { customers: { name: string } | null })[]) {
  if (actor.business.google_sheet_id && PLANS[actor.business.subscription_tier].sheetsSync) {
    await appendLedgerRows(actor.business.google_sheet_id, rows, actor.user.full_name).catch(() => undefined);
  }
  // Staff audit: tell the owner who recorded what, how much, and when. Held for the owner's next message if the free window is closed.
  if (actor.isStaff && rows.length) await notifyOwner(actor, 'recorded', rows);
}

interface ShieldInfo { productId: string; name: string; oldCost: number; newCost: number; oldSell: number; suggested: number; pct: number; lossPerUnit: number }

async function marginShieldCandidate(actor: Actor, rows: TxnRow[]): Promise<ShieldInfo | null> {
  if (!PLANS[actor.business.subscription_tier].inflationShield) return null;
  let best: ShieldInfo | null = null;
  for (const t of rows) {
    if (t.tx_type !== 'restock' || !t.product_id || !t.unit_price_ngn) continue;
    const p = await getProduct(t.product_id);
    const oldCost = Number(p.cost_price_ngn);
    const newCost = Number(t.unit_price_ngn);
    const oldSell = Number(p.selling_price_ngn);
    if (oldCost <= 0 || oldSell <= 0 || newCost <= oldCost) continue;
    // Keep the same margin % the seller was used to, rounded up to the nearest ₦100.
    const suggested = Math.ceil((oldSell * (newCost / oldCost)) / 100) * 100;
    const info: ShieldInfo = {
      productId: p.id, name: p.name, oldCost, newCost, oldSell, suggested,
      pct: Math.round(((newCost - oldCost) / oldCost) * 100), lossPerUnit: newCost - oldCost,
    };
    if (!best || info.lossPerUnit > best.lossPerUnit) best = info;
  }
  return best;
}

/**
 * Owner taps "Update to ₦X" on an Inflation Shield message. OWNER ONLY (it changes a selling price), and the product is looked up AND updated
 * only inside the actor's own business, so a button id naming another shop's product does nothing.
 */
export async function acceptMarginShield(actor: Actor, productId: string, newPrice: number): Promise<Reply> {
  if (!can(actor, 'accept_margin_shield')) return ownerOnlyReply(actor, 'accept_margin_shield');
  const expired = () => reply(actor.phone).text('That price suggestion has expired.');
  if (!Number.isFinite(newPrice) || newPrice <= 0 || newPrice > 1_000_000_000) return expired();
  const { data: p } = await db.from('products').select('id, name, selling_price_ngn, stock_qty').eq('id', productId).eq('business_id', actor.business.id).maybeSingle();
  if (!p) return expired();
  const oldSell = Number(p.selling_price_ngn);
  const stock = Math.max(0, Number(p.stock_qty));
  const recovered = Math.max(0, (newPrice - oldSell) * stock);
  await db.from('products').update({ selling_price_ngn: newPrice, updated_at: new Date().toISOString() }).eq('id', productId).eq('business_id', actor.business.id);
  const total = Number(actor.business.total_value_recovered_ngn) + recovered;
  await updateBusiness(actor.business.id, { total_value_recovered_ngn: total });
  return reply(actor.phone).text(
    `✅ ${p.name} is now ${ngn(newPrice)}.`,
    recovered > 0 ? `🛡️ Estimate: that protects about ${ngn(recovered)} on your current ${stock} in stock, if you sell it at the new price. Estimated total so far: *${ngn(total)}* _(an estimate, not cash)_` : '',
  );
}

export async function undoAndRespond(actor: Actor, batchId: string | null): Promise<Reply> {
  // A fresh message each time: building "nothing to undo" on the same reply as the success text put BOTH in one message after a good undo.
  const none = () => reply(actor.phone).text('Nothing to undo — UNDO works within 5 minutes of saving.', 'An older entry? Send *REMOVE ENTRY* and pick it.');
  const r = reply(actor.phone);
  if (!batchId) return none();
  const rows = await getBatchRows(batchId);
  if (!canTouchBatch(actor, rows)) return none();        // another shop's entry, or (for staff) an entry somebody else logged
  const wasConfirmed = rows.some((t) => t.status === 'confirmed');
  if (!(await undoBatch(batchId))) return none();
  // An undone message is no longer a confirmed message → give the unit back.
  if (wasConfirmed && countsTowardTxQuota(rows[0]!.source_channel)) await undoCharge(`batch:${batchId}:tx`, () => refundQuota(actor.business.id, 'tx_logged_this_month', 1));
  // Every staff undo is reported to the owner (otherwise "log it, let the alert go out, undo it" would hide a sale). Awaited: it is the audit trail.
  if (actor.isStaff) await notifyOwner(actor, 'UNDID an entry', rows);
  // Business-wide totals are for the owner; staff just hear that their entry was reversed.
  return can(actor, 'view_business_totals')
    ? r.text('↩️ Reversed. Nothing from that entry is counted.', await todayLine(actor.business.id))
    : r.text('↩️ Reversed. Nothing from that entry is counted. The owner has been told.');
}

/** "Ignore" on a pending entry (e.g. a flagged bank alert). Ownership-checked; nothing was charged yet. */
export async function discardPending(actor: Actor, batchId: string): Promise<Reply> {
  const rows = await getBatchRows(batchId);
  if (canTouchBatch(actor, rows)) await undoBatch(batchId);
  return reply(actor.phone).text('❌ Ignored. Nothing was recorded.');
}

// ───────────── Bank alert verification ─────────────

/** Shown when the same transfer was submitted before by someone else. Deliberately says nothing about who, where or when. */
export const DUPLICATE_SCREENSHOT_WARNING = 'This transfer screenshot has already been submitted. Please verify the payment independently.';

export async function bankAlertReply(actor: Actor, a: BankAlert, imagePath: string | null): Promise<Reply> {
  // HARD reasons are checkable facts (we looked it up / measured it) → red warning.
  // SOFT reasons are only the AI's visual impression ("layout looks odd"); an AI can be wrong about a genuine receipt from a
  // bank it has seen less of, and accusing an honest customer is costly → yellow "double-check", never "fake".
  const reasons: string[] = [];
  const soft = a.anomalies.filter(Boolean);
  if (a.session_id) {
    // The shop's OWN earlier entry is looked up first, so the date it shows is always this shop's. A match from any other shop gets the neutral wording below:
    // it must not say that another business exists, used this screenshot, or when. The warning is still a hard (red) flag either way.
    const reuse = await findBankSessionReuse(a.session_id, actor.business.id);
    if (reuse) {
      reasons.unshift(reuse.business_id === actor.business.id
        ? `This exact transfer (session ID) was already logged on ${reuse.transaction_date.slice(0, 10)} — likely a re-sent screenshot.`
        : DUPLICATE_SCREENSHOT_WARNING);
    }
    if (/^\d+$/.test(a.session_id) && a.session_id.length !== 30) reasons.push(`Session ID has ${a.session_id.length} digits; NIP session IDs have 30.`);
  } else {
    reasons.push('No session ID/reference visible.');
  }
  if (a.timestamp_iso) {
    const t = new Date(a.timestamp_iso).getTime();
    if (t > Date.now() + 10 * 60_000) reasons.push('Transfer time is in the future.');
    else if (Date.now() - t > 72 * 3600_000) reasons.push('Transfer is more than 3 days old.');
  }
  const flagged = reasons.length > 0;            // hard evidence
  const uneasy = !flagged && soft.length > 0;     // only the AI's impression

  const draft: TxnDraft = {
    tx_type: 'sale', description: `Transfer from ${a.sender_name ?? 'customer'}`, category: 'Sales',
    quantity: 1, unit_price_ngn: a.amount_ngn ?? 0, total_amount_ngn: a.amount_ngn ?? 0, amount_paid_ngn: a.amount_ngn ?? 0,
    payment_method: 'transfer', item_name: null, customer_name: a.sender_name ?? null,
    bank_session_id: a.session_id ?? null, sender_bank_name: a.bank_name ?? null,
    ocr_fraud_flag: flagged, ocr_fraud_reason: flagged || uneasy ? [...reasons, ...soft.map((x) => `(AI impression) ${x}`)].join(' | ') : null,
  };
  const { batchId } = await createPendingBatch(actor, 'whatsapp_image', [draft]);
  void imagePath;

  const r = reply(actor.phone).text(
    flagged ? '🔴 *Be careful — check your bank app before releasing goods*'
      : uneasy ? '🟡 *Looks mostly fine, but please double-check in your bank app*'
      : '🟢 *Screenshot looks consistent*',
    `${ngn(a.amount_ngn)} from ${a.sender_name ?? 'unknown'} (${a.bank_name ?? 'bank ?'})`,
    a.session_id ? `Session: …${a.session_id.slice(-8)}` : null,
    ...(flagged ? reasons.map((x) => `• ${x}`) : []),
    ...(uneasy ? ['_My eye noticed something unusual, but I can\'t be sure:_', ...soft.slice(0, 2).map((x) => `• ${x}`)] : []),
    '',
    flagged ? '' : uneasy ? '_A screenshot is not money. Confirm the credit in your bank app._' : '✅ Receipt details look valid (Session ID logged). Still confirm credit in your bank app before releasing high-value goods.',
  );
  r.button(BTN.confirm(batchId), flagged ? 'Received anyway' : '✅ Log as sale');
  r.button(BTN.discard(batchId), '❌ Ignore');
  return r;
}

// ───────────── Upsell replies ─────────────

export function quotaReply(actor: Actor, metric: keyof typeof QUOTA_MSG, facts?: WallFacts | null): Reply {
  void recordLimitHit(actor.business, metric);   // measurement only
  const free = actor.business.subscription_tier === 'free_limited';
  // A free shop is told what the limit costs THEM (their own numbers); everyone else keeps the standard wording.
  const personal = free ? freeWallText(metric, facts) : null;
  const r = reply(actor.phone).text(personal ?? QUOTA_MSG[metric](actor.business.subscription_tier), ...(free ? ['', 'Not ready for a plan? Get a *Boost* for a few days:'] : []));
  // The free plan is offered the small way forward first: pay a little, use more, pay again when it ends.
  if (free) r.button('BOOST1', BOOST_PACKS.BOOST1.label).button('BOOST2', BOOST_PACKS.BOOST2.label).button('PLANS', '⭐ See plans');
  else r.button('PLANS', '⭐ See plans');
  return r;
}

export const QUOTA_MSG = {
  tx_logged_this_month: (t: string) => `You've used all your logged messages for this ${t === 'trial' ? 'trial' : 'month'}. Starter (${ngn(PRICES_NGN.starter_5k.monthly)}/mo) gives you unlimited logging, by text or voice note.`,
  videos_used_this_month: (t: string) => `You've used your ${t === 'trial' ? 'trial' : 'monthly'} videos. Starter gives you ${PLANS.starter_5k.videos_used_this_month} HD sales videos/month, and you can test 3 more videos, with no watermark, for ₦1,500 (send BUY VIDEOS).`,
  ocr_scans_used_this_month: (t: string) => t === 'free_limited'
    ? `Screenshot checking is on paid plans. It flags transfer screenshots that look suspicious or were already used. It cannot confirm the money arrived, so always check your bank app. One fake alert can cost more than a month of Starter (${ngn(PRICES_NGN.starter_5k.monthly)}/mo).`
    : 'You\'ve used your screenshot checks for this period. Upgrade for more.',
  pdf_receipts_used_this_month: () => 'You\'ve used your free receipts this month.',
  ceo_reports_used_this_month: () => 'CEO reports are on paid plans.',
};


// ───────────── delivery the customer paid for ─────────────

const isDeliveryCost = (d: { tx_type: string; category?: string | null; description?: string | null }) =>
  d.tx_type === 'expense' && (d.category === 'Logistics/Dispatch' || /\b(delivery|dispatch|logistics|waybill|shipping)\b/i.test(d.description ?? ''));
const isDeliveryLine = (d: { tx_type: string; description?: string | null }) => d.tx_type === 'sale' && /^delivery\b/i.test((d.description ?? '').trim());

/** A sale and a delivery cost in the same entry: the owner may have paid the rider with money the customer handed over. Ask, never guess. */
export function deliveryOffer(drafts: Pick<TxnDraft, 'tx_type' | 'category' | 'description' | 'total_amount_ngn'>[]): { amount: number; text: string } | null {
  const costs = drafts.filter(isDeliveryCost);
  if (costs.length !== 1 || !drafts.some((d) => d.tx_type === 'sale') || drafts.some(isDeliveryLine)) return null;
  const amount = Number(costs[0]!.total_amount_ngn);
  return { amount, text: `🚚 You paid *${ngn(amount)}* for delivery. If the *customer paid for it*, tap *Customer paid it*: I add it to their bill and receipt, and your profit stays right. If the delivery was your own cost, just tap Confirm.` };
}

/** [🚚 Customer paid it]: add a "Delivery" sale line (same customer, same way of paying, paid in full) beside the delivery cost, which stays, so cash and profit are true. */
export async function customerPaidDelivery(actor: Actor, batchId: string): Promise<Reply> {
  const rows = await getBatchRows(batchId);
  if (!canTouchBatch(actor, rows) || rows.some((x) => x.status !== 'pending_confirm')) return reply(actor.phone).text('That entry has expired. Send it again.');
  const offer = deliveryOffer(rows.map((x) => ({ tx_type: x.tx_type, category: x.category, description: x.description, total_amount_ngn: Number(x.total_amount_ngn) })));
  const sale = rows.find((x) => x.tx_type === 'sale');
  if (!offer || !sale) return reply(actor.phone).text('That delivery is already on the entry. Tap *Confirm* to save it, or *Edit* to resend it.');
  const cost = rows.find(isDeliveryCost)!;
  const ins = await db.from('transactions').insert({
    business_id: actor.business.id, batch_id: batchId, logged_by_user_id: actor.user.id, customer_id: sale.customer_id, product_id: null, tx_type: 'sale',
    category: sale.category, description: 'Delivery', quantity: 1, unit_price_ngn: offer.amount, total_amount_ngn: offer.amount, amount_paid_ngn: offer.amount,
    payment_method: sale.payment_method ?? cost.payment_method, source_channel: sale.source_channel, status: 'pending_confirm',
    created_at: new Date(Date.parse(String(rows[rows.length - 1]!.created_at ?? new Date().toISOString())) + 1).toISOString(),
    ...(sale.transaction_date ? { transaction_date: sale.transaction_date } : {}),
  });
  if (ins.error) throw new Error(`[delivery] insert failed: ${ins.error.message}`);
  const fresh = await getBatchRows(batchId);
  const drafts = fresh.map((x) => ({ ...x, customer_name: x.customers?.name ?? null }) as unknown as TxnDraft);
  return reply(actor.phone).text('🚚 Done, the customer pays for delivery. Your cost stays, so your profit is not changed:', ...drafts.map(draftLine), '', '_Reply UNDO within 5 min to reverse._')
    .button(BTN.confirm(batchId), '✅ Confirm').button(BTN.edit(batchId), '✏️ Edit').button(BTN.date(batchId), '📅 Change date');
}

/** "Each, not total": make the still-waiting lines per-unit, then show the corrected card with the same Confirm / Edit buttons. */
export async function eachNotTotal(actor: Actor, batchId: string): Promise<Reply> {
  const rows = await getBatchRows(batchId);
  if (!canTouchBatch(actor, rows) || rows.some((x) => x.status !== 'pending_confirm')) return reply(actor.phone).text('That entry has expired. Send it again.');
  const changed = await applyEach(actor.business.id, batchId);
  if (!changed) return reply(actor.phone).text('Nothing to change there. Tap *Confirm* to keep it as it is, or *Edit* to resend it.');
  const fresh = await getBatchRows(batchId);
  const drafts = fresh.map((x) => ({ ...x, customer_name: x.customers?.name ?? null }) as unknown as TxnDraft);
  return reply(actor.phone).text('🔁 Done, I made it *per unit*:', ...drafts.map(draftLine), '', '_Reply UNDO within 5 min to reverse._')
    .button(BTN.confirm(batchId), '✅ Confirm').button(BTN.edit(batchId), '✏️ Edit').button(BTN.date(batchId), '📅 Change date');
}


// ───────────── the owner answered "who is the customer?" with just a name ─────────────

/**
 * The entry waiting for Confirm has a sale with money still owed and no customer; the owner has sent a name. Attach it to THAT entry (same entry, same buttons)
 * instead of treating the name as a new entry or a new customer. null = nothing to attach to, so the caller carries on as before.
 */
export async function attachBuyerToPending(actor: Actor, batchId: string, name: string): Promise<Reply | null> {
  const rows = await getBatchRows(batchId);
  if (!rows.length || !canTouchBatch(actor, rows)) return null;
  const buyer = realBuyerName(name);
  const nameless = rows.filter((t) => t.status === 'pending_confirm' && t.tx_type === 'sale' && !t.customer_id && Number(t.total_amount_ngn) > Number(t.amount_paid_ngn));
  if (!buyer || !nameless.length) return null;
  const customerId = await upsertCustomer(actor.business.id, buyer);
  await db.from('transactions').update({ customer_id: customerId }).eq('batch_id', batchId).eq('business_id', actor.business.id)
    .eq('status', 'pending_confirm').eq('tx_type', 'sale').is('customer_id', null);
  const fresh = await getBatchRows(batchId);
  const drafts: TxnDraft[] = fresh.filter((t) => t.status === 'pending_confirm').map((t) => ({
    tx_type: t.tx_type, description: t.description, category: t.category, quantity: Number(t.quantity), unit_price_ngn: t.unit_price_ngn === null ? null : Number(t.unit_price_ngn),
    total_amount_ngn: Number(t.total_amount_ngn), amount_paid_ngn: Number(t.amount_paid_ngn), payment_method: t.payment_method, item_name: null, customer_name: t.customers?.name ?? null,
  }));
  return reply(actor.phone)
    .text(`👤 Got it: *${buyer}*. This is the entry, with the name on it:`, ...drafts.map(draftLine), '', '_Reply UNDO within 5 min to reverse._')
    .button(BTN.confirm(batchId), '✅ Confirm').button(BTN.edit(batchId), '✏️ Edit').button(BTN.date(batchId), '📅 Change date');
}

/** 💵 Paid in full: the sale with money owed and nobody named was really paid. Mark it paid (the way it was paid stays as said; "credit" becomes unknown), then show Confirm. */
export async function pendingPaidInFull(actor: Actor, batchId: string): Promise<Reply> {
  const rows = await getBatchRows(batchId);
  if (!rows.length || !canTouchBatch(actor, rows)) return reply(actor.phone).text('That entry has expired. Send it again.');
  if (rows.every((t) => t.status !== 'pending_confirm')) return reply(actor.phone).text(rows[0]!.status === 'confirmed' ? 'Already saved ✅' : 'That entry was cancelled.');
  const nameless = rows.filter((t) => t.status === 'pending_confirm' && t.tx_type === 'sale' && !t.customer_id && Number(t.total_amount_ngn) > Number(t.amount_paid_ngn));
  for (const t of nameless) {
    await db.from('transactions').update({ amount_paid_ngn: Number(t.total_amount_ngn), ...(t.payment_method === 'credit' ? { payment_method: null } : {}) })
      .eq('id', t.id).eq('business_id', actor.business.id).eq('status', 'pending_confirm');
  }
  const fresh = await getBatchRows(batchId);
  const drafts: TxnDraft[] = fresh.filter((t) => t.status === 'pending_confirm').map((t) => ({
    tx_type: t.tx_type, description: t.description, category: t.category, quantity: Number(t.quantity), unit_price_ngn: t.unit_price_ngn === null ? null : Number(t.unit_price_ngn),
    total_amount_ngn: Number(t.total_amount_ngn), amount_paid_ngn: Number(t.amount_paid_ngn), payment_method: t.payment_method, item_name: null, customer_name: t.customers?.name ?? null,
  }));
  return reply(actor.phone)
    .text('💵 Got it: paid in full, nothing owed. This is the entry:', ...drafts.map(draftLine), '', '_Reply UNDO within 5 min to reverse._')
    .button(BTN.confirm(batchId), '✅ Confirm').button(BTN.edit(batchId), '✏️ Edit').button(BTN.date(batchId), '📅 Change date');
}

/** The newest entry of this person that is still waiting for Confirm and has a sale with money owed but no customer (made in the last 15 minutes). */
export async function latestNamelessPending(actor: Actor): Promise<string | null> {
  const since = new Date(Date.now() - 15 * 60_000).toISOString();
  const { data } = await db.from('transactions').select('batch_id, customer_id, tx_type, total_amount_ngn, amount_paid_ngn, created_at')
    .eq('business_id', actor.business.id).eq('logged_by_user_id', actor.user.id).eq('status', 'pending_confirm').gte('created_at', since).order('created_at', { ascending: false }).limit(20);
  const rows = (data ?? []) as { batch_id: string; customer_id: string | null; tx_type: string; total_amount_ngn: string; amount_paid_ngn: string }[];
  const newest = rows[0]?.batch_id;
  if (!newest) return null;
  return rows.some((t) => t.batch_id === newest && t.tx_type === 'sale' && !t.customer_id && Number(t.total_amount_ngn) > Number(t.amount_paid_ngn)) ? newest : null;
}


/** What a free shop's limit is costing it: who owes money and how much (owner only: staff are never shown debts). Null when it cannot be read. */
export async function wallFacts(actor: Actor): Promise<WallFacts | null> {
  if (actor.isStaff || actor.business.subscription_tier !== 'free_limited') return null;
  try {
    const owing = (await debtors(actor.business.id, 200)).filter((d) => d.outstanding_debt_ngn > 0);
    return { owedCount: owing.length, owedTotal: owing.reduce((t, d) => t + d.outstanding_debt_ngn, 0) };
  } catch { return null; }
}
