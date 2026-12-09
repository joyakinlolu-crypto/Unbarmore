import { createPendingBatch, claimOutbound, db, releaseOutbound, undoBatch, type Actor, type Business, type TxnDraft } from '../db/supabase.js';
import { readAmount } from '../lib/billParse.js';
import { daysBetween, FREQ_LABEL, fmtDay, fmtShort, inWords, windowDays } from '../lib/billSchedule.js';
import { owed, reminderStage, setAsidePerMonth } from '../lib/billState.js';
import { ngn, watDateKey } from '../lib/money.js';
import { can, ownerOnlyReply } from '../lib/permissions.js';
import { reply, type Reply } from '../services/whatsapp.js';
import { currentPeriod, liveBills, loadStates, settleBills, type BillRow, type BillStates, type OccRow } from './billData.js';
import { findBill } from './bills.js';
import { confirmAndRespond } from './ledger.js';
import { remindersOff } from './reminders.js';
import type { KV } from './records.js';

/**
 * MY BILLS part 2: reminders, paying a bill, paying part of it, counting an expense the owner already recorded, skipping a period.
 *
 * Paying a bill records ONE ordinary expense through the existing ledger path (createPendingBatch → confirmAndRespond: the plan's entry allowance, the 5-minute Undo,
 * the Sheets sync and the staff permission checks are all the ledger's own). The only thing added is a link from that expense to the bill's period.
 * What a bill still owes is computed from the CONFIRMED linked payments, so Undo reopens it. Nothing here edits an existing expense's amount.
 */
