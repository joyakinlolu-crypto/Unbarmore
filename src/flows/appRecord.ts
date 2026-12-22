/**
 * Recording an entry from the web app. It follows the SAME steps as a WhatsApp entry (the same checks, the same customer and stock updates, the same monthly allowance,
 * the same repeat-entry warning, the same Google Sheet row), so the books are identical whichever way an entry came in. The form's Save button is the confirmation.
 * Owner only: staff do not log in to the website.
 */
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { PLANS } from '../config/plans.js';
import {
  claimOutbound, confirmBatch, consumeQuota, createPendingBatch, db, getBatchRows, refundQuota, releaseOutbound, resolveAppActor, undoBatch, type Actor, type TxnDraft,
} from '../db/supabase.js';
import { can, txCapability } from '../lib/permissions.js';
import { realBuyerName } from '../lib/placeholderName.js';
import { ngn, watDateKey } from '../lib/money.js';
import { duplicateWarning } from './duplicateWarning.js';
import { winInquiriesFor } from './inquiry.js';
import { afterConfirm } from './ledger.js';
import { VOID_DAYS } from './voidEntry.js';

export const EXPENSE_CATEGORIES = ['Fuel/Diesel', 'Logistics/Dispatch', 'Rent/Utilities', 'Salaries', 'Data/Airtime', 'Packaging', 'Marketing', 'Food', 'Bank/POS charges', 'Repairs', 'Taxes/Levies', 'Other'] as const;
const MAX_NGN = 500_000_000;
const MAX_BACKDATE_DAYS = 90;

const money = z.number().int().min(1).max(MAX_NGN);
const method = z.enum(['cash', 'transfer', 'pos']);
const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const name = z.string().trim().min(2).max(60);

export const AppEntrySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('sale'), item: z.string().trim().min(1).max(80), quantity: z.number().positive().max(100_000).default(1), amount_ngn: money, paid_ngn: z.number().int().min(0).max(MAX_NGN).optional(), method: method.optional(), customer_name: name.optional(), date: dateKey.optional() }),
  z.object({ kind: z.literal('expense'), category: z.enum(EXPENSE_CATEGORIES), note: z.string().trim().max(80).optional(), amount_ngn: money, method, date: dateKey.optional() }),
  z.object({ kind: z.literal('customer_paid'), customer_name: name, amount_ngn: money, method, date: dateKey.optional() }),
]);
export type AppEntry = z.infer<typeof AppEntrySchema>;

/** An edit names the saved entry it replaces. */
export const AppRecordRequestSchema = z.object({
  replace_transaction_id: z.string().regex(/^[0-9a-f-]{36}$/i).optional(),
  business_id: z.string().min(8).max(64), user_id: z.string().min(8).max(64),
  request_id: z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/),
  /** The owner has seen the repeat warning and wants to save it anyway. */
  allow_repeat: z.boolean().optional(),
  entry: AppEntrySchema,
});

export interface SavedLine { id?: string; type?: string; description: string; total_ngn: number; paid_ngn: number; owed_ngn: number; section?: string | null }
export type AppRecordResult =
  | { ok: true; already?: boolean; saved: SavedLine[]; notes: string[]; message: string; batchId?: string }
  | { ok: false; code: 'invalid' | 'quota' | 'repeat' | 'no_customer' | 'owes_less' | 'need_name' | 'not_allowed' | 'not_editable' | 'failed'; message: string; repeat?: string };

const fail = (code: Extract<AppRecordResult, { ok: false }>['code'], message: string, extra: { repeat?: string } = {}): AppRecordResult => ({ ok: false, code, message, ...extra });
const nameKey = (n: string) => n.toLowerCase().replace(/\s+/g, ' ').trim();

/** A Lagos calendar day as the moment the entry is dated: midday, so it can never slide into the day before or after. */
export function entryMoment(date: string | undefined, today = watDateKey()): { iso?: string; error?: string } {
  if (!date || date === today) return {};
  if (!Number.isFinite(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) return { error: 'That date does not exist.' };
  if (date > today) return { error: 'An entry cannot be dated in the future.' };
  const days = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000);
  if (days > MAX_BACKDATE_DAYS) return { error: `Entries can go back ${MAX_BACKDATE_DAYS} days. For older ones, send them on WhatsApp with the date.` };
  return { iso: `${date}T12:00:00+01:00` };
}

