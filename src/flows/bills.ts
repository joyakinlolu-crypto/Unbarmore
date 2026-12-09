import { db, type Actor } from '../db/supabase.js';
import { BILL_EXAMPLE, guessCategory, parseBillText, readAmount, readFutureDay, type BillDraft } from '../lib/billParse.js';
import { daysBetween, dueState, FREQ_LABEL, fmtDay, fmtShort, inWords, REMINDER_DAYS, type Frequency } from '../lib/billSchedule.js';
import { ngn, watDateKey } from '../lib/money.js';
import { newToken } from '../lib/pendingKeys.js';
import { can, ownerOnlyReply } from '../lib/permissions.js';
import { reply, type Reply } from '../services/whatsapp.js';
import { currentPeriod, liveBills, loadStates, MAX_BILLS, settleBills, type BillRow, type BillStates } from './billData.js';
import { owed } from '../lib/billState.js';
import { setAsidePerMonth } from '../lib/billState.js';
export { MAX_BILLS } from './billData.js';
import type { KV } from './records.js';

/**
 * MY BILLS, part 1: set up, list, change, pause and stop the bills an owner pays again and again (shop rent, a salary, generator fuel).
 *
 * A bill here is a TEMPLATE. It is never money spent: this file does not read or write the transactions ledger at all (a test scans the source to keep it that way),
 * so profit, cash and every statement are exactly what they were. Paying a bill (a normal expense, linked to the bill) is part 2.
 * Everything here is owner only. Nothing is saved before the owner taps Confirm.
 */
/** Reminders and one-tap Paid exist (part 2): the card says when the reminders come. */
export const REMINDERS_LIVE = true;
const PENDING_TTL_S = 30 * 60;
const CAP = 'manage_bills';
const pendingKey = (phone: string, tk: string) => `billpending:${phone}:${tk}`;

type Pending =
  | { kind: 'add'; businessId: string; bill: BillDraft }
  | { kind: 'stop'; businessId: string; id: string; name: string };

const key = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

export const amountText = (b: { expected_amount_ngn: number; amount_is_estimate: boolean }) => `${b.amount_is_estimate ? 'about ' : ''}${ngn(b.expected_amount_ngn)}`;

const failText = (reason: string, detail?: string): string => {
  switch (reason) {
    case 'no_amount': return detail === 'too_big' ? 'That amount is too big for me to save. Check the zeros and try again.' : `I could not see the amount. Try: _${BILL_EXAMPLE}_`;
    case 'no_frequency': return `How often is *${detail}* paid? Add *monthly*, *yearly*, *half-yearly*, *every 3 months* or *weekly*. Example: _${BILL_EXAMPLE}_`;
    case 'no_date': return `When is *${detail}* due next? Add the day, for example *1 March* or *the 28th*. Example: _${BILL_EXAMPLE}_`;
    case 'no_name': return `What is the bill called? Example: _${BILL_EXAMPLE}_`;
    case 'bad_date': return 'That date does not exist. Check the day and month.';
    case 'date_past': return 'That date has already passed. Send the day of the NEXT payment, for example *1 March*.';
    case 'date_far': return `That is further away than a bill that is paid ${detail ?? 'that often'} would be. Check the date.`;
    case 'ends_before': return 'The end date is before the first payment date. Check both dates.';
    default: return `I could not read that. Try: _${BILL_EXAMPLE}_`;
  }
};

export const billsHelpReply = (phone: string): Reply => reply(phone).text(
  '🧾 *My bills*: the money you pay again and again.',
  '',
  'Add one:', `_${BILL_EXAMPLE}_`, '_ADD BILL Ngozi salary 80k monthly 28th_', '_ADD BILL Shop rent 300k half-yearly 1 June_',
  '',
  'See them: *MY BILLS*',
  'Change: _EDIT BILL rent 700k_ · _EDIT BILL rent DUE 1 April_ · _EDIT BILL rent ENDS 28 Feb 2028_',
  'Pause or stop: _PAUSE BILL rent_ · _RESUME BILL rent_ · _STOP BILL rent_',
  'When you pay: _BILL PAID rent_ (all of it) or _BILL PAID rent 300k_ (part of it)',
  '',
  'A bill is a reminder of what you expect to pay. It is not counted as an expense until you actually pay it, and I remind you before it is due.',
);

