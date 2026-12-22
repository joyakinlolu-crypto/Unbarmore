/**
 * Room tabs: open a bill for a guest, add what they order, hold a deposit, and check them out into the normal money books.
 * Charges and deposits are insert-only rows, so two staff members adding at once never overwrite each other. Nothing reaches the books until checkout.
 * Off for every shop until an admin switches it on for one (businesses.tabs_enabled, migration 046).
 */
import { createPendingBatch, db, upsertCustomer, type Actor, type SourceChannel } from '../db/supabase.js';
import { normalisePhone } from '../lib/waLink.js';
import { realBuyerName } from '../lib/placeholderName.js';
import { displayPhone } from '../lib/phone.js';
import { can, ownerOnlyReply } from '../lib/permissions.js';
import { watDateKey } from '../lib/money.js';
import { reply, type Reply } from '../services/whatsapp.js';
import { billLines, billOf, checkoutDrafts, cleanLabel, endDate, itemText, labelKey, money, morningTabLines, sectionOf, type Section, type TabItem, type TabMethod, type TabPayment } from '../lib/tabs.js';
import { notifyOwner } from './staffNotices.js';
import { confirmAndRespond, quotaReply } from './ledger.js';
import { PLANS } from '../config/plans.js';

export const tabsOn = (actor: Pick<Actor, 'business'>): boolean => actor.business.tabs_enabled === true;
const NOT_READY = 'Room tabs need a quick update on my side. Please try again in a little while.';
const NOT_ON = 'Room tabs are not switched on for this account.';
const MAX_ITEMS = 200;

interface TabRow { id: string; business_id: string; label: string; guest_name: string | null; expected_end: string | null; status: 'open' | 'closed' | 'cancelled' }

async function findOpen(businessId: string, label: string): Promise<TabRow | null> {
  const { data } = await db.from('tabs').select('*').eq('business_id', businessId).eq('label_key', labelKey(label)).eq('status', 'open').maybeSingle();
  return (data as TabRow | null) ?? null;
}
async function itemsOf(tabId: string): Promise<TabItem[]> {
  const { data } = await db.from('tab_items').select('*').eq('tab_id', tabId).is('voided_at', null).order('created_at', { ascending: true });
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({ item: String(r.item), qty: Number(r.qty), unit: Number(r.unit_ngn), amount: Number(r.amount_ngn), section: r.section as Section }));
}
/** Deposits still on the bill. A removed deposit (migration 052) does not count. Before that migration is run, the removed marker does not exist, so every deposit counts, as it always did. */
async function paymentsOf(tabId: string): Promise<(TabPayment & { at: string; id: string; addedBy: string | null })[]> {
  let r = await db.from('tab_payments').select('*').eq('tab_id', tabId).is('voided_at', null).order('created_at', { ascending: true });
  if (r.error) r = await db.from('tab_payments').select('*').eq('tab_id', tabId).order('created_at', { ascending: true });
  return ((r.data ?? []) as Record<string, unknown>[]).map((p) => ({ id: String(p.id), amount: Number(p.amount_ngn), method: p.method as TabMethod, at: String(p.created_at), addedBy: (p.added_by_user_id as string | null) ?? null }));
}
const noOpen = (label: string) => reply('').text(`There is no open tab for *${label}*.`, 'Open one: _OPEN ROOM 4 Mr Okon 3 nights 30k a night deposit 50k transfer_');

/** Tell the owner what a staff member did to a tab. Never throws: a failed notice must not break the front desk's work. */
async function tell(actor: Actor, action: string, lines: { description: string; total_amount_ngn: number }[]): Promise<void> {
  if (actor.isStaff) await notifyOwner(actor, action, lines).catch(() => undefined);
}

// ───────────── The guest's number (so a guest can be won back later) ─────────────

/**
 * Keeps the guest's number on their customer record, so WIN BACK can open their chat later. Only ever FILLS AN EMPTY number: it never replaces one that is already
 * saved (a front desk typing a number cannot change what the owner saved), and staff are never shown a stored number. 'noname' = no real guest name to attach it to.
 */
