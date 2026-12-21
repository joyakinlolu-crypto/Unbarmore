/**
 * Invoices in the web app: make one, open its PDF, mark it paid, give it more time, cancel it. The SAME functions WhatsApp uses (flows/quotes.ts), so the numbering, the PDF, the plan's allowance
 * and the way "paid" becomes sales (and a customer's debt, for a part-payment) are identical. Owner only: staff may make invoices on WhatsApp, but the app keeps the list and the money to the owner.
 */
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { PLANS } from '../config/plans.js';
import { claimOutbound, db, isInServiceWindow, releaseOutbound, resolveAppActor, type Actor } from '../db/supabase.js';
import { watDateKey } from '../lib/money.js';
import { can } from '../lib/permissions.js';
import { buildPlan, daysLeft, MAX_INSTALMENTS, quoteBreakdown, quoteLabel, type PlanInstalment } from '../lib/quote.js';
import { reply } from '../services/whatsapp.js';
import { createQuoteFull, findQuote, pdfFor, quoteCancel, quoteExtend, quotePaid, toRow } from './quotes.js';

const MAX_NGN = 500_000_000;
const money = z.number().int().min(0).max(MAX_NGN);
const Base = { business_id: z.string().min(8).max(64), user_id: z.string().min(8).max(64) };
const uuid = z.string().regex(/^[0-9a-f-]{36}$/i);
const method = z.enum(['cash', 'transfer', 'pos']);
const text = (max: number) => z.string().trim().max(max);

export const AppInvoiceRequestSchema = z.discriminatedUnion('action', [
  z.object({ ...Base, action: z.literal('list') }),
  z.object({
    ...Base, action: z.literal('create'), request_id: z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/),
    customer: text(60).min(2), phone: text(30).optional(), address: text(200).optional(), email: text(120).optional(), delivery: money.optional(), discount: money.optional(), vat_percent: z.number().min(0).max(100).optional(),
    valid_days: z.number().int().min(1).max(90).optional(), note: text(160).optional(),
    /** Pay in parts: 2 to 6 instalments. Each has an amount (the last one is whatever is left, so its amount is ignored), how many days after the invoice it is due, and an optional name. */
    plan: z.array(z.object({ amount: money.optional(), days: z.number().int().min(0).max(365), label: text(24).optional() })).min(2).max(MAX_INSTALMENTS).optional(),
    lines: z.array(z.object({ item: text(60).min(1), detail: text(60).optional(), qty: z.number().positive().max(100_000), unit: z.number().int().min(1).max(MAX_NGN) })).min(1).max(15),
  }),
  z.object({ ...Base, action: z.literal('pdf'), id: uuid, deliver: z.enum(['app', 'whatsapp']) }),
  z.object({ ...Base, action: z.literal('paid'), id: uuid, method, amount: z.number().int().min(1).max(MAX_NGN).optional() }),
  z.object({ ...Base, action: z.literal('extend'), id: uuid, days: z.number().int().min(1).max(30) }),
  z.object({ ...Base, action: z.literal('cancel'), id: uuid }),
]);
export type AppInvoiceRequest = z.infer<typeof AppInvoiceRequestSchema>;

export interface InvoiceRow { id: string; label: string; customer: string | null; phone: string | null; address: string | null; email: string | null; subtotal: number; discount: number; vatPercent: number; vat: number; total: number; delivery: number; status: string; paidMethod: string | null; validUntil: string | null; daysLeft: number | null; plan: PlanInstalment[] | null; createdAt: string | null; lines: { item: string; detail: string | null; qty: number; unit: number }[] }
export type AppInvoiceResult =
  | { ok: true; message: string; invoices: InvoiceRow[]; url?: string; filename?: string; sent?: boolean; already?: boolean; canExtend: boolean }
  | { ok: false; code: 'invalid' | 'not_allowed' | 'not_found' | 'refused' | 'window' | 'failed'; message: string };