const AMOUNT_ASK_TTL_S = 10 * 60;
export const BILL_AMOUNT_KEY = (phone: string) => `billamt:${phone}`;
const MAX_REMINDERS_PER_MORNING = 3;
const MAX_AMOUNT = 1_000_000_000;
const CANDIDATE_LOOKBACK_DAYS = 120;
const AMOUNT_ONLY = /^[₦#]?\s*(?:ngn\s*|n(?=\d))?\d[\d,]*(?:\.\d+)?\s*(?:k|m|thousand|million)?$/i;

const idOf = (billId: string, due: string) => `${billId}:${due}`;
const OUT_OF_DATE = 'That reminder is out of date (that bill has moved on). Say *MY BILLS* to see where it stands.';

async function makeOccurrence(businessId: string, b: BillRow, due: string, expected: number): Promise<string | null> {
  const found = await db.from('recurring_occurrences').select('id').eq('business_id', businessId).eq('bill_id', b.id).eq('due_date', due).maybeSingle();
  if (found.data) return (found.data as { id: string }).id;
  const ins = await db.from('recurring_occurrences').insert({ bill_id: b.id, business_id: businessId, due_date: due, expected_amount_ngn: expected }).select('id');
  if (!ins.error && ins.data?.[0]) return (ins.data[0] as { id: string }).id;
  const again = await db.from('recurring_occurrences').select('id').eq('business_id', businessId).eq('bill_id', b.id).eq('due_date', due).maybeSingle();
  return (again.data as { id: string } | null)?.id ?? null;
}

async function oneBill(businessId: string, billId: string): Promise<{ bill: BillRow; states: BillStates } | null> {
  const bills = await liveBills(businessId);
  const bill = bills.find((b) => b.id === billId);
  return bill ? { bill, states: await loadStates(businessId, [bill]) } : null;
}

const standing = (b: BillRow, states: BillStates): string[] => {
  const cur = currentPeriod(b, states);
  if (!cur) return [`🧾 *${b.name}* has ended. Nothing more to pay.`];
  const o = cur.occ, paid = o?.paid ?? 0;
  if (paid > 0) return [`🧾 *${b.name}*: ${ngn(paid)} of ${ngn(o?.expected ?? b.expected_amount_ngn)} recorded. Balance ${ngn(owed(b, o))}.`, `Pay the rest: _BILL PAID ${b.name.toLowerCase()}_ · If this is all you will pay: _BILL DONE ${b.name.toLowerCase()}_`];
  return [`🧾 *${b.name}* is next due ${fmtDay(cur.due)}.`];
};

// ───────────── paying ─────────────

/**
 * Record a payment for the bill's current period. `due` (from a reminder button) must still be the current period, or the button is out of date.
 * `amount` null = the whole balance. Owner or staff: the existing expense permission decides (staff need the owner's switch, and must name the amount).
 */
export async function payBill(actor: Actor, billId: string, due: string | null, amount: number | null): Promise<Reply> {
  if (!can(actor, 'record_expense')) return ownerOnlyReply(actor, 'record_expense');
  const got = await oneBill(actor.business.id, billId);
  if (!got) return reply(actor.phone).text('I could not find that bill. Say *MY BILLS*.');
  const { bill, states } = got;
  const cur = currentPeriod(bill, states);
  if (!cur) return reply(actor.phone).text(`*${bill.name}* has ended. Nothing more to pay.`);
  if (due && due !== cur.due) return reply(actor.phone).text(OUT_OF_DATE);
  const balance = owed(bill, cur.occ);
  if (actor.isStaff && amount === null) return reply(actor.phone).text('Tell me how much was paid, for example _BILL PAID rent 50k_.');
  const pay = amount ?? balance;
  if (!(pay > 0) || pay > MAX_AMOUNT) return reply(actor.phone).text('I could not use that amount. Example: _BILL PAID rent 300k_');
  const expected = cur.occ?.expected ?? bill.expected_amount_ngn;
  const occId = await makeOccurrence(actor.business.id, bill, cur.due, expected);
  if (!occId) return reply(actor.phone).text('I could not save that just now. Please try again in a minute.');

  const draft: TxnDraft = { tx_type: 'expense', description: bill.name, category: bill.category, quantity: 1, unit_price_ngn: pay, total_amount_ngn: pay, amount_paid_ngn: pay, payment_method: 'transfer', item_name: null, customer_name: null };
  const { batchId } = await createPendingBatch(actor, 'whatsapp_text', [draft]);
  const link = await db.from('transactions').update({ recurring_occurrence_id: occId }).eq('batch_id', batchId).eq('business_id', actor.business.id);
  if (link.error) { await undoBatch(batchId).catch(() => undefined); return reply(actor.phone).text('I could not save that just now. Nothing was recorded. Please try again in a minute.'); }

  const r = await confirmAndRespond(actor, batchId);                 // the ledger's own confirm: allowance, Undo, totals, staff rules
  const after = await loadStates(actor.business.id, [bill]);
  const o2 = currentPeriodOcc(bill, after, cur.due);
  if (!o2 || o2.paid <= (cur.occ?.paid ?? 0)) return r;              // not recorded (for example the entry allowance was used up): say nothing more than the ledger did
  if (bill.amount_is_estimate) { await db.from('recurring_occurrences').update({ closed: true }).eq('id', occId).eq('business_id', actor.business.id); o2.closed = true; }
  if (actor.isStaff) return r;                                       // staff hear only that their entry was saved: no balances, no bill list
  return r.text('', ...standing(bill, after));
}
const currentPeriodOcc = (b: BillRow, states: BillStates, due: string): OccRow | undefined => states.get(b.id)?.get(due);

/** Typed: BILL PAID rent · BILL PAID rent 300k */
export async function payBillByName(actor: Actor, text: string): Promise<Reply> {
  if (!can(actor, 'record_expense')) return ownerOnlyReply(actor, 'record_expense');
  const a = readAmount(text);
  const nameQ = (a ? a.rest : text).replace(/[₦#]/g, ' ').replace(/\s+/g, ' ').trim();
  const f = await findBill(actor, nameQ);
  if ('reply' in f) return actor.isStaff ? reply(actor.phone).text('I could not find that bill. Check the name.') : f.reply;
  return payBill(actor, f.bill.id, null, a?.amount ?? null);
}

/** The Part paid / Other amount button: ask how much, then wait for a plain amount. */
export async function askPartAmount(actor: Actor, kv: KV, billId: string, due: string): Promise<Reply> {
  if (!can(actor, 'record_expense')) return ownerOnlyReply(actor, 'record_expense');
  const got = await oneBill(actor.business.id, billId);
  if (!got) return reply(actor.phone).text('I could not find that bill. Say *MY BILLS*.');
  const cur = currentPeriod(got.bill, got.states);
  if (!cur || cur.due !== due) return reply(actor.phone).text(OUT_OF_DATE);
  await kv.set(BILL_AMOUNT_KEY(actor.phone), JSON.stringify({ billId, due, businessId: actor.business.id }), 'EX', AMOUNT_ASK_TTL_S);
  return reply(actor.phone).text(`How much did you pay for *${got.bill.name}*?`, `Balance: ${ngn(owed(got.bill, cur.occ))}. Just send the amount, like _300k_. Send *CANCEL* to stop.`);
}

/**
 * The owner's next message while an amount is awaited. Only a message that is nothing but an amount is taken (so "sold 2 lace 15k" is never mistaken for one).
 * Returns null when nothing is awaited or the message is something else.
 */
export async function billAmountReply(actor: Actor, kv: KV & { get(k: string): Promise<string | null> }, text: string): Promise<Reply | null> {
  const t = text.trim();
  const cancel = /^(?:cancel|stop|no)$/i.test(t);
  if (!cancel && !AMOUNT_ONLY.test(t)) return null;                  // nearly every message ends here, without touching Redis
  const raw = await kv.get(BILL_AMOUNT_KEY(actor.phone));
  if (!raw) return null;
  if (cancel) { await kv.getdel(BILL_AMOUNT_KEY(actor.phone)); return reply(actor.phone).text('👍 Cancelled. Nothing was recorded.'); }
  const a = readAmount(t);
  if (!a) return null;
  const ask = JSON.parse(raw) as { billId: string; due: string; businessId: string };
  await kv.getdel(BILL_AMOUNT_KEY(actor.phone));
  if (ask.businessId !== actor.business.id) return null;
  return payBill(actor, ask.billId, ask.due, a.amount);
}

// ───────────── skipping, finishing, counting an expense that was already recorded ─────────────

async function periodFor(actor: Actor, nameOrId: { name?: string; id?: string; due?: string }): Promise<{ bill: BillRow; states: BillStates; due: string; occ: OccRow | undefined } | Reply> {
  let bill: BillRow | undefined;
  if (nameOrId.id) bill = (await liveBills(actor.business.id)).find((b) => b.id === nameOrId.id);
  else { const f = await findBill(actor, nameOrId.name ?? ''); if ('reply' in f) return f.reply; bill = f.bill; }
  if (!bill) return reply(actor.phone).text('I could not find that bill. Say *MY BILLS*.');
  const states = await loadStates(actor.business.id, [bill]);
  const cur = currentPeriod(bill, states);
  if (!cur) return reply(actor.phone).text(`*${bill.name}* has ended. Nothing more to pay.`);
  if (nameOrId.due && nameOrId.due !== cur.due) return reply(actor.phone).text(OUT_OF_DATE);
  return { bill, states, due: cur.due, occ: cur.occ };
}

/** "Not this time": the landlord waived it, or you are not paying this period. Owner only. The period is passed over and counts as neither paid nor owed. */
export async function skipBill(actor: Actor, who: { name?: string; id?: string; due?: string }): Promise<Reply> {
  if (!can(actor, 'manage_bills')) return ownerOnlyReply(actor, 'manage_bills');
  const p = await periodFor(actor, who);
  if ('toPayload' in p) return p;
  if ((p.occ?.paid ?? 0) > 0) return reply(actor.phone).text(`*${p.bill.name}* already has ${ngn(p.occ!.paid)} recorded for ${fmtDay(p.due)}. If that is all you will pay, say _BILL DONE ${p.bill.name.toLowerCase()}_.`);
  const occId = await makeOccurrence(actor.business.id, p.bill, p.due, p.bill.expected_amount_ngn);
  if (!occId) return reply(actor.phone).text('I could not save that just now. Please try again in a minute.');
  await db.from('recurring_occurrences').update({ status: 'skipped' }).eq('id', occId).eq('business_id', actor.business.id);
  const after = await loadStates(actor.business.id, [p.bill]);
  const next = currentPeriod(p.bill, after);
  return reply(actor.phone).text(`⏭ Skipped *${p.bill.name}* for ${fmtDay(p.due)}. Nothing was recorded.`, next ? `Next due ${fmtDay(next.due)}.` : 'Nothing more to pay.', `Changed your mind? Say _BILL PAID ${p.bill.name.toLowerCase()}_.`);
}

/** "That is all I will pay for this period": closes a part-paid period at what was paid. Owner only. */
export async function doneBill(actor: Actor, nameQ: string): Promise<Reply> {
  if (!can(actor, 'manage_bills')) return ownerOnlyReply(actor, 'manage_bills');
  const p = await periodFor(actor, { name: nameQ });
  if ('toPayload' in p) return p;
  if (!p.occ || p.occ.paid <= 0) return reply(actor.phone).text(`Nothing is recorded yet for *${p.bill.name}*. To pass over this period, say _BILL SKIP ${p.bill.name.toLowerCase()}_.`);
  await db.from('recurring_occurrences').update({ closed: true }).eq('id', p.occ.id).eq('business_id', actor.business.id);
  const next = currentPeriod(p.bill, await loadStates(actor.business.id, [p.bill]));
  return reply(actor.phone).text(`✅ *${p.bill.name}* is finished for ${fmtDay(p.due)} at ${ngn(p.occ.paid)}.`, next ? `Next due ${fmtDay(next.due)}.` : 'Nothing more to pay.');
}

interface Candidate { id: string; amount: number; date: string; description: string }
/** An expense the owner already recorded that looks like this bill's payment: same category, a similar amount, not yet linked to anything, recent enough to belong to this period. */
export async function findCandidate(businessId: string, bill: BillRow, due: string, expected: number, today: string): Promise<Candidate | null> {
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - CANDIDATE_LOOKBACK_DAYS * 86_400_000).toISOString();
  const { data } = await db.from('transactions').select('id, total_amount_ngn, transaction_date, description')
    .eq('business_id', businessId).eq('tx_type', 'expense').eq('status', 'confirmed').eq('category', bill.category).is('recurring_occurrence_id', null).gte('transaction_date', since).order('transaction_date', { ascending: false }).limit(30);
  const tol = bill.amount_is_estimate ? 0.5 : 0.2;
  for (const t of (data ?? []) as unknown as { id: string; total_amount_ngn: number; transaction_date: string; description: string }[]) {
    const amt = Number(t.total_amount_ngn), day = t.transaction_date.slice(0, 10);
    if (Math.abs(amt - expected) / expected > tol) continue;
    if (daysBetween(day, due) > windowDays(bill.frequency) + 45) continue;       // paid far too early to be this period's
    return { id: t.id, amount: amt, date: day, description: t.description };
  }
  return null;
}

/** "Yes, that was my payment": link the expense already in the ledger to the bill's current period. Creates NO new expense, so nothing is counted twice. Owner only. */
export async function linkExpense(actor: Actor, txId: string, billId: string, due: string): Promise<Reply> {
  if (!can(actor, 'manage_bills')) return ownerOnlyReply(actor, 'manage_bills');
  const p = await periodFor(actor, { id: billId, due });
  if ('toPayload' in p) return p;
  const tx = await db.from('transactions').select('id, tx_type, status, total_amount_ngn, recurring_occurrence_id').eq('id', txId).eq('business_id', actor.business.id).maybeSingle();
  const t = tx.data as { tx_type: string; status: string; total_amount_ngn: number; recurring_occurrence_id: string | null } | null;
  if (!t || t.tx_type !== 'expense' || t.status !== 'confirmed') return reply(actor.phone).text('I could not find that payment any more.');
  if (t.recurring_occurrence_id) return reply(actor.phone).text('That payment is already counted for a bill.');
  const occId = await makeOccurrence(actor.business.id, p.bill, p.due, p.occ?.expected ?? p.bill.expected_amount_ngn);
  if (!occId) return reply(actor.phone).text('I could not save that just now. Please try again in a minute.');
  const up = await db.from('transactions').update({ recurring_occurrence_id: occId }).eq('id', txId).eq('business_id', actor.business.id).is('recurring_occurrence_id', null);
  if (up.error) return reply(actor.phone).text('I could not save that just now. Please try again in a minute.');
  const after = await loadStates(actor.business.id, [p.bill]);
  if (p.bill.amount_is_estimate) await db.from('recurring_occurrences').update({ closed: true }).eq('id', occId).eq('business_id', actor.business.id);
  return reply(actor.phone)
    .text(`✅ Counted ${ngn(Number(t.total_amount_ngn))} as your *${p.bill.name}* payment. No new expense was added, so nothing is counted twice.`, '', ...standing(p.bill, after))
    .button(`BILLUNLINK:${txId}`, '↩️ Wrong one');
}

export async function unlinkExpense(actor: Actor, txId: string): Promise<Reply> {
  if (!can(actor, 'manage_bills')) return ownerOnlyReply(actor, 'manage_bills');
  const up = await db.from('transactions').update({ recurring_occurrence_id: null }).eq('id', txId).eq('business_id', actor.business.id).select('id');
  if (up.error || !up.data?.length) return reply(actor.phone).text('Nothing to undo.');
  return reply(actor.phone).text('↩️ Done. That payment is no longer counted for the bill. Your expenses were not changed.');
}

// ───────────── reminders ─────────────

const phraseDue = (due: string, today: string) => {
  const d = daysBetween(today, due);
  return d < 0 ? `was due ${inWords(due, today)} (${fmtShort(due)})` : d === 0 ? 'is due *today*' : `is due ${inWords(due, today)} (${fmtDay(due)})`;
};

/** One bill's reminder: the facts, a save-up hint for the big yearly bills, and three one-tap answers. */
export function billReminderReply(to: string, b: BillRow, due: string, occ: OccRow | undefined, today: string, candidate: Candidate | null): Reply {
  const expected = occ?.expected ?? b.expected_amount_ngn, balance = owed(b, occ), paid = occ?.paid ?? 0;
  const save = daysBetween(today, due) > 0 && paid === 0 ? setAsidePerMonth(expected, b.frequency) : null;
  const r = reply(to).text(
    `🧾 *${b.name}* ${phraseDue(due, today)}: ${b.amount_is_estimate ? 'about ' : ''}${ngn(expected)} ${FREQ_LABEL[b.frequency]}.`,
    ...(paid > 0 ? [`${ngn(paid)} is already recorded. Balance ${ngn(balance)}.`] : []),
    ...(candidate ? ['', `I found a payment you recorded: *${ngn(candidate.amount)}* on ${fmtShort(candidate.date)} (${candidate.description.slice(0, 30)}). Was that it?`] : []),
    ...(save ? ['', `💡 Put aside about ${ngn(save)} a month so it does not catch you out.`] : []),
  );
  if (candidate) r.button(`BILLLINK:${candidate.id}:${idOf(b.id, due)}`, '✅ That was it');
  r.button(`BILLPAY:${idOf(b.id, due)}`, `✅ Paid ${ngn(balance)}`.slice(0, 20));
  if (!candidate) r.button(`BILLPART:${idOf(b.id, due)}`, b.amount_is_estimate ? 'Other amount' : 'Part paid');
  return r.button(`BILLSKIP:${idOf(b.id, due)}`, 'Not this time');
}

/** The lease or contract is about to end: ask what to do instead of carrying on silently. */
const leaseEndReply = (to: string, b: BillRow) => reply(to).text(
  `🧾 The end date for *${b.name}* is ${fmtDay(b.ends_on!)}.`,
  'Renewing? Send the new rent, for example _EDIT BILL ' + b.name.toLowerCase() + ' 700k_, then the new end date, _EDIT BILL ' + b.name.toLowerCase() + ' ENDS 28 Feb 2029_.',
  `Leaving? Send _STOP BILL ${b.name.toLowerCase()}_.`);

/**
 * Called from the morning job for one shop (already inside the free 24-hour window, owner only, reminders not switched off). Sends at most three bill messages,
 * each stage of each period once. Returns how many were sent. A failed send gives its claim back so tomorrow can try again.
 */
export async function sendBillReminders(biz: Business, today = watDateKey()): Promise<number> {
  if (await remindersOff(biz.id)) return 0;
  const bills = (await liveBills(biz.id)).filter((b) => b.status === 'active');
  if (!bills.length) return 0;
  const states = await loadStates(biz.id, bills);
  await settleBills(biz.id, bills, states).catch(() => undefined);
  let sent = 0;
  const jobs = bills.map((b) => ({ b, cur: currentPeriod(b, states) })).filter((x) => x.cur).sort((x, y) => x.cur!.due.localeCompare(y.cur!.due));
  for (const { b, cur } of jobs) {
    if (sent >= MAX_REMINDERS_PER_MORNING) break;
    const due = cur!.due;
    const stage = reminderStage(b.frequency, daysBetween(today, due));
    if (stage) {
      const periodKey = `${b.id}:${due}:${stage}`;
      if (await claimOutbound(biz.id, 'bill_remind', periodKey)) {
        const cand = (cur!.occ?.paid ?? 0) === 0 ? await findCandidate(biz.id, b, due, cur!.occ?.expected ?? b.expected_amount_ngn, today).catch(() => null) : null;
        const ok = await billReminderReply(biz.owner_phone, b, due, cur!.occ, today, cand).send().then(() => true, () => false);
        if (ok) sent++; else await releaseOutbound(biz.id, 'bill_remind', periodKey).catch(() => undefined);
      }
    }
    if (b.ends_on && sent < MAX_REMINDERS_PER_MORNING) {
      const left = daysBetween(today, b.ends_on);
      if (left >= 0 && left <= 30 && (await claimOutbound(biz.id, 'bill_ends', `${b.id}:${b.ends_on}`))) {
        const ok = await leaseEndReply(biz.owner_phone, b).send().then(() => true, () => false);
        if (ok) sent++; else await releaseOutbound(biz.id, 'bill_ends', `${b.id}:${b.ends_on}`).catch(() => undefined);
      }
    }
  }
  return sent;
}