async function saveGuestPhone(actor: Actor, guest: string | null | undefined, phone: string): Promise<'saved' | 'kept' | 'noname'> {
  const name = realBuyerName(guest);
  if (!name) return 'noname';
  const id = await upsertCustomer(actor.business.id, name);
  const { data } = await db.from('customers').select('phone_number').eq('id', id).eq('business_id', actor.business.id).maybeSingle();
  const had = (data as { phone_number?: string | null } | null)?.phone_number ?? null;
  if (had) return had === phone ? 'saved' : 'kept';
  const r = await db.from('customers').update({ phone_number: phone }).eq('id', id).eq('business_id', actor.business.id).is('phone_number', null);
  return r.error ? 'noname' : 'saved';
}
const phoneLine = (r: 'saved' | 'kept' | 'noname' | null, phone: string): string =>
  r === 'saved' ? `📞 Number saved (${displayPhone(phone)}), so you can message this guest later.`
    : r === 'kept' ? '📞 I already have a different number for this guest, so I did not change it.'
      : r === 'noname' ? '📞 I need the guest\'s name to save that number. Send _ROOM 4 NAME Mr Okon_ first, then the number again.' : '';

// ───────────── Open ─────────────

export interface OpenSpec { label: string; guest?: string | null; phone?: string | null; nights?: number | null; rate?: number | null; deposit?: number | null; method?: TabMethod | null }

export async function openTab(actor: Actor, spec: OpenSpec): Promise<Reply> {
  if (!tabsOn(actor)) return reply(actor.phone).text(NOT_ON);
  const label = cleanLabel(spec.label);
  if (!label) return reply(actor.phone).text('Which room? Say it like _OPEN ROOM 4 Mr Okon 3 nights 30k a night deposit 50k transfer_');
  if (await findOpen(actor.business.id, label)) return reply(actor.phone).text(`*${label}* already has an open tab. Send *${label.toUpperCase()}* to see it, or *${label.toUpperCase()} CHECKOUT* to close it.`);
  const nights = spec.nights && spec.nights > 0 ? Math.round(spec.nights) : null;
  const today = watDateKey();
  const ins = await db.from('tabs').insert({
    business_id: actor.business.id, label, label_key: labelKey(label), guest_name: spec.guest?.trim().slice(0, 60) || null,
    expected_end: nights ? endDate(today, nights) : null, opened_by_user_id: actor.user.id,
  }).select('*').single();
  if (ins.error) return reply(actor.phone).text(ins.error.code === '23505' ? `*${label}* was just opened by someone else. Send *${label.toUpperCase()}* to see it.` : NOT_READY);
  const tab = ins.data as TabRow;
  const lines: string[] = [];
  const logged: { description: string; total_amount_ngn: number }[] = [];
  if (nights && spec.rate) {
    const amount = nights * spec.rate;
    const r = await db.from('tab_items').insert({ tab_id: tab.id, business_id: actor.business.id, item: nights === 1 ? '1 night' : `${nights} nights`, qty: nights, unit_ngn: spec.rate, amount_ngn: amount, section: 'Rooms', added_by_user_id: actor.user.id });
    if (!r.error) { lines.push(`${nights} ${nights === 1 ? 'night' : 'nights'} × ${money(spec.rate)} = ${money(amount)} (Rooms)`); logged.push({ description: `${label}: ${nights} night(s)`, total_amount_ngn: amount }); }
  }
  if (spec.deposit) {
    const p = await db.from('tab_payments').insert({ tab_id: tab.id, business_id: actor.business.id, amount_ngn: spec.deposit, method: spec.method ?? 'cash', added_by_user_id: actor.user.id });
    if (!p.error) { lines.push(`Deposit held: ${money(spec.deposit)} (${spec.method ?? 'cash'})`); logged.push({ description: `${label}: deposit held`, total_amount_ngn: spec.deposit }); }
  }
  const phoneResult = spec.phone ? await saveGuestPhone(actor, tab.guest_name, spec.phone).catch(() => null) : null;
  await tell(actor, `opened ${label}${tab.guest_name ? ` for ${tab.guest_name}` : ''}`, logged.length ? logged : [{ description: label, total_amount_ngn: 0 }]);
  const key = label.toUpperCase();
  return reply(actor.phone).text(
    `🛏️ *${label}* is open${tab.guest_name ? ` for *${tab.guest_name}*` : ''}.`, ...lines,
    spec.phone ? phoneLine(phoneResult, spec.phone) : '',
    nights ? `Until ${tab.expected_end}` : '',
    !spec.rate && !nights ? `Add the room charge: _${key} 3 nights 90k_` : '',
    '', `Add food or drinks: _${key} ordered 2 jollof 6k_`, `The bill: _${key}_ · Checkout: _${key} CHECKOUT_`,
  );
}

// ───────────── Charge, deposit, name ─────────────

export interface ChargeLine { item: string; qty: number; amount: number; section?: string | null }

