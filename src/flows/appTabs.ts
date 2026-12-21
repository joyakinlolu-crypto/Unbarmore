/**
 * Room bills in the web app: the same actions as the WhatsApp commands (open a room, add food or drinks, take a deposit, check out, cancel), done by the SAME functions
 * (flows/tabs.ts), so the rules, the audit messages to the owner and the way a checkout becomes sales are identical. The app asks the WhatsApp side to do it.
 * Owner and staff: staff may open, charge, take deposits, view and check out; cancelling a bill and the money-by-section totals stay with the owner.
 */
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { claimOutbound, db, releaseOutbound, resolveAppActor, type Actor } from '../db/supabase.js';
import { can, TAB_ACTION_CAPABILITY } from '../lib/permissions.js';
import { billOf, cleanLabel, labelKey, type TabMethod } from '../lib/tabs.js';
import { addCharges, addDeposit, canRemoveCharge, cancelTab, removeDeposit, checkoutTab, openTab, removeCharge, sectionTotals, setGuestName, setGuestPhone, tabsOn } from './tabs.js';
import { normalisePhone } from '../lib/waLink.js';
import type { Reply } from '../services/whatsapp.js';

const MAX_NGN = 500_000_000;
const money = z.number().int().min(1).max(MAX_NGN);
const method = z.enum(['cash', 'transfer', 'pos']);
const Base = { business_id: z.string().min(8).max(64), user_id: z.string().min(8).max(64) };
const label = z.string().trim().min(3).max(20);
const rid = z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/);

export const AppTabRequestSchema = z.discriminatedUnion('action', [
  z.object({ ...Base, action: z.literal('board') }),
  z.object({ ...Base, action: z.literal('open'), request_id: rid, label, guest: z.string().trim().max(60).optional(), phone: z.string().trim().max(30).optional(), nights: z.number().int().min(1).max(60).optional(), rate: money.optional(), deposit: money.optional(), method: method.optional() }),
  z.object({ ...Base, action: z.literal('charge'), request_id: rid, label, item: z.string().trim().min(2).max(80), qty: z.number().positive().max(1000).default(1), amount: money }),
  z.object({ ...Base, action: z.literal('deposit'), request_id: rid, label, amount: money, method: method.optional() }),
  z.object({ ...Base, action: z.literal('name'), label, guest: z.string().trim().min(2).max(60) }),
  z.object({ ...Base, action: z.literal('phone'), label, phone: z.string().trim().min(7).max(30) }),
  z.object({ ...Base, action: z.literal('checkout'), request_id: rid, label, pay: z.enum(['cash', 'transfer', 'pos', 'owes']).optional(), paid_amount: money.optional() }),
  z.object({ ...Base, action: z.literal('cancel'), label }),
  /** Take a mistyped charge off the bill. No `item_id` = the newest charge. */
  z.object({ ...Base, action: z.literal('remove'), label, item_id: z.string().regex(/^[0-9a-f-]{36}$/i).optional(), what: z.enum(['charge', 'deposit']).default('charge') }),
]);
export type AppTabRequest = z.infer<typeof AppTabRequestSchema>;

export interface BoardTab { id: string; label: string; guest: string | null; until: string | null; charged: number; held: number; balance: number; refund: number; items: { id: string; item: string; qty: number; amount: number; section: string; canRemove: boolean }[]; payments: { id: string; amount: number; method: string; canRemove: boolean }[] }
export interface Board { tabs: BoardTab[]; canCancel: boolean; sections: { today: { s: string; sold: number; got: number }[]; month: { s: string; sold: number; got: number }[] } | null }
export type AppTabResult = { ok: true; message: string; board: Board; already?: boolean } | { ok: false; code: 'invalid' | 'not_on' | 'not_allowed' | 'failed'; message: string };
const fail = (code: Extract<AppTabResult, { ok: false }>['code'], message: string): AppTabResult => ({ ok: false, code, message });

/** Every open room with its charges and deposits: the numbers behind the board on the page. */
export async function boardFor(actor: Actor): Promise<Board> {
  const { data } = await db.from('tabs').select('*').eq('business_id', actor.business.id).eq('status', 'open').order('opened_at', { ascending: true }).limit(60);
  const tabs = (data ?? []) as { id: string; label: string; guest_name: string | null; expected_end: string | null }[];
  const ids = tabs.map((t) => t.id);
  const [it, pay] = ids.length ? await Promise.all([
    db.from('tab_items').select('id, tab_id, item, qty, amount_ngn, section, added_by_user_id, created_at').eq('business_id', actor.business.id).in('tab_id', ids).is('voided_at', null).order('created_at', { ascending: true }).limit(5000),
    db.from('tab_payments').select('id, tab_id, amount_ngn, method, added_by_user_id, created_at').eq('business_id', actor.business.id).in('tab_id', ids).is('voided_at', null).order('created_at', { ascending: true }).limit(2000),
  ]) : [{ data: [] }, { data: [] }];
  // Before migration 052 there is no removed marker on deposits: read them all, as before.
  const payRes = ids.length && (pay as { error?: unknown }).error ? await db.from('tab_payments').select('id, tab_id, amount_ngn, method, added_by_user_id, created_at').eq('business_id', actor.business.id).in('tab_id', ids).order('created_at', { ascending: true }).limit(2000) : pay;
  const items = ((it.data ?? []) as Record<string, unknown>[]), pays = ((payRes.data ?? []) as Record<string, unknown>[]);
  const out: BoardTab[] = tabs.map((t) => {
    const its = items.filter((i) => i.tab_id === t.id).map((i) => ({ id: String(i.id), item: String(i.item), qty: Number(i.qty), amount: Number(i.amount_ngn), section: String(i.section), canRemove: can(actor, 'tab_remove') && canRemoveCharge(actor, { addedBy: (i.added_by_user_id as string | null) ?? null, at: String(i.created_at) }) }));
    const ps = pays.filter((p) => p.tab_id === t.id).map((p) => ({ id: String(p.id), amount: Number(p.amount_ngn), method: String(p.method), canRemove: can(actor, 'tab_remove') && canRemoveCharge(actor, { addedBy: (p.added_by_user_id as string | null) ?? null, at: String(p.created_at) }) }));
    return { id: t.id, label: t.label, guest: t.guest_name, until: t.expected_end, ...billOf(its, ps), items: its, payments: ps };
  });
  let sections: Board['sections'] = null;
  if (can(actor, 'view_section_split')) {
    const [d, m] = await Promise.all([sectionTotals(actor.business.id, 'today'), sectionTotals(actor.business.id, 'month')]);
    sections = { today: d?.rows ?? [], month: m?.rows ?? [] };
  }
  return { tabs: out, canCancel: can(actor, 'tab_cancel'), sections };
}