/** What gets saved for each kind of entry. Pure: the same drafts the WhatsApp side builds. */
export function draftsFor(entry: AppEntry, customer: { name: string } | null): { drafts: TxnDraft[] } | { error: AppRecordResult } {
  if (entry.kind === 'sale') {
    const total = entry.amount_ngn, paid = entry.paid_ngn ?? total;
    if (paid > total) return { error: fail('invalid', 'The amount paid is more than the price.') };
    const buyer = realBuyerName(entry.customer_name);
    if (paid < total && !buyer) return { error: fail('need_name', `Who owes the balance of ${ngn(total - paid)}? Add the customer's name.`) };
    if (paid > 0 && !entry.method) return { error: fail('invalid', 'How was it paid: cash, transfer or POS?') };
    return { drafts: [{
      tx_type: 'sale', description: `${entry.quantity} × ${entry.item}`, category: 'Sales', quantity: entry.quantity, unit_price_ngn: Math.round(total / entry.quantity), total_amount_ngn: total,
      amount_paid_ngn: paid, payment_method: paid > 0 ? entry.method! : 'credit', item_name: entry.item, customer_name: buyer,
    }] };
  }
  if (entry.kind === 'expense') {
    return { drafts: [{
      tx_type: 'expense', description: entry.note || entry.category, category: entry.category, quantity: 1, unit_price_ngn: entry.amount_ngn, total_amount_ngn: entry.amount_ngn,
      amount_paid_ngn: entry.amount_ngn, payment_method: entry.method, item_name: null, customer_name: null,
    }] };
  }
  return { drafts: [{
    tx_type: 'debt_repayment', description: `Debt repayment — ${customer!.name}`, category: 'Debt Repayment', quantity: 1, unit_price_ngn: null, total_amount_ngn: entry.amount_ngn,
    amount_paid_ngn: entry.amount_ngn, payment_method: entry.method, item_name: null, customer_name: customer!.name,
  }] };
}

/** `replacing`: this entry corrects one that is already saved (see replaceFromApp): it does not use up another of the month's entries, and it does not look for inquiries it won. */
export async function recordFromApp(actor: Actor, requestId: string, entry: AppEntry, opts: { allowRepeat?: boolean; replacing?: boolean; /** Editing one line of a message of several: puts the corrected line back among the others, which are carried over exactly as they were. */ compose?: (corrected: TxnDraft[]) => TxnDraft[] } = {}): Promise<AppRecordResult> {
  // The same permissions as WhatsApp: a staff member may record sales and customer payments, and expenses only while the owner has switched that on. Never another day.
  const needs = txCapability(entry.kind === 'sale' ? 'sale' : entry.kind === 'expense' ? 'expense' : 'debt_repayment');
  if (!can(actor, needs)) return fail('not_allowed', entry.kind === 'expense' ? 'Only the owner can record expenses. Ask the owner.' : 'You can not record that from the app.');
  if (actor.isStaff && entry.date && entry.date !== watDateKey()) return fail('not_allowed', 'Only the owner can record an entry for another day.');
  const when = entryMoment(entry.date);
  if (when.error) return fail('invalid', when.error);

  // A customer who paid back must be someone who owes, and not more than they owe (the same rule as on WhatsApp).
  let customer: { id: string; name: string; owes: number } | null = null;
  if (entry.kind === 'customer_paid') {
    const { data } = await db.from('customers').select('id, name, outstanding_debt_ngn').eq('business_id', actor.business.id).eq('name_key', nameKey(entry.customer_name)).maybeSingle();
    if (!data) return fail('no_customer', `I do not have a customer called ${entry.customer_name}. Check the spelling.`);
    customer = { id: String(data.id), name: String(data.name), owes: Number(data.outstanding_debt_ngn) };
    // Staff are never told how much a customer owes (the same rule as WhatsApp: a yes or a no, never the amount).
    if (!(customer.owes > 0)) return fail('owes_less', `${customer.name} does not owe anything.`);
    if (entry.amount_ngn > customer.owes) return fail('owes_less', actor.isStaff ? `That is more than ${customer.name} owes. Please check the amount, or ask the owner.` : `${customer.name} owes you ${ngn(customer.owes)}, and you entered ${ngn(entry.amount_ngn)}.`);
  }
  const made0 = draftsFor(entry, customer);
  if ('error' in made0) return made0.error;
  const built = { drafts: opts.compose ? opts.compose(made0.drafts) : made0.drafts };

  // The monthly allowance applies the same way to an entry made here (checked before anything is written).
  const cap = PLANS[actor.business.subscription_tier].tx_logged_this_month;
  if (!opts.replacing && cap >= 0 && actor.business.tx_logged_this_month >= cap) return fail('quota', `You have used all ${cap} entries for this month on the free plan. Open Plans to get unlimited entries.`);

  // One tap twice, or a retry after a bad connection, must save ONCE.
  if (!(await claimOutbound(actor.business.id, 'app_record', requestId))) return { ok: true, already: true, saved: [], notes: [], message: 'Already saved ✅' };
  let batchId: string | null = null, charged = false;
  try {
    ({ batchId } = await createPendingBatch(actor, 'web_form', built.drafts, when.iso));
    if (!opts.allowRepeat) {
      const repeat = await duplicateWarning(actor.business.id, built.drafts, batchId);
      if (repeat) { await undoBatch(batchId); await releaseOutbound(actor.business.id, 'app_record', requestId); return fail('repeat', 'This looks like an entry you already saved.', { repeat }); }
    }
    if (!opts.replacing && !(await consumeQuota(actor.business, 'tx_logged_this_month', 1))) {
      await undoBatch(batchId); await releaseOutbound(actor.business.id, 'app_record', requestId);
      return fail('quota', `You have used all ${cap} entries for this month on the free plan. Open Plans to get unlimited entries.`);
    }
    charged = !opts.replacing;
    const applied = await confirmBatch(batchId);
    if (applied === 0) { if (!opts.replacing) await refundQuota(actor.business.id, 'tx_logged_this_month', 1); return { ok: true, already: true, saved: [], notes: [], message: 'Already saved ✅' }; }
    const rows = await getBatchRows(batchId);
    const notes: string[] = [];
    if (entry.kind === 'sale' && customer === null && !actor.isStaff && !opts.replacing) {       // price inquiries are the owner's own notebook
      const buyers = new Map<string, number>();
      for (const t of rows) if (t.tx_type === 'sale' && t.customers?.name) buyers.set(t.customers.name, (buyers.get(t.customers.name) ?? 0) + Number(t.total_amount_ngn));
      if (buyers.size) { const won = await winInquiriesFor(actor.business.id, [...buyers].map(([n, amount]) => ({ name: n, amount }))).catch(() => []); if (won.length) notes.push(`${won.join(', ')} asked about this earlier, and it is now a sale.`); }
    }
    void afterConfirm(actor, rows).catch(() => undefined);       // the accountant's Google Sheet, like any entry
    const saved = rows.map((t) => ({ id: t.id, type: t.tx_type, description: t.description, total_ngn: Number(t.total_amount_ngn), paid_ngn: Number(t.amount_paid_ngn), owed_ngn: Number(t.total_amount_ngn) - Number(t.amount_paid_ngn) }));
    return { ok: true, saved, notes, message: saved.length === 1 ? 'Saved ✅' : `Saved ${saved.length} entries ✅`, batchId };
  } catch (err) {
    console.error('[appRecord]', err);
    if (charged) await refundQuota(actor.business.id, 'tx_logged_this_month', 1).catch(() => undefined);
    if (batchId) await undoBatch(batchId).catch(() => undefined);
    await releaseOutbound(actor.business.id, 'app_record', requestId).catch(() => undefined);
    return fail('failed', 'We could not save that. Nothing was recorded. Please try again.');
  }
}