export async function addCharges(actor: Actor, labelRaw: string, lines: ChargeLine[]): Promise<Reply> {
  if (!tabsOn(actor)) return reply(actor.phone).text(NOT_ON);
  const label = cleanLabel(labelRaw);
  if (!label) return reply(actor.phone).text('Which room? Say it like _ROOM 4 ordered 2 jollof 6k_');
  const tab = await findOpen(actor.business.id, label);
  if (!tab) return noOpen(label);
  const existing = await itemsOf(tab.id);
  const good = lines.filter((l) => l.item?.trim() && l.qty > 0 && l.amount >= 0);
  if (!good.length) return reply(actor.phone).text('I could not read that charge. Try: _ROOM 4 ordered 2 jollof 6k_');
  if (existing.length + good.length > MAX_ITEMS) return reply(actor.phone).text(`${label} already has ${existing.length} charges. Please check this guest out first.`);
  const added: TabItem[] = [];
  for (const l of good) {
    const section = sectionOf(l.item, l.section);
    const unit = Math.round((l.amount / l.qty) * 100) / 100;
    const r = await db.from('tab_items').insert({ tab_id: tab.id, business_id: actor.business.id, item: l.item.trim().slice(0, 80), qty: l.qty, unit_ngn: unit, amount_ngn: l.amount, section, added_by_user_id: actor.user.id });
    if (r.error) return reply(actor.phone).text(NOT_READY);
    added.push({ item: l.item.trim().slice(0, 80), qty: l.qty, unit, amount: l.amount, section });
  }
  await tell(actor, `added to ${label}`, added.map((a) => ({ description: `${itemText(a)} (${a.section})`, total_amount_ngn: a.amount })));
  const b = billOf([...existing, ...added], await paymentsOf(tab.id));
  return reply(actor.phone).text(...added.map((a) => `➕ *${label}*: ${itemText(a)} ${money(a.amount)} (${a.section})`), `Charged so far: *${money(b.charged)}*${b.held ? ` · deposit held ${money(b.held)}` : ''}`);
}

export const addCharge = (actor: Actor, labelRaw: string, item: string, qty: number, amount: number, said?: string | null): Promise<Reply> => addCharges(actor, labelRaw, [{ item, qty, amount, section: said }]);

export async function addDeposit(actor: Actor, labelRaw: string, amount: number, method: TabMethod | null): Promise<Reply> {
  if (!tabsOn(actor)) return reply(actor.phone).text(NOT_ON);
  const label = cleanLabel(labelRaw);
  const tab = label ? await findOpen(actor.business.id, label) : null;
  if (!label || !tab) return noOpen(label ?? 'that room');
  const r = await db.from('tab_payments').insert({ tab_id: tab.id, business_id: actor.business.id, amount_ngn: amount, method: method ?? 'cash', added_by_user_id: actor.user.id });
  if (r.error) return reply(actor.phone).text(NOT_READY);
  await tell(actor, `took a deposit on ${label}`, [{ description: `${label}: deposit held (${method ?? 'cash'})`, total_amount_ngn: amount }]);
  const b = billOf(await itemsOf(tab.id), await paymentsOf(tab.id));
  return reply(actor.phone).text(`💰 *${label}*: deposit of ${money(amount)} held (${method ?? 'cash'}).`, `Deposit held in total: ${money(b.held)} · charged so far ${money(b.charged)}`);
}

export async function setGuestName(actor: Actor, labelRaw: string, guest: string): Promise<Reply> {
  if (!tabsOn(actor)) return reply(actor.phone).text(NOT_ON);
  const label = cleanLabel(labelRaw);
  const tab = label ? await findOpen(actor.business.id, label) : null;
  if (!label || !tab) return noOpen(label ?? 'that room');
  const r = await db.from('tabs').update({ guest_name: guest.slice(0, 60) }).eq('id', tab.id).eq('business_id', actor.business.id).eq('status', 'open');
  if (r.error) return reply(actor.phone).text(NOT_READY);
  return reply(actor.phone).text(`✅ *${label}* is now for *${guest}*.`);
}

export async function setGuestPhone(actor: Actor, labelRaw: string, phone: string): Promise<Reply> {
  if (!tabsOn(actor)) return reply(actor.phone).text(NOT_ON);
  const label = cleanLabel(labelRaw);
  const tab = label ? await findOpen(actor.business.id, label) : null;
  if (!label || !tab) return noOpen(label ?? 'that room');
  return reply(actor.phone).text(phoneLine(await saveGuestPhone(actor, tab.guest_name, phone).catch(() => null), phone) || NOT_READY);
}