const NEEDS: Record<AppTabRequest['action'], keyof typeof TAB_ACTION_CAPABILITY> = { board: 'show', open: 'open', charge: 'charge', deposit: 'deposit', name: 'open', phone: 'open', checkout: 'checkout', cancel: 'cancel', remove: 'remove' };

/** "Room 4" typed any way → the one clean name, or a plain message. */
const room = (raw: string): string | null => cleanLabel(raw);

async function perform(actor: Actor, req: AppTabRequest, lbl: string): Promise<Reply | null> {
  switch (req.action) {
    case 'open': return openTab(actor, { label: lbl, guest: req.guest || null, phone: req.phone ? normalisePhone(req.phone) : null, nights: req.nights ?? null, rate: req.rate ?? null, deposit: req.deposit ?? null, method: (req.method ?? null) as TabMethod | null });
    case 'charge': return addCharges(actor, lbl, [{ item: req.item, qty: req.qty, amount: req.amount }]);
    case 'deposit': return addDeposit(actor, lbl, req.amount, (req.method ?? null) as TabMethod | null);
    case 'name': return setGuestName(actor, lbl, req.guest);
    case 'phone': { const p = normalisePhone(req.phone); return p ? setGuestPhone(actor, lbl, p) : null; }
    case 'checkout': return checkoutTab(actor, lbl, req.pay ?? null, req.paid_amount ?? null, 'web_form');
    case 'cancel': return cancelTab(actor, lbl);
    case 'remove': return req.what === 'deposit' ? removeDeposit(actor, lbl, req.item_id ?? null) : removeCharge(actor, lbl, req.item_id ?? null);
    default: return null;
  }
}

export async function tabsForApp(actor: Actor, req: AppTabRequest): Promise<AppTabResult> {
  if (!tabsOn(actor)) return fail('not_on', 'Room bills are not switched on for this account.');
  if (!can(actor, TAB_ACTION_CAPABILITY[NEEDS[req.action]]!)) return fail('not_allowed', req.action === 'cancel' ? 'Only the owner can cancel a room bill.' : 'You can not do that here.');
  if (req.action === 'board') return { ok: true, message: '', board: await boardFor(actor) };

  const lbl = room(req.label);
  if (!lbl) return fail('invalid', 'Which room? Write it like Room 4, Suite A or Table 3.');
  // One tap twice, or a retry after a bad connection, must not add the same charge or deposit twice.
  const once = 'request_id' in req ? req.request_id : null;
  if (once && !(await claimOutbound(actor.business.id, 'app_tab', `${req.action}:${labelKey(lbl)}:${once}`))) return { ok: true, already: true, message: 'Already done ✅', board: await boardFor(actor) };
  try {
    const r = await perform(actor, req, lbl);
    if (!r) { if (once) await releaseOutbound(actor.business.id, 'app_tab', `${req.action}:${labelKey(lbl)}:${once}`); return fail('invalid', 'I could not read that. Please check it and try again.'); }
    return { ok: true, message: r.plainText(), board: await boardFor(actor) };
  } catch (err) {
    console.error('[appTabs]', err);
    if (once && req.action !== 'checkout') await releaseOutbound(actor.business.id, 'app_tab', `${req.action}:${labelKey(lbl)}:${once}`).catch(() => undefined);
    return fail('failed', 'We could not do that. Please check the board and try again.');
  }
}

export async function internalTabs(keyHeader: unknown, wantKey: string | undefined, body: unknown): Promise<{ status: number; body: AppTabResult }> {
  const key = String(keyHeader ?? ''), want = wantKey ?? '';
  if (!want || key.length !== want.length || !timingSafeEqual(Buffer.from(key), Buffer.from(want))) return { status: 401, body: fail('not_allowed', 'no') };
  const parsed = AppTabRequestSchema.safeParse(body);
  if (!parsed.success) return { status: 400, body: fail('invalid', 'Please check what you entered and try again.') };
  const actor = await resolveAppActor(parsed.data.business_id, parsed.data.user_id);
  if (!actor) return { status: 403, body: fail('not_allowed', 'You can not use room bills here.') };
  const r = await tabsForApp(actor, parsed.data);
  return { status: r.ok ? 200 : r.code === 'failed' ? 500 : r.code === 'not_allowed' || r.code === 'not_on' ? 403 : 409, body: r };
}