/**
 * CORRECT A SAVED ENTRY. The corrected version is saved first (through the very same steps as any entry), and only then is the old one taken out of the books
 * (void_batch, the same step as REMOVE ENTRY, which puts back the stock and what the customer owed). If taking the old one out fails, the new one is taken back
 * out, so the books are never left with both and never with neither. Owner only. A sale or an expense that was saved on its own, within 90 days; an entry saved
 * together with others, a room bill and a customer payment are removed and re-entered instead.
 */
export async function replaceFromApp(actor: Actor, requestId: string, transactionId: string, entry: AppEntry): Promise<AppRecordResult> {
  if (!can(actor, 'void_entries')) return fail('not_allowed', 'Only the owner can correct a saved entry.');
  const { data: old } = await db.from('transactions').select('id, batch_id, tx_type, status, tab_id, confirmed_at, created_at').eq('id', transactionId).eq('business_id', actor.business.id).maybeSingle();
  if (!old) return fail('not_editable', 'I can not find that entry.');
  if (old.status !== 'confirmed') return fail('not_editable', 'That entry is already removed or replaced.');
  if (old.tab_id) return fail('not_editable', 'That came from a room bill. Remove it and enter the right one.');
  if (old.tx_type !== 'sale' && old.tx_type !== 'expense') return fail('not_editable', 'Only a sale or an expense can be corrected here. Remove it and enter the right one.');
  if ((old.tx_type === 'sale') !== (entry.kind === 'sale') || (old.tx_type === 'expense') !== (entry.kind === 'expense')) return fail('invalid', 'A sale stays a sale and an expense stays an expense. To change that, remove it and enter the right one.');
  if (Date.now() - Date.parse(String(old.confirmed_at ?? old.created_at)) > VOID_DAYS * 86_400_000) return fail('not_editable', `It is older than ${VOID_DAYS} days, so it can not be corrected here.`);
  const together = (await getBatchRows(String(old.batch_id))).filter((t) => t.status === 'confirmed');
  // Saved together with others ("sold 2 lace 50k, bought fuel 5k"): the corrected line goes back among the others, which are carried over exactly as they were
  // (same product, customer, day, person). Only sales and expenses can be carried over safely: stock bought and customer payments change balances in a way that
  // can not be repeated without changing them, so a message that holds one of those is removed and entered again instead.
  const others = together.filter((t) => t.id !== old.id);
  if (!together.some((t) => t.id === old.id)) return fail('not_editable', 'That entry is already removed or replaced.');
  if (others.some((t) => t.tab_id || (t.tx_type !== 'sale' && t.tx_type !== 'expense'))) return fail('not_editable', `That entry was saved together with ${others.some((t) => t.tx_type === 'restock') ? 'stock you bought' : others.some((t) => t.tx_type === 'debt_repayment') ? 'a customer payment' : 'an entry that can not be repeated'}, so it can not be corrected on its own. Remove them and enter the right ones.`);
  const compose = others.length === 0 ? undefined : (corrected: TxnDraft[]): TxnDraft[] => together.flatMap((t) => (t.id === old.id ? corrected : [{
    tx_type: t.tx_type, description: t.description, category: t.category, quantity: Number(t.quantity), unit_price_ngn: t.unit_price_ngn === null ? null : Number(t.unit_price_ngn),
    total_amount_ngn: Number(t.total_amount_ngn), amount_paid_ngn: Number(t.amount_paid_ngn), payment_method: t.payment_method, item_name: null, customer_name: null,
    product_id: t.product_id ?? null, customer_id: t.customer_id ?? null, transaction_date: t.transaction_date, logged_by_user_id: t.logged_by_user_id ?? null,
  } satisfies TxnDraft]));

  const made = await recordFromApp(actor, requestId, entry, { allowRepeat: true, replacing: true, compose });
  if (!made.ok || made.already || !made.batchId) return made;
  const { data: n, error } = await db.rpc('void_batch', { p_business_id: actor.business.id, p_batch_id: String(old.batch_id), p_user_id: actor.user.id, p_reason: 'corrected by the owner in the app', p_max_age_days: VOID_DAYS });
  if (error || !Number(n ?? 0)) {
    await undoBatch(made.batchId).catch((e) => console.error('[appRecord] could not take back the corrected entry', e));
    await releaseOutbound(actor.business.id, 'app_record', requestId).catch(() => undefined);
    return fail('not_editable', error ? 'We could not replace it just now. Nothing was changed. Please try again.' : 'That entry was already removed or replaced by someone else. Nothing was changed.');
  }
  return { ...made, message: 'Corrected ✅', notes: [...made.notes, ...(others.length ? [`The ${others.length} other ${others.length === 1 ? 'entry' : 'entries'} saved with it ${others.length === 1 ? 'is' : 'are'} unchanged.`] : []), ...(actor.business.google_sheet_id ? ['Your Google Sheet keeps the old row. Delete that row there.'] : [])] };
}