// ───────────── Show ─────────────

export async function showTab(actor: Actor, labelRaw: string | null): Promise<Reply> {
  if (!tabsOn(actor)) return reply(actor.phone).text(NOT_ON);
  if (!labelRaw) return tabsList(actor);
  const label = cleanLabel(labelRaw);
  const tab = label ? await findOpen(actor.business.id, label) : null;
  if (!label || !tab) return noOpen(label ?? 'that room');
  const [items, pays] = await Promise.all([itemsOf(tab.id), paymentsOf(tab.id)]);
  const key = label.toUpperCase();
  const r = reply(actor.phone).text(...billLines(label, tab.guest_name, items, pays), tab.expected_end ? `Until ${tab.expected_end}` : '', '', `Add: _${key} ordered 2 jollof 6k_ · Checkout: _${key} CHECKOUT_`);
  return r;
}

/** Every open tab, with what is charged and held. Staff see this list too: the front desk needs it, and it holds no sales totals, only the open rooms. */
export async function tabsList(actor: Actor): Promise<Reply> {
  const { data } = await db.from('tabs').select('*').eq('business_id', actor.business.id).eq('status', 'open').order('opened_at', { ascending: true }).limit(60);
  const tabs = (data ?? []) as TabRow[];
  if (!tabs.length) return reply(actor.phone).text('No open tabs right now.', 'Open one: _OPEN ROOM 4 Mr Okon 3 nights 30k a night deposit 50k transfer_');
  const out: string[] = [];
  let charged = 0, held = 0;
  for (const t of tabs) {
    const b = billOf(await itemsOf(t.id), await paymentsOf(t.id));
    charged += b.charged; held += b.held;
    out.push(`• *${t.label}*${t.guest_name ? ` ${t.guest_name}` : ''}: charged ${money(b.charged)}${b.held ? `, deposit ${money(b.held)}` : ''}${t.expected_end ? ` · until ${t.expected_end}` : ''}`);
  }
  return reply(actor.phone).text(`🛏️ *${tabs.length} open ${tabs.length === 1 ? 'tab' : 'tabs'}*`, ...out, '', can(actor, 'view_section_split') ? `Charged so far ${money(charged)} · deposits held ${money(held)}. None of this is in your sales until checkout.` : '');
}

// ───────────── Checkout ─────────────