/** ADD BILL …: show what I understood. Nothing is saved until Confirm. */
export async function proposeBill(actor: Actor, kv: KV, text: string): Promise<Reply> {
  if (!can(actor, CAP)) return ownerOnlyReply(actor, CAP);      // owner only: checked before anything is read or written
  if (!text.trim()) return billsHelpReply(actor.phone);
  const today = watDateKey();
  const r = parseBillText(text, today);
  if (!r.ok) return reply(actor.phone).text(failText(r.reason, r.detail));
  const have = await liveBills(actor.business.id);
  if (have.length >= MAX_BILLS) return reply(actor.phone).text(`You already have ${MAX_BILLS} bills, which is the most I keep. Stop one you no longer pay (_STOP BILL name_), then add this one.`);
  const dup = have.find((b) => b.name_key === key(r.bill.name));
  if (dup) return reply(actor.phone).text(`You already have a bill called *${dup.name}*.`, 'To change it: _EDIT BILL ' + dup.name.toLowerCase() + ' 700k_');
  const tk = newToken();
  await kv.set(pendingKey(actor.phone, tk), JSON.stringify({ kind: 'add', businessId: actor.business.id, bill: r.bill } satisfies Pending), 'EX', PENDING_TTL_S);
  const b = r.bill;
  return reply(actor.phone)
    .text(
      '🧾 *Save this bill?*',
      '',
      `*${b.name}* · ${b.estimate ? 'about ' : ''}${ngn(b.amount)} · ${FREQ_LABEL[b.frequency]}`,
      `Next due: ${fmtDay(b.due)} (${inWords(b.due, today)})`,
      ...(b.ends ? [`Ends: ${fmtDay(b.ends)}`] : []),
      ...(REMINDERS_LIVE ? [`I will remind you ${REMINDER_DAYS[b.frequency].filter((d) => d > 0).join(', ')} days before, and on the day.`] : []),
      '',
      '_This does not record any payment or expense._',
      '_To change something, tap Cancel and send it again._',
    )
    .button(`BILLOK:${tk}`, '✅ Confirm')
    .button(`BILLNO:${tk}`, '✖ Cancel');
}

/** ✅ Confirm on a bill card (add or stop). Owner only; the card works once, for 30 minutes, for this shop only. */
export async function confirmBill(actor: Actor, kv: KV, tk: string): Promise<Reply> {
  if (!can(actor, CAP)) return ownerOnlyReply(actor, CAP);
  const raw = await kv.getdel(pendingKey(actor.phone, tk));
  if (!raw) return reply(actor.phone).text('That one has expired or was already handled. Send it again.');
  const p = JSON.parse(raw) as Pending;
  if (p.businessId !== actor.business.id) return reply(actor.phone).text('That one has expired. Send it again.');
  if (p.kind === 'stop') {
    await db.from('recurring_bills').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', p.id).eq('business_id', actor.business.id);
    return reply(actor.phone).text(`🛑 *${p.name}* is stopped. Payments you already recorded are not changed.`, 'To add it again: _ADD BILL …_');
  }
  const have = await liveBills(actor.business.id);
  if (have.length >= MAX_BILLS) return reply(actor.phone).text(`You already have ${MAX_BILLS} bills, which is the most I keep.`);
  const b = p.bill;
  const ins = await db.from('recurring_bills').insert({
    business_id: actor.business.id, name: b.name, category: b.category, expected_amount_ngn: b.amount, amount_is_estimate: b.estimate, frequency: b.frequency,
    next_due_date: b.due, anchor_day: Number(b.due.slice(8, 10)), ends_on: b.ends, created_by_user_id: actor.user.id,
  }).select('id');
  if (ins.error) {
    return reply(actor.phone).text((ins.error as { code?: string }).code === '23505' ? `You already have a bill called *${b.name}*.` : 'I could not save that just now. Please send it again in a minute.');
  }
  return reply(actor.phone).text(`✅ *${b.name}* saved: ${b.estimate ? 'about ' : ''}${ngn(b.amount)} ${FREQ_LABEL[b.frequency]}, next due ${fmtDay(b.due)}.`, '', 'See all: *MY BILLS*');
}

export async function cancelBill(actor: Actor, kv: KV, tk: string): Promise<Reply> {
  if (!can(actor, CAP)) return ownerOnlyReply(actor, CAP);
  await kv.getdel(pendingKey(actor.phone, tk));
  return reply(actor.phone).text('👍 Cancelled. Nothing was saved.');
}