const fail = (code: Extract<AppInvoiceResult, { ok: false }>['code'], message: string): AppInvoiceResult => ({ ok: false, code, message });

async function listFor(actor: Actor): Promise<InvoiceRow[]> {
  const { data } = await db.from('quotes').select('*').eq('business_id', actor.business.id).order('quote_no', { ascending: false }).limit(40);
  const today = watDateKey();
  const rows = ((data ?? []) as Record<string, unknown>[]).map(toRow);
  const order = { open: 0, paid: 1, cancelled: 2 } as Record<string, number>;
  return rows.sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3) || b.quote_no - a.quote_no).map((q) => ({
    id: q.id, label: quoteLabel(q.quote_no), customer: q.customer_name, phone: q.customer_phone ?? null, address: q.customer_address ?? null, email: q.customer_email ?? null,
    subtotal: q.lines.reduce((a, l) => a + Math.round(l.qty * l.unit), 0), discount: q.discount_ngn ?? 0, vatPercent: q.vat_percent ?? 0, vat: q.vat_ngn ?? 0, total: q.total_ngn, delivery: q.delivery_fee_ngn, status: q.status, paidMethod: q.paid_method,
    validUntil: q.valid_until, daysLeft: daysLeft(q.valid_until, today), plan: q.payment_plan?.length ? q.payment_plan : null, createdAt: q.created_at ?? null, lines: q.lines.map((l) => ({ item: l.item, detail: l.detail ?? null, qty: l.qty, unit: l.unit })),
  }));
}