/** "ROOM 4 CHECKOUT": show the bill and, if money is still owed, ask how it was paid. The tab is not closed until it is answered. */
/** `source`: where the checkout was made, so the sales it creates are labelled right in the Money list (WhatsApp by default, the app when the app asked). */
export async function checkoutTab(actor: Actor, labelRaw: string, pay: TabMethod | 'owes' | null, paidAmount: number | null = null, source: SourceChannel = 'whatsapp_text'): Promise<Reply> {
  if (!tabsOn(actor)) return reply(actor.phone).text(NOT_ON);
  if (!can(actor, 'tab_checkout')) return ownerOnlyReply(actor, 'tab_checkout');
  const label = cleanLabel(labelRaw);
  const tab = label ? await findOpen(actor.business.id, label) : null;
  if (!label || !tab) return noOpen(label ?? 'that room');
  const [items, pays] = await Promise.all([itemsOf(tab.id), paymentsOf(tab.id)]);
  if (!items.length) return reply(actor.phone).text(`*${label}* has no charges yet, so there is nothing to check out.`, `Add the room charge: _${label.toUpperCase()} 3 nights 90k_`);
  const b = billOf(items, pays);
  const bill = billLines(label, tab.guest_name, items, pays);

  // Money is still owed: ask how it is paid now (or whether the guest will pay later). Nothing is saved until this is answered.
  if (b.balance > 0 && pay === null) {
    return reply(actor.phone).text(...bill, '', `How is the *${money(b.balance)}* paid?`, `Pays later? Say _${label.toUpperCase()} CHECKOUT OWES_`)
      .button(`TABPM:${tab.id}:transfer`, '🏦 Transfer').button(`TABPM:${tab.id}:cash`, '💵 Cash').button(`TABPM:${tab.id}:pos`, '💳 POS');
  }
  const owes = b.balance > 0 && pay === 'owes';
  if (owes && !tab.guest_name) return reply(actor.phone).text(`I need the guest's name to record what they owe. Send _${label.toUpperCase()} NAME Mr Okon_ and then _${label.toUpperCase()} CHECKOUT OWES_ again.`);
  const payNow = b.balance > 0 && pay && pay !== 'owes' ? { amount: paidAmount && paidAmount > 0 && paidAmount <= b.balance ? paidAmount : b.balance, method: pay } : null;
  if (payNow && !tab.guest_name && payNow.amount < b.balance) return reply(actor.phone).text(`I need the guest's name to record what they still owe. Send _${label.toUpperCase()} NAME Mr Okon_ first.`);

  const cap = PLANS[actor.business.subscription_tier].tx_logged_this_month;
  if (cap >= 0 && actor.business.tx_logged_this_month >= cap) return quotaReply(actor, 'tx_logged_this_month');

  // Claim it first: two phones (or two taps) can never close the same tab, or record its sales twice.
  const claim = await db.from('tabs').update({ status: 'closed', closed_at: new Date().toISOString(), closed_by_user_id: actor.user.id })
    .eq('id', tab.id).eq('business_id', actor.business.id).eq('status', 'open').select('id').maybeSingle();
  if (claim.error) return reply(actor.phone).text(NOT_READY);
  if (!claim.data) return reply(actor.phone).text(`*${label}* was already checked out ✅`);
  try {
    const drafts = checkoutDrafts({ label, tabId: tab.id, guest: tab.guest_name, items, deposits: pays, payNow });
    const { batchId } = await createPendingBatch(actor, source, drafts);
    await db.from('tabs').update({ checkout_batch_id: batchId }).eq('id', tab.id);
    const r = await confirmAndRespond(actor, batchId);
    const still = owes ? b.balance : payNow ? b.balance - payNow.amount : 0;
    return r.text('', ...billLines(label, tab.guest_name, items, pays).slice(0, 1),
      `✅ *${label} checked out.* ${money(b.charged)} is now in your sales, by section.`,
      b.refund > 0 ? `💰 Hand back *${money(b.refund)}* of the deposit to the guest. I have not recorded that: it is money you hold for them.` : '',
      still > 0 ? `*${tab.guest_name}* still owes ${money(still)}. Say *ASK FOR MONEY* for a reminder to send.` : '');
  } catch (err) {
    await db.from('tabs').update({ status: 'open', closed_at: null, closed_by_user_id: null, checkout_batch_id: null }).eq('id', tab.id).eq('business_id', actor.business.id);
    throw err;
  }
}

// ───────────── Remove a mistyped charge ─────────────

/** How long a staff member can take their OWN charge back off. After that it is the owner's call (so a sale cannot be quietly removed from a bill later). */
export const STAFF_REMOVE_MINUTES = 30;
export interface ChargeRow { id: string; item: string; qty: number; amount: number; section: string; addedBy: string | null; at: string }
export async function chargeRows(tabId: string): Promise<ChargeRow[]> {
  const { data } = await db.from('tab_items').select('*').eq('tab_id', tabId).is('voided_at', null).order('created_at', { ascending: true });
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({ id: String(r.id), item: String(r.item), qty: Number(r.qty), amount: Number(r.amount_ngn), section: String(r.section), addedBy: (r.added_by_user_id as string | null) ?? null, at: String(r.created_at) }));
}
/** May this person take this charge off? The owner: any charge. Staff: only one they added themselves, in the last 30 minutes. */
export function canRemoveCharge(actor: Pick<Actor, 'isStaff' | 'user'>, c: Pick<ChargeRow, 'addedBy' | 'at'>, now = Date.now()): boolean {
  if (!actor.isStaff) return true;
  return c.addedBy !== null && c.addedBy === actor.user.id && now - Date.parse(c.at) <= STAFF_REMOVE_MINUTES * 60_000;
}