function line(b: BillRow, today: string, n: number, states: BillStates): string {
  const head = `${n}. *${b.name}* · ${amountText(b)} · ${FREQ_LABEL[b.frequency]}`;
  if (b.status === 'paused') return `${head}\n   ⏸ paused (no reminders)`;
  const cur = currentPeriod(b, states);
  if (!cur) return `${head}\n   ✅ ended${b.ends_on ? ` ${fmtShort(b.ends_on)}` : ''}. Nothing more to pay.`;
  const o = cur.occ, paid = o?.paid ?? 0;
  const s = dueState(cur.due, b.frequency, today);
  const when = s.state === 'past'
    ? `⚠️ overdue: was due ${fmtShort(cur.due)} (${inWords(cur.due, today)}). Tap Paid on the reminder, or send _BILL PAID ${b.name.toLowerCase()}_`
    : `next due ${fmtShort(cur.due)} (${inWords(cur.due, today)})`;
  const part = paid > 0 ? `\n   ${ngn(paid)} of ${ngn(o?.expected ?? b.expected_amount_ngn)} recorded · balance ${ngn(owed(b, o))}` : '';
  const save = s.state === 'later' || s.state === 'soon' ? setAsidePerMonth(o?.expected ?? b.expected_amount_ngn, b.frequency) : null;
  const ends = b.ends_on ? ` · ends ${fmtShort(b.ends_on)}` : '';
  return `${head}\n   ${when}${ends}${part}${save && paid === 0 ? `\n   💡 put aside about ${ngn(save)} a month to be ready` : ''}`;
}

/** MY BILLS: everything the owner has set up, soonest first, each judged by its own date and what was paid. */
export async function myBillsReply(actor: Actor): Promise<Reply> {
  if (!can(actor, CAP)) return ownerOnlyReply(actor, CAP);
  const bills = await liveBills(actor.business.id);
  if (!bills.length) return billsHelpReply(actor.phone);
  const states = await loadStates(actor.business.id, bills);
  await settleBills(actor.business.id, bills, states).catch(() => undefined);
  const today = watDateKey();
  const act = bills.filter((b) => b.status === 'active').sort((x, y) => (currentPeriod(x, states)?.due ?? '9999').localeCompare(currentPeriod(y, states)?.due ?? '9999')), paused = bills.filter((b) => b.status === 'paused');
  return reply(actor.phone).text(
    `🧾 *My bills* (${bills.length})`, '',
    ...[...act, ...paused].map((b, i) => line(b, today, i + 1, states)),
    '',
    '_Pay: BILL PAID rent 300k · Add: ADD BILL … · Change: EDIT BILL rent 700k · PAUSE / STOP BILL rent_',
    '_Bills are reminders of what you expect to pay. They are not counted as expenses until you pay._',
  );
}

export type Found = { bill: BillRow } | { reply: Reply };
export async function findBill(actor: Actor, nameRaw: string): Promise<Found> {
  const q = key(nameRaw);
  const bills = await liveBills(actor.business.id);
  if (!q || !bills.length) return { reply: reply(actor.phone).text(bills.length ? 'Which bill? Say *MY BILLS* to see them.' : 'You have no bills yet. Add one: _' + BILL_EXAMPLE + '_') };
  const exact = bills.filter((b) => b.name_key === q);
  const hit = exact.length ? exact : bills.filter((b) => b.name_key.includes(q) || q.includes(b.name_key));
  if (hit.length === 1) return { bill: hit[0]! };
  if (!hit.length) return { reply: reply(actor.phone).text(`I could not find a bill called "${nameRaw.trim().slice(0, 30)}".`, 'Your bills: ' + bills.map((b) => b.name).join(', ')) };
  return { reply: reply(actor.phone).text('Which one do you mean? ' + hit.map((b) => `*${b.name}*`).join(', ') + '. Send the full name.') };
}

export const touch = (businessId: string, id: string, patch: Record<string, unknown>) => db.from('recurring_bills').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id).eq('business_id', businessId);

