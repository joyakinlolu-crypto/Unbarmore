import { getBatchRows, latestPendingBatch, setPendingDate, setSession, type Actor } from '../db/supabase.js';
import { reply, type Reply } from '../services/whatsapp.js';
import { watDateKey } from '../lib/money.js';
import { dayLabel, FUTURE_TEXT, lagosDay, MAX_BACK_DAYS, parseDateSpec, TOO_OLD_TEXT } from '../lib/dateSpec.js';
import { BTN, canTouchBatch, draftLine } from './ledger.js';

/**
 * Fixing the DAY of entries that are still waiting for Confirm, so an owner catching up at night ("20 sales from Saturday") gets the right day's
 * profit, receipts and customer history. Ways in: the [📅 Change date] button, or typing  DATE Monday  /  DATE 28 Nov.
 * It moves the WHOLE waiting batch (one message = one day) to midday Lagos time, and re-shows the card so the owner sees what they are confirming.
 * Confirmed entries are never re-dated here: they have already moved stock and customer totals (send UNDO within 5 minutes, then record again with the day).
 */
const GUIDE = `Say *yesterday*, a day like *Monday*, or a date like *28 Nov*. (Up to ${MAX_BACK_DAYS} days back.)`;
const NOTHING = (actor: Actor) => reply(actor.phone).text(
  'There is nothing waiting for Confirm. Put the day in the message, like _Yesterday: sold 2 honey 7k to Ada_, then tap *Confirm*.',
  'Already confirmed it? Send *UNDO* (within 5 minutes) and record it again with the day.');

async function waiting(actor: Actor, batchId?: string | null) {
  const id = batchId || await latestPendingBatch(actor);
  if (!id) return null;
  const rows = await getBatchRows(id);
  if (!canTouchBatch(actor, rows)) return null;               // another shop's entry, or (for staff) one somebody else logged
  const pending = rows.filter((r) => r.status === 'pending_confirm');
  return pending.length ? { id, rows: pending } : null;
}

/** The waiting entries again, with the day they will be recorded on, and the same buttons. */
export function waitingCard(actor: Actor, batchId: string, rows: Awaited<ReturnType<typeof getBatchRows>>, iso: string): Reply {
  const when = lagosDay(iso) === watDateKey() ? 'today' : `*${dayLabel(iso)}*`;
  return reply(actor.phone)
    .text(rows.length > 1 ? `I have ${rows.length} entries:` : 'I have:', ...rows.map((t) => draftLine({
      tx_type: t.tx_type, description: t.description, category: t.category, quantity: Number(t.quantity), unit_price_ngn: t.unit_price_ngn,
      total_amount_ngn: Number(t.total_amount_ngn), amount_paid_ngn: Number(t.amount_paid_ngn), payment_method: t.payment_method,
      item_name: null, customer_name: t.customers?.name ?? null,
    })))
    .text(`📅 Dated ${when}.`)
    .text('', '_Reply UNDO within 5 min to reverse._')
    .button(BTN.confirm(batchId), '✅ Confirm')
    .button(BTN.edit(batchId), '✏️ Edit')
    .button(BTN.date(batchId), '📅 Change date');
}

/** [📅 Change date] and a bare "DATE": ask which day. */
export async function startChangeDate(actor: Actor, batchId?: string | null): Promise<Reply> {
  const w = await waiting(actor, batchId);
  if (!w) return NOTHING(actor);
  await setSession(actor.phone, 'AWAITING_DATE', { batch_id: w.id });
  return reply(actor.phone).text('📅 *Which day was this?*', GUIDE, '(Say *cancel* to keep it as it is.)');
}

/** The day arrives (typed after "DATE", or as the answer to the question above). */
export async function changeDateFromText(actor: Actor, text: string, batchId?: string | null): Promise<Reply> {
  if (/^(?:cancel|stop|no|nevermind|never mind|skip|leave it)$/i.test(text.trim())) {
    await setSession(actor.phone, 'IDLE', {});
    return reply(actor.phone).text('OK, I left the day as it was.');
  }
  const spec = parseDateSpec(text);
  if (spec.kind === 'invalid') {
    if (spec.reason === 'unreadable') return reply(actor.phone).text('I could not read that as a day.', GUIDE);          // keeps waiting: the owner can retype
    await setSession(actor.phone, 'IDLE', {});
    return reply(actor.phone).text(spec.reason === 'future' ? FUTURE_TEXT.replace(' Nothing was recorded.', ' I left the entries as they were.') : TOO_OLD_TEXT.replace(' Nothing was recorded.', ' I left the entries as they were.'));
  }
  const w = await waiting(actor, batchId);
  await setSession(actor.phone, 'IDLE', {});
  if (!w) return NOTHING(actor);
  const moved = await setPendingDate(actor.business.id, w.id, spec.iso);
  if (!moved) return NOTHING(actor);
  return waitingCard(actor, w.id, w.rows, spec.iso);
}