/** "ROOM 4 REMOVE LAST" (or the ✕ in the app, naming the charge). Nothing is deleted: the charge is marked removed, so a double tap removes it once and the bill never loses its history. */
export async function removeCharge(actor: Actor, labelRaw: string, chargeId: string | null = null): Promise<Reply> {
  if (!tabsOn(actor)) return reply(actor.phone).text(NOT_ON);
  if (!can(actor, 'tab_remove')) return ownerOnlyReply(actor, 'tab_remove');
  const label = cleanLabel(labelRaw);
  const tab = label ? await findOpen(actor.business.id, label) : null;
  if (!label || !tab) return noOpen(label ?? 'that room');
  const all = await chargeRows(tab.id);
  const target = chargeId ? all.find((c) => c.id === chargeId) : all[all.length - 1];
  if (!target) return reply(actor.phone).text(chargeId ? `That charge is not on *${label}* any more (it may already be removed).` : `*${label}* has no charges to remove.`);
  if (!canRemoveCharge(actor, target)) return reply(actor.phone).text(`Only the owner can remove that charge${actor.isStaff ? `: you can take off your own charges within ${STAFF_REMOVE_MINUTES} minutes` : ''}. Please ask the owner.`);
  const done = await db.from('tab_items').update({ voided_at: new Date().toISOString() }).eq('id', target.id).eq('tab_id', tab.id).eq('business_id', actor.business.id).is('voided_at', null).select('id').maybeSingle();
  if (done.error) return reply(actor.phone).text(NOT_READY);
  if (!done.data) return reply(actor.phone).text(`That charge was already removed from *${label}* ✅`);
  await tell(actor, `removed a charge from ${label}`, [{ description: `${itemText({ item: target.item, qty: target.qty })} (${target.section}), removed from ${label}`, total_amount_ngn: target.amount }]);
  const b = billOf(all.filter((c) => c.id !== target.id), await paymentsOf(tab.id));
  return reply(actor.phone).text(`↩️ *${label}*: removed ${itemText({ item: target.item, qty: target.qty })} ${money(target.amount)} (${target.section}).`, `Charged so far: *${money(b.charged)}*${b.held ? ` · deposit held ${money(b.held)}` : ''}`);
}

/** "ROOM 4 REMOVE DEPOSIT" (or the ✕ on a deposit in the app). Same rules as a charge: the owner any deposit, a staff member only their own for 30 minutes, and the owner is told. Marked removed, never deleted. */
export async function removeDeposit(actor: Actor, labelRaw: string, depositId: string | null = null): Promise<Reply> {
  if (!tabsOn(actor)) return reply(actor.phone).text(NOT_ON);
  if (!can(actor, 'tab_remove')) return ownerOnlyReply(actor, 'tab_remove');
  const label = cleanLabel(labelRaw);
  const tab = label ? await findOpen(actor.business.id, label) : null;
  if (!label || !tab) return noOpen(label ?? 'that room');
  const all = await paymentsOf(tab.id);
  const target = depositId ? all.find((p) => p.id === depositId) : all[all.length - 1];
  if (!target) return reply(actor.phone).text(depositId ? `That deposit is not on *${label}* any more (it may already be removed).` : `*${label}* has no deposit to remove.`);
  if (!canRemoveCharge(actor, { addedBy: target.addedBy, at: target.at })) return reply(actor.phone).text(`Only the owner can remove that deposit${actor.isStaff ? `: you can take off your own within ${STAFF_REMOVE_MINUTES} minutes` : ''}. Please ask the owner.`);
  const done = await db.from('tab_payments').update({ voided_at: new Date().toISOString() }).eq('id', target.id).eq('tab_id', tab.id).eq('business_id', actor.business.id).is('voided_at', null).select('id').maybeSingle();
  if (done.error) return reply(actor.phone).text(NOT_READY);       // migration 052 not run yet
  if (!done.data) return reply(actor.phone).text(`That deposit was already removed from *${label}* ✅`);
  await tell(actor, `removed a deposit from ${label}`, [{ description: `${label}: deposit of ${money(target.amount)} (${target.method}) removed`, total_amount_ngn: target.amount }]);
  const b = billOf(await itemsOf(tab.id), all.filter((p) => p.id !== target.id));
  return reply(actor.phone).text(`↩️ *${label}*: deposit of ${money(target.amount)} (${target.method}) removed.`, `Deposit held now: ${money(b.held)} · charged so far ${money(b.charged)}`);
}

// ───────────── Cancel (owner only) ─────────────

export async function cancelTab(actor: Actor, labelRaw: string): Promise<Reply> {
  if (!tabsOn(actor)) return reply(actor.phone).text(NOT_ON);
  if (!can(actor, 'tab_cancel')) return ownerOnlyReply(actor, 'tab_cancel');
  const label = cleanLabel(labelRaw);
  const tab = label ? await findOpen(actor.business.id, label) : null;
  if (!label || !tab) return noOpen(label ?? 'that room');
  const held = billOf([], await paymentsOf(tab.id)).held;
  const r = await db.from('tabs').update({ status: 'cancelled', closed_at: new Date().toISOString(), closed_by_user_id: actor.user.id }).eq('id', tab.id).eq('business_id', actor.business.id).eq('status', 'open');
  if (r.error) return reply(actor.phone).text(NOT_READY);
  return reply(actor.phone).text(`✖ *${label}* cancelled. Nothing was recorded in your sales.`, held > 0 ? `A deposit of ${money(held)} was held for this guest. Returning it, or keeping it, is your decision: I have recorded neither.` : '');
}