/** EDIT BILL rent 700k · EDIT BILL rent DUE 1 April · EDIT BILL rent ENDS 28 Feb 2028 · EDIT BILL rent ENDS NONE. Changes the bill itself; payments already recorded are never touched. */
export async function editBill(actor: Actor, text: string): Promise<Reply> {
  if (!can(actor, CAP)) return ownerOnlyReply(actor, CAP);
  const today = watDateKey();
  const m = /^(.*?)\s+(due|ends?|until|name|rename)\s+(.+)$/i.exec(text.trim());
  let nameQ = text.trim(), field: 'amount' | 'due' | 'ends' | 'name' = 'amount', rest = '';
  if (m) { nameQ = m[1]!; rest = m[3]!; field = /^due$/i.test(m[2]!) ? 'due' : /^(?:name|rename)$/i.test(m[2]!) ? 'name' : 'ends'; }
  else {
    const a = readAmount(text);
    if (!a) return reply(actor.phone).text('Tell me the bill and the change. Examples: _EDIT BILL rent 700k_ · _EDIT BILL rent DUE 1 April_');
    nameQ = a.rest.replace(/\s+/g, ' ').trim(); rest = text;
  }
  if (field === 'amount') {
    const a = readAmount(rest);
    if (!a || a.amount > 1_000_000_000) return reply(actor.phone).text('I could not see the new amount. Example: _EDIT BILL rent 700k_');
    nameQ = a.rest.replace(/[₦#]/g, ' ').replace(/\s+/g, ' ').trim();
    const f = await findBill(actor, nameQ); if ('reply' in f) return f.reply;
    await touch(actor.business.id, f.bill.id, { expected_amount_ngn: a.amount, amount_is_estimate: a.estimate });
    return reply(actor.phone).text(`✅ *${f.bill.name}* is now ${a.estimate ? 'about ' : ''}${ngn(a.amount)} ${FREQ_LABEL[f.bill.frequency]}.`, 'This applies from the next payment. Payments you already recorded are not changed.');
  }
  const f = await findBill(actor, nameQ); if ('reply' in f) return f.reply;
  if (field === 'name') {
    const nn = rest.replace(/\s+/g, ' ').trim();
    if (!/\p{L}{2}/u.test(nn) || nn.length > 40) return reply(actor.phone).text('That does not look like a bill name.');
    const clash = (await liveBills(actor.business.id)).some((b) => b.id !== f.bill.id && b.name_key === key(nn));
    if (clash) return reply(actor.phone).text(`You already have a bill called *${nn}*.`);
    await touch(actor.business.id, f.bill.id, { name: nn.charAt(0).toUpperCase() + nn.slice(1), category: guessCategory(nn) === 'Other' ? f.bill.category : guessCategory(nn) });
    return reply(actor.phone).text(`✅ *${f.bill.name}* is now called *${nn}*.`);
  }
  if (field === 'ends' && /^(?:none|no|nothing|remove|clear)$/i.test(rest.trim())) {
    await touch(actor.business.id, f.bill.id, { ends_on: null });
    return reply(actor.phone).text(`✅ *${f.bill.name}* has no end date now.`);
  }
  const d = readFutureDay(rest, today);
  if (!d || !d.iso || d.bad) return reply(actor.phone).text('I could not read that date. Examples: _1 April_ · _the 28th_ · _28/12_');
  if (field === 'due') {
    const gap = daysBetween(today, d.iso);
    const max = { weekly: 14, monthly: 45, quarterly: 110, half_yearly: 200, yearly: 400 }[f.bill.frequency];
    if (gap > max) return reply(actor.phone).text(`That is further away than a bill that is paid ${FREQ_LABEL[f.bill.frequency]} would be. Check the date.`);
    await touch(actor.business.id, f.bill.id, { next_due_date: d.iso, anchor_day: Number(d.iso.slice(8, 10)) });
    return reply(actor.phone).text(`✅ *${f.bill.name}* is now due ${fmtDay(d.iso)}.`);
  }
  if (daysBetween(f.bill.next_due_date, d.iso) < 0) return reply(actor.phone).text('The end date is before the next payment date. Check both dates.');
  await touch(actor.business.id, f.bill.id, { ends_on: d.iso });
  return reply(actor.phone).text(`✅ *${f.bill.name}* ends ${fmtDay(d.iso)}.`);
}

export async function setBillPaused(actor: Actor, nameQ: string, paused: boolean): Promise<Reply> {
  if (!can(actor, CAP)) return ownerOnlyReply(actor, CAP);
  const f = await findBill(actor, nameQ); if ('reply' in f) return f.reply;
  if (paused && f.bill.status === 'paused') return reply(actor.phone).text(`*${f.bill.name}* is already paused.`);
  if (!paused && f.bill.status === 'active') return reply(actor.phone).text(`*${f.bill.name}* is not paused.`);
  await touch(actor.business.id, f.bill.id, { status: paused ? 'paused' : 'active' });
  return reply(actor.phone).text(paused ? `⏸ *${f.bill.name}* is paused. No reminders until you say *RESUME BILL ${f.bill.name.toLowerCase()}*.` : `▶️ *${f.bill.name}* is back on. Next due ${fmtDay(f.bill.next_due_date)}.`);
}

/** STOP BILL rent: asks first (a stopped bill leaves your list; payments already recorded stay). */
export async function proposeStopBill(actor: Actor, kv: KV, nameQ: string): Promise<Reply> {
  if (!can(actor, CAP)) return ownerOnlyReply(actor, CAP);
  const f = await findBill(actor, nameQ); if ('reply' in f) return f.reply;
  const tk = newToken();
  await kv.set(pendingKey(actor.phone, tk), JSON.stringify({ kind: 'stop', businessId: actor.business.id, id: f.bill.id, name: f.bill.name } satisfies Pending), 'EX', PENDING_TTL_S);
  return reply(actor.phone)
    .text(`🛑 *Stop ${f.bill.name}?*`, `It leaves your list. Payments you already recorded are not changed. To pause it instead, send _PAUSE BILL ${f.bill.name.toLowerCase()}_.`)
    .button(`BILLOK:${tk}`, '🛑 Yes, stop it')
    .button(`BILLNO:${tk}`, '✖ Keep it');
}
