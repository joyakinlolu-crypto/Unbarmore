/**
 * A customer receipt asked for from the web app. It is the SAME receipt WhatsApp makes (one shared maker, flows/receipts.ts): same layout, same customer balance
 * rules, the owner's logo and colour, and the plan's receipt allowance (only the first making of a receipt counts). The owner can open it to print, or have it sent
 * to their own WhatsApp to forward to the customer. Owner only.
 */
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { PLANS } from '../config/plans.js';
import { db, getBatchRows, isInServiceWindow, resolveAppActor, type Actor } from '../db/supabase.js';
import { can } from '../lib/permissions.js';
import { needsBusinessName } from '../lib/nameGate.js';
import { reply } from '../services/whatsapp.js';
import { LOGO_NONE } from './branding.js';
import { makeReceipt } from './receipts.js';

export type AppReceiptResult =
  | { ok: true; url: string; filename: string; receiptNumber: string; sent?: boolean; message: string }
  | { ok: false; code: 'not_found' | 'not_receipt' | 'name' | 'quota' | 'window' | 'failed' | 'not_allowed'; message: string };

const fail = (code: Extract<AppReceiptResult, { ok: false }>['code'], message: string): AppReceiptResult => ({ ok: false, code, message });

export async function receiptForApp(actor: Actor, transactionId: string, deliver: 'app' | 'whatsapp'): Promise<AppReceiptResult> {
  if (!can(actor, 'make_receipt')) return fail('not_allowed', 'You can not make receipts from the app.');
  if (needsBusinessName(actor.business)) return fail('name', 'Please set your business name first (send your shop name on WhatsApp), so the receipt carries it.');

  const { data: tx } = await db.from('transactions').select('id, batch_id, customer_id, tx_type, status, logged_by_user_id').eq('id', transactionId).eq('business_id', actor.business.id).maybeSingle();
  if (!tx) return fail('not_found', 'I can not find that entry.');
  if (actor.isStaff && tx.logged_by_user_id !== actor.user.id) return fail('not_found', 'I can not find that entry.');      // staff: only the entries they recorded themselves
  if (tx.status !== 'confirmed') return fail('not_found', 'That entry is not saved, so it has no receipt.');
  if (tx.tx_type !== 'sale' && tx.tx_type !== 'debt_repayment') return fail('not_receipt', 'Receipts are for sales and for payments from customers.');

  // The receipt covers what this customer bought or paid in the same entry; an entry with no customer is just itself.
  const all = (await getBatchRows(String(tx.batch_id))).filter((t) => t.status === 'confirmed' && (t.tx_type === 'sale' || t.tx_type === 'debt_repayment'));
  const rows = tx.customer_id ? all.filter((t) => t.customer_id === tx.customer_id) : all.filter((t) => t.id === tx.id);
  if (!rows.length || (actor.isStaff && rows.some((t) => t.logged_by_user_id !== actor.user.id))) return fail('not_found', 'I can not find that entry.');
  const suffix = rows.length === all.length ? '' : `-${String(tx.id).replace(/-/g, '').slice(0, 4).toUpperCase()}`;

  try {
    // No logo chosen yet: the shop's name is drawn as the logo, like "use my business name" on WhatsApp (the one-time WhatsApp question is not asked here).
    const asActor: Actor = actor.business.logo_url == null ? { ...actor, business: { ...actor.business, logo_url: LOGO_NONE } } : actor;
    const made = await makeReceipt(asActor, String(tx.batch_id), rows, { suffix, quotaTag: `app:${suffix}` });
    if (!made.ok) {
      const cap = PLANS[actor.business.subscription_tier].pdf_receipts_used_this_month;
      return fail('quota', `You have used your ${cap} free receipts for this month. Open Plans to get unlimited receipts.`);
    }
    const filename = `Receipt-${made.receiptNumber}.pdf`;
    if (deliver === 'app') return { ok: true, url: made.url, filename, receiptNumber: made.receiptNumber, message: 'Receipt ready.' };
    // To WhatsApp: only inside the free 24-hour window (a message outside it would cost, and is not sent). The owner then forwards the file to the customer.
    if (!(await isInServiceWindow(actor.phone))) return fail('window', 'WhatsApp can only send to you if you have messaged us in the last 24 hours. Say Hi on WhatsApp, then tap again.');
    await reply(actor.phone).document(made.url, filename).text(made.caption).send();
    return { ok: true, url: made.url, filename, receiptNumber: made.receiptNumber, sent: true, message: 'Sent to your WhatsApp. Forward it to your customer.' };
  } catch (err) {
    console.error('[appReceipt]', err);
    return fail('failed', 'We could not make that receipt. Please try again.');
  }
}

export const AppReceiptRequestSchema = z.object({
  business_id: z.string().min(8).max(64), user_id: z.string().min(8).max(64),
  transaction_id: z.string().regex(/^[0-9a-f-]{36}$/i), deliver: z.enum(['app', 'whatsapp']),
});

/** The server's door for the website (a plain function so it can be tested): key, shape, owner, then the receipt. */
export async function internalReceipt(keyHeader: unknown, wantKey: string | undefined, body: unknown): Promise<{ status: number; body: AppReceiptResult }> {
  const key = String(keyHeader ?? ''), want = wantKey ?? '';
  if (!want || key.length !== want.length || !timingSafeEqual(Buffer.from(key), Buffer.from(want))) return { status: 401, body: fail('not_allowed', 'no') };
  const parsed = AppReceiptRequestSchema.safeParse(body);
  if (!parsed.success) return { status: 400, body: fail('not_found', 'I can not find that entry.') };
  const actor = await resolveAppActor(parsed.data.business_id, parsed.data.user_id);
  if (!actor) return { status: 403, body: fail('not_allowed', 'You can not make receipts from the app.') };
  const r = await receiptForApp(actor, parsed.data.transaction_id, parsed.data.deliver);
  return { status: r.ok ? 200 : r.code === 'failed' ? 500 : 409, body: r };
}