// ───────────── The section split (owner) ─────────────

export type SectionPeriod = 'today' | 'yesterday' | 'week' | 'month';
const DAY = 86_400_000;
function windowOf(p: SectionPeriod, now = new Date()): { from: Date; to: Date; label: string } {
  const lagos = (d: Date) => new Date(`${watDateKey(d)}T00:00:00+01:00`);
  const start = lagos(now);
  if (p === 'today') return { from: start, to: new Date(start.getTime() + DAY), label: 'today' };
  if (p === 'yesterday') return { from: new Date(start.getTime() - DAY), to: start, label: 'yesterday' };
  if (p === 'week') return { from: new Date(start.getTime() - 6 * DAY), to: new Date(start.getTime() + DAY), label: 'the last 7 days' };
  const first = new Date(`${watDateKey(now).slice(0, 8)}01T00:00:00+01:00`);
  return { from: first, to: new Date(start.getTime() + DAY), label: 'this month' };
}

/** Money by section for a period, from the confirmed entries made at checkout (the numbers behind SECTIONS). The caller must already have checked `view_section_split`. */
export async function sectionTotals(businessId: string, period: SectionPeriod): Promise<{ label: string; rows: { s: Section; sold: number; got: number }[] } | null> {
  const w = windowOf(period);
  const { data, error } = await db.from('transactions').select('section, total_amount_ngn, amount_paid_ngn').eq('business_id', businessId).eq('status', 'confirmed').eq('tx_type', 'sale')
    .gte('transaction_date', w.from.toISOString()).lt('transaction_date', w.to.toISOString()).not('section', 'is', null).limit(5000);
  if (error) return null;
  const by = new Map<string, { sold: number; got: number }>();
  for (const r of (data ?? []) as { section: string; total_amount_ngn: string | number; amount_paid_ngn: string | number }[]) {
    const x = by.get(r.section) ?? { sold: 0, got: 0 };
    x.sold += Number(r.total_amount_ngn); x.got += Number(r.amount_paid_ngn); by.set(r.section, x);
  }
  return { label: w.label, rows: (['Rooms', 'Food', 'Bar', 'Other'] as const).filter((s) => by.has(s)).map((s) => ({ s, ...by.get(s)! })) };
}

/** Money by section for a period. Owner only: it is the business's own sales. */
export async function sectionsReply(actor: Actor, period: SectionPeriod = 'today'): Promise<Reply> {
  if (!can(actor, 'view_section_split')) return ownerOnlyReply(actor, 'view_section_split');
  const t = await sectionTotals(actor.business.id, period);
  if (!t) return reply(actor.phone).text(NOT_READY);
  const w = { label: t.label }, rows = t.rows;
  if (!rows.length) return reply(actor.phone).text(`No checked-out tabs ${w.label}.`, 'Sections fill in when a guest is checked out: _ROOM 4 CHECKOUT_');
  const sold = rows.reduce((a, r) => a + r.sold, 0), got = rows.reduce((a, r) => a + r.got, 0);
  return reply(actor.phone).text(`📊 *Money by section, ${w.label}*`, ...rows.map((r) => `• ${r.s}: sold ${money(r.sold)} · received ${money(r.got)}`), `*Total: sold ${money(sold)} · received ${money(got)}*`, '', 'Day, week or month: _SECTIONS WEEK_ · _SECTIONS MONTH_');
}


/** The checkout buttons carry the tab's id (the room may be reused tomorrow): find the open tab and carry on with the method that was tapped. */
export async function checkoutById(actor: Actor, tabId: string, method: string | undefined): Promise<Reply> {
  if (!['cash', 'transfer', 'pos'].includes(method ?? '')) return reply(actor.phone).text('Please tap how the guest paid.');
  const { data } = await db.from('tabs').select('*').eq('id', tabId).eq('business_id', actor.business.id).maybeSingle();
  const tab = data as TabRow | null;
  if (!tab) return reply(actor.phone).text('I can not find that room bill any more.');
  if (tab.status !== 'open') return reply(actor.phone).text(`*${tab.label}* was already handled ✅`);
  return checkoutTab(actor, tab.label, method as TabMethod);
}