/** The server's door for the website, as a plain function (so it can be tested without a server): key check, shape check, owner check, then the entry. */
export async function internalRecord(keyHeader: unknown, wantKey: string | undefined, body: unknown): Promise<{ status: number; body: AppRecordResult | { ok: false; code: string; message: string } }> {
  const key = String(keyHeader ?? '');
  const want = wantKey ?? '';
  if (!want || key.length !== want.length || !timingSafeEqual(Buffer.from(key), Buffer.from(want))) return { status: 401, body: { ok: false, code: 'unauthorized', message: 'no' } };
  const parsed = AppRecordRequestSchema.safeParse(body);
  if (!parsed.success) return { status: 400, body: { ok: false, code: 'invalid', message: 'Please check the entry and try again.' } };
  const actor = await resolveAppActor(parsed.data.business_id, parsed.data.user_id);
  if (!actor) return { status: 403, body: { ok: false, code: 'not_allowed', message: 'You can not record from the app.' } };
  const result = parsed.data.replace_transaction_id
    ? await replaceFromApp(actor, parsed.data.request_id, parsed.data.replace_transaction_id, parsed.data.entry)
    : await recordFromApp(actor, parsed.data.request_id, parsed.data.entry, { allowRepeat: parsed.data.allow_repeat });
  return { status: result.ok ? 200 : result.code === 'failed' ? 500 : 409, body: result };
}