export async function invoicesForApp(actor: Actor, req: AppInvoiceRequest): Promise<AppInvoiceResult> {
  if (actor.isStaff || !can(actor, 'view_invoices')) return fail('not_allowed', 'Only the owner can use invoices in the app.');
  const canExtend = PLANS[actor.business.subscription_tier].quoteExpiry;
  const done = async (message: string, extra: Partial<Extract<AppInvoiceResult, { ok: true }>> = {}): Promise<AppInvoiceResult> => ({ ok: true, message, invoices: await listFor(actor), canExtend, ...extra });
  if (req.action === 'list') return done('');

  if (req.action === 'create') {
    // One tap twice, or a retry after a bad connection, makes ONE invoice.
    // A payment plan must add up and be in date order BEFORE anything is made: never an invoice that silently has no plan.
    if (req.plan) {
      const total = quoteBreakdown(req.lines.map((l) => ({ item: l.item, qty: l.qty, unit: l.unit })), req.delivery ?? 0, req.discount ?? 0, req.vat_percent ?? 0).total;
      const ok = buildPlan(total, { instalments: req.plan.map((p) => ({ amount_ngn: p.amount, due_in_days: p.days, label: p.label })) }, watDateKey());
      if (!ok) return fail('refused', 'The payment plan does not add up. The parts before the last one must be less than the total, each part more than zero, and the dates in order.');
    }
    if (!(await claimOutbound(actor.business.id, 'app_invoice', req.request_id))) return done('Already made ✅ It is in your list.', { already: true });
    try {
      const made = await createQuoteFull(actor, {
        customer_name: req.customer, customer_phone: req.phone || undefined, customer_address: req.address || undefined, customer_email: req.email || undefined, delivery_fee_ngn: req.delivery,
        discount_ngn: req.discount, vat_percent: req.vat_percent, valid_days: req.valid_days, note: req.note || undefined,
        payment_plan: req.plan ? { instalments: req.plan.map((p) => ({ amount_ngn: p.amount, due_in_days: p.days, label: p.label })) } : undefined,
        lines: req.lines.map((l) => ({ item_name: l.item, item_detail: l.detail || undefined, quantity: l.qty, unit_price_ngn: l.unit })),
      });
      if (!made.row || !made.doc) { await releaseOutbound(actor.business.id, 'app_invoice', req.request_id); return fail('refused', made.reply.plainText() || 'We could not make that invoice. Please try again.'); }
      return done(`Invoice ${quoteLabel(made.row.quote_no)} is ready ✅`, { url: made.doc.url, filename: made.doc.filename });
    } catch (e) {
      console.error('[appInvoices] create', e);
      await releaseOutbound(actor.business.id, 'app_invoice', req.request_id).catch(() => undefined);
      return fail('failed', 'We could not make that invoice. Nothing was saved. Please try again.');
    }
  }

  const q = await findQuote(actor.business.id, { id: req.id });
  if (!q) return fail('not_found', 'I can not find that invoice.');
  try {
    if (req.action === 'pdf') {
      const doc = await pdfFor(actor, q);
      if (req.deliver === 'app') return done('', { url: doc.url, filename: doc.filename });
      if (!(await isInServiceWindow(actor.phone))) return fail('window', 'WhatsApp can only send to you if you have messaged us in the last 24 hours. Say Hi on WhatsApp, then tap again.');
      await reply(actor.phone).document(doc.url, doc.filename).text(`📄 ${quoteLabel(q.quote_no)}${q.customer_name ? ` for ${q.customer_name}` : ''}. Forward it to your customer.`).send();
      return done('Sent to your WhatsApp. Forward it to your customer.', { sent: true });
    }
    if (req.action === 'paid') {
      const r = await quotePaid(actor, { id: q.id }, req.method, req.amount ?? null, 'web_form');
      const now = await findQuote(actor.business.id, { id: q.id });
      if (now?.status === 'paid' && q.status === 'open') {
        const partial = (req.amount ?? q.total_ngn) < q.total_ngn;
        const owed = r.plainText().split('\n').find((l) => /still owes/.test(l));
        return done(partial ? (owed ?? 'Part-payment recorded ✅') : `${quoteLabel(q.quote_no)} marked paid ✅ The sale is in your books.`);
      }
      return fail('refused', r.plainText().split('\n').filter(Boolean)[0] ?? 'I could not mark that paid.');
    }
    if (req.action === 'extend') {
      const r = await quoteExtend(actor, { id: q.id }, req.days);
      const now = await findQuote(actor.business.id, { id: q.id });
      if (now && now.valid_until !== q.valid_until) return done(`${quoteLabel(q.quote_no)} now holds until ${now.valid_until}.`, r.documentLink ? { url: r.documentLink.link, filename: r.documentLink.filename } : {});
      return fail('refused', r.plainText().split('\n').filter(Boolean)[0] ?? 'I could not extend that.');
    }
    const r = await quoteCancel(actor, { id: q.id });
    const now = await findQuote(actor.business.id, { id: q.id });
    return now?.status === 'cancelled' && q.status === 'open' ? done(`${quoteLabel(q.quote_no)} cancelled. Nothing was recorded.`) : fail('refused', r.plainText().split('\n').filter(Boolean)[0] ?? 'I could not cancel that.');
  } catch (e) {
    console.error('[appInvoices]', req.action, e);
    return fail('failed', 'We could not do that. Please check the list and try again.');
  }
}

export async function internalInvoices(keyHeader: unknown, wantKey: string | undefined, body: unknown): Promise<{ status: number; body: AppInvoiceResult }> {
  const key = String(keyHeader ?? ''), want = wantKey ?? '';
  if (!want || key.length !== want.length || !timingSafeEqual(Buffer.from(key), Buffer.from(want))) return { status: 401, body: fail('not_allowed', 'no') };
  const parsed = AppInvoiceRequestSchema.safeParse(body);
  if (!parsed.success) return { status: 400, body: fail('invalid', 'Please check what you entered and try again.') };
  const actor = await resolveAppActor(parsed.data.business_id, parsed.data.user_id);
  if (!actor || actor.isStaff) return { status: 403, body: fail('not_allowed', 'Only the owner can use invoices in the app.') };
  const r = await invoicesForApp(actor, parsed.data);
  return { status: r.ok ? 200 : r.code === 'failed' ? 500 : r.code === 'not_allowed' ? 403 : 409, body: r };
}