/** One typed command → the right action. The permission was already checked for this kind of command. */
export async function runTabCommand(actor: Actor, c: import('../lib/tabs.js').TabCommand): Promise<Reply> {
  switch (c.kind) {
    case 'open': return openTab(actor, c);
    case 'charge': return addCharges(actor, c.label, [{ item: c.item, qty: c.qty, amount: c.amount }]);
    case 'deposit': return addDeposit(actor, c.label, c.amount, c.method);
    case 'name': return setGuestName(actor, c.label, c.guest);
    case 'phone': return setGuestPhone(actor, c.label, c.phone);
    case 'show': return showTab(actor, c.label);
    case 'checkout': return checkoutTab(actor, c.label, c.pay);
    case 'cancel': return cancelTab(actor, c.label);
    case 'remove': return c.what === 'deposit' ? removeDeposit(actor, c.label) : removeCharge(actor, c.label);
  }
}

/** The same actions, when the owner or front desk SAYS them in a voice note (the router has turned the words into a structured request). */
export interface BrainTab {
  action: 'open' | 'charge' | 'deposit' | 'show' | 'checkout' | 'cancel'; room?: string; guest_name?: string; guest_phone?: string; nights?: number; rate_ngn?: number; amount_ngn?: number;
  payment_method?: 'cash' | 'transfer' | 'pos' | 'owes'; items?: { item_name: string; quantity: number; total_ngn: number; section?: string }[];
}
/** The answer schema carries no limits (the AI service refuses a schema with many), so every limit is checked HERE, on the answer, before anything is used. */
const whole = (n: unknown): number | null => (typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 500_000_000 ? Math.round(n) : null);
const text = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);

export async function tabFromBrain(actor: Actor, raw: BrainTab | undefined, clarification?: string | null): Promise<Reply> {
  if (!tabsOn(actor)) return reply(actor.phone).text(NOT_ON);
  if (!raw) return reply(actor.phone).text(clarification ?? 'Tell me the room and what happened, like: _Room 4 ordered 2 jollof 6k_');
  const t = { ...raw, room: text(raw.room, 24) };
  if (t.action === 'show' && !t.room) return tabsList(actor);
  if (!t.room) return reply(actor.phone).text(clarification ?? 'Which room? Say it like _Room 4_.');
  const method = t.payment_method && t.payment_method !== 'owes' ? t.payment_method : null;
  switch (t.action) {
    case 'open': {
      const nights = whole(t.nights);
      return openTab(actor, { label: t.room, guest: text(t.guest_name, 60), phone: normalisePhone(text(t.guest_phone, 30) ?? ''), nights: nights && nights >= 1 && nights <= 60 ? nights : null, rate: whole(t.rate_ngn) || null, deposit: whole(t.amount_ngn) || null, method });
    }
    case 'charge': {
      const lines = (Array.isArray(t.items) ? t.items : []).slice(0, 20).map((i) => ({ item: text(i?.item_name, 80) ?? '', qty: typeof i?.quantity === 'number' && i.quantity > 0 && i.quantity <= 1000 ? i.quantity : 0, amount: whole(i?.total_ngn) ?? -1, section: text(i?.section, 12) }));
      return addCharges(actor, t.room, lines);
    }
    case 'deposit': { const amount = whole(t.amount_ngn); return amount ? addDeposit(actor, t.room, amount, method) : reply(actor.phone).text(clarification ?? 'How much was the deposit?'); }
    case 'show': return showTab(actor, t.room);
    case 'checkout': return checkoutTab(actor, t.room, t.payment_method ?? null);
    case 'cancel': return cancelTab(actor, t.room);
    default: return reply(actor.phone).text(clarification ?? 'Tell me the room and what happened, like: _Room 4 ordered 2 jollof 6k_');
  }
}

/** The owner's morning lines about open rooms (empty for a shop without tabs, or with none open). Never throws: the morning note must still go out. */
export async function tabsMorningLines(biz: { id: string; tabs_enabled?: boolean | null }): Promise<string[]> {
  if (biz.tabs_enabled !== true) return [];
  try {
    const { data } = await db.from('tabs').select('*').eq('business_id', biz.id).eq('status', 'open').order('opened_at', { ascending: true }).limit(60);
    const facts = [];
    for (const t of (data ?? []) as TabRow[]) facts.push({ label: t.label, guest: t.guest_name, expectedEnd: t.expected_end, charged: billOf(await itemsOf(t.id), []).charged });
    return morningTabLines(facts, watDateKey());
  } catch { return []; }
}
