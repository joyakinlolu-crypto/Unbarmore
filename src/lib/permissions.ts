/**
 * WHO MAY DO WHAT on WhatsApp. This file is the only place that decides it.
 *
 * Owners keep everything they had. Staff get ONLY what is named in STAFF_ALLOWED (an allowlist, not a denylist):
 * a capability that is not listed, misspelt, or added later is refused to staff until someone deliberately lists it here.
 *
 * The decision is made by application code, before any data is read or changed. Gemini only turns words into an intent; it never grants
 * anything. Every way in is checked: typed commands, buttons, AI intents (and the specific sub-type of an intent), pending states, and the
 * sensitive data functions themselves (defence in depth, in case a new route to them is added).
 */
import type { Actor } from '../db/supabase.js';
import type { BrainResult, QUERY_KINDS } from '../services/geminiBrain.js';
import { reply, type Reply } from '../services/whatsapp.js';

export type QueryKind = (typeof QUERY_KINDS)[number];

/** Everything staff ARE allowed to do (A in the approved policy). */
export const STAFF_ALLOWED: ReadonlySet<string> = new Set([
  'record_sale',               // "sold 2 lace 50k"
  'record_payment',            // a customer pays a debt
  'create_invoice',            // make a quotation / invoice (NOT mark it paid, extend or cancel it)
  'make_receipt',              // only for entries this staff member logged (see receipts.ts)
  'make_flyer',
  'make_video',
  'draft_sales_reply',
  'view_product_price_stock',  // selling price and stock level, never cost or margin
  'view_dead_stock',           // names and stock left of items that are not selling
  'check_transfer_screenshot',
  'undo_own_entry',            // the owner is notified every time
  'use_help',                  // help, menu, greetings, small talk, "I can't do that" answers
  'general_advice',            // free advice with NO business data given to the model
  'check_customer_has_balance', // a yes/no for ONE named customer. Never the amount, never a list.
  'open_staff_app',            // the staff's own page in the web app: record a sale or a customer payment, and see only their own entries
  // Room tabs (only on a shop an admin switched them on for): the front desk runs the day. Cancelling a tab and the section totals stay with the owner.
  'tab_open', 'tab_charge', 'tab_deposit', 'tab_view', 'tab_checkout',
  'tab_remove',                // taking a mistyped CHARGE off a room bill: staff only their own, only for a short time (checked inside), and the owner is told
]);

/** Allowed to staff only while the OWNER has switched the matching setting on for THIS business: expenses and stock purchases, and seeing the names of the shop's customers. */
const STAFF_CONDITIONAL_FLAG = { record_expense: 'staff_can_record_expenses_and_restock', record_restock: 'staff_can_record_expenses_and_restock', view_customer_names: 'staff_can_see_customer_names' } as const;
const STAFF_CONDITIONAL: ReadonlySet<string> = new Set(Object.keys(STAFF_CONDITIONAL_FLAG));

export const ALL_CAPABILITIES = [
  // routine (staff allowed)
  'record_sale', 'record_payment', 'create_invoice', 'make_receipt', 'make_flyer', 'make_video', 'draft_sales_reply', 'view_product_price_stock', 'view_dead_stock', 'check_transfer_screenshot', 'undo_own_entry', 'use_help', 'general_advice', 'check_customer_has_balance', 'open_staff_app',
  // allowed to staff only while the owner switch is on
  'record_expense', 'record_restock', 'view_customer_names',   // view_customer_names: the NAMES only (never spend, phone numbers or debts)
  // owner only: absent from STAFF_ALLOWED, so refused to staff
  'void_entries',  // taking an OLDER saved entry out of the books (REMOVE ENTRY): the owner's decision, never staff
  'change_plan',  // STOP RENEWING: ending the plan's automatic renewal is the owner's decision only
  'manage_bills',  // MY BILLS: setting up, changing, pausing and stopping recurring bills is the owner's decision (the template only; recording a payment follows the expense permission)
  'record_inquiry',  // price inquiries are the owner's own pipeline (names and phone numbers of prospects)
  'export_records',  // the owner's whole record as a file: customer phone numbers, costs and profit, so the owner only
  'backdate_entries',  // putting entries on an earlier day (a catch-up): the owner only, so a staff member cannot move a sale out of the day it happened
  'tab_open', 'tab_charge', 'tab_deposit', 'tab_view', 'tab_checkout', 'tab_remove',     // room tabs: staff allowed (removing a charge: their own, recent ones)
  'tab_cancel', 'view_section_split',                                      // room tabs: owner only (cancelling a bill, and the section totals)
  'view_business_totals', 'view_cost_prices', 'view_profit', 'view_cash', 'view_expenses', 'view_top_products', 'view_top_customers', 'view_debtors', 'chase_debtors', 'set_promise_date', 'record_debts', 'customer_balance', 'view_customers', 'view_lapsed_customers', 'customer_outreach', 'update_customer', 'record_clients', 'view_statement', 'view_day_summary', 'cash_count', 'view_invoices', 'invoice_mark_paid', 'invoice_extend', 'invoice_cancel', 'set_products', 'accept_margin_shield', 'confirm_record_action', 'view_wallet', 'view_subscription', 'buy_credits', 'business_settings', 'manage_staff', 'staff_expense_setting', 'staff_customer_setting', 'open_dashboard', 'request_data_deletion', 'remake_video', 'view_setup_checklist',
] as const;
/** Every capability the bot knows. A typo fails to compile, and the runtime list lets the tests check every route against it. */
export type Capability = (typeof ALL_CAPABILITIES)[number];

/** Can this person do this? Owners: yes. Staff: only the allowlist, and the expenses/restock pair only when the owner switched it on. */
export function can(actor: Pick<Actor, 'isStaff'> & { business?: { staff_can_record_expenses_and_restock?: boolean | null; staff_can_see_customer_names?: boolean | null } }, capability: Capability | (string & {})): boolean {
  if (!actor.isStaff) return true;
  if (STAFF_CONDITIONAL.has(capability)) {
    // Strictly `=== true`: a column that does not exist yet (migration 022 / 051 not run), is null, or could not be read means NO.
    return actor.business?.[STAFF_CONDITIONAL_FLAG[capability as keyof typeof STAFF_CONDITIONAL_FLAG]] === true;
  }
  return STAFF_ALLOWED.has(capability);
}

// ───────────── What each kind of request needs ─────────────

/** A ledger line's type → the capability to record it. */
export const TX_CAPABILITY: Record<string, Capability> = { sale: 'record_sale', debt_repayment: 'record_payment', expense: 'record_expense', restock: 'record_restock' };
export const txCapability = (type: string): Capability | 'unknown_transaction_type' => TX_CAPABILITY[type] ?? 'unknown_transaction_type';

/** QUERY_BUSINESS is not one permission: each question type has its own. Staff get stock_level and dead_stock only (plus a yes/no on ONE customer). */
const QUERY_CAPABILITY: Record<QueryKind, Capability> = {
  profit: 'view_profit', cash_today: 'view_cash', debtors: 'view_debtors', top_products: 'view_top_products', top_customers: 'view_top_customers',
  customers: 'view_customers', lapsed_customers: 'view_lapsed_customers', dead_stock: 'view_dead_stock', expenses_by_category: 'view_expenses',
  stock_level: 'view_product_price_stock',
};
export function queryCapability(q: { kind: string; customer_name?: string | null }): Capability | 'unknown_query' {
  if (q.kind === 'debtors' && q.customer_name?.trim()) return 'check_customer_has_balance'; // "does Femi owe?" → yes/no for staff, full answer for the owner
  return QUERY_CAPABILITY[q.kind as QueryKind] ?? 'unknown_query';
}

type Intent = BrainResult['intent'];
/** Intents whose permission does not depend on a sub-type. LOG_TRANSACTION and QUERY_BUSINESS are decided per line / per question type below. */
const INTENT_CAPABILITY: Partial<Record<Intent, Capability>> = {
  RECORD_DEBTS: 'record_debts', RECORD_INQUIRY: 'record_inquiry', UNCLEAR_FORWARD: 'record_inquiry', SET_PRODUCTS: 'set_products', UPDATE_CUSTOMER: 'update_customer', RECORD_CLIENTS: 'record_clients',
  CUSTOMER_OUTREACH: 'customer_outreach', VERIFY_BANK_ALERT: 'check_transfer_screenshot', DRAFT_SALES_REPLY: 'draft_sales_reply',
  CREATE_VIDEO_SCRIPT: 'make_video', CHASE_DEBTS: 'chase_debtors', CREATE_QUOTE: 'create_invoice', SAVE_LOGO: 'business_settings',
  UNDO_LAST: 'undo_own_entry', CORRECT_LAST: 'use_help', NOT_SUPPORTED: 'use_help', BUSINESS_ADVICE: 'general_advice', ACKNOWLEDGE: 'use_help',
  HELP: 'use_help', OFF_TOPIC: 'use_help',
};
/** TAB is decided per action, like a ledger line is decided per type. An action not listed here is refused to staff. */
export const TAB_ACTION_CAPABILITY: Record<string, Capability> = { open: 'tab_open', charge: 'tab_charge', deposit: 'tab_deposit', show: 'tab_view', checkout: 'tab_checkout', cancel: 'tab_cancel', remove: 'tab_remove' };

/** Everything the router's answer needs permission for. An intent that is not in the table (a new one, a model slip) needs 'unknown_intent', which staff never have. */
export function requiredCapabilities(brain: (Pick<BrainResult, 'intent'> & { transactions?: { type: string }[]; query?: { kind: string; customer_name?: string | null }; tab?: { action?: string } | null }) | null | undefined): (Capability | string)[] {
  if (!brain) return ['unknown_intent'];     // no usable answer from the model: nothing is allowed to run for staff
  if (brain.intent === 'LOG_TRANSACTION') return [...new Set((brain.transactions ?? []).map((t) => txCapability(t.type)))];
  if (brain.intent === 'QUERY_BUSINESS') return [queryCapability(brain.query ?? { kind: 'profit' })];
  if (brain.intent === 'TAB') return [TAB_ACTION_CAPABILITY[brain.tab?.action ?? ''] ?? 'unknown_intent'];
  return [INTENT_CAPABILITY[brain.intent] ?? 'unknown_intent'];
}

/** Buttons: the part of the id before the first ":". An id not listed here needs 'unknown_button', which staff never have (true default-deny). */
const BUTTON_CAPABILITY: Record<string, Capability> = {
  TXC: 'record_sale', TXF: 'record_sale', PRM: 'set_promise_date', HAP: 'customer_outreach', BNAME: 'business_settings', TXX: 'record_sale', TXE: 'record_sale', TXP: 'record_sale', TXV: 'record_sale', TXB: 'record_sale', TXA: 'record_sale', TXD: 'backdate_entries', ROOMS: 'business_settings', TXU: 'undo_own_entry', RCPT: 'make_receipt',
  QRY: 'view_business_totals', HELP: 'use_help', MSK: 'use_help', LOGHOW: 'use_help', VRES: 'make_video', VFIX: 'make_video', VREAL: 'make_video', STF: 'view_subscription', PHOTO: 'make_flyer', INQX: 'record_inquiry', FWD: 'record_inquiry', FBK: 'view_subscription', BTN_DEADSTOCK_PROMO: 'make_video',
  ACTOK: 'confirm_record_action', ACTNO: 'confirm_record_action', ACTUNDO: 'confirm_record_action', VOIDPICK: 'void_entries', VOIDYES: 'void_entries', VOIDNO: 'void_entries', BILLOK: 'manage_bills', BILLNO: 'manage_bills', BILLSKIP: 'manage_bills', BILLLINK: 'manage_bills', BILLUNLINK: 'manage_bills', BILLPAY: 'record_expense', BILLPART: 'record_expense',
  LOGO: 'business_settings', LOGOC: 'business_settings', THEME: 'business_settings', ONB_SKIP: 'business_settings', ONB_NSKIP: 'business_settings', ONB_ASKIP: 'business_settings', ONB_KIND: 'business_settings', ONB_SRC: 'business_settings', REFY: 'business_settings',
  PAIN_OWE: 'business_settings', PAIN_STOCK: 'business_settings', PAIN_FOLLOW: 'business_settings', PAIN_PROFIT: 'business_settings', PAIN_START: 'business_settings',
  TABPM: 'tab_checkout',
  QPAID: 'invoice_mark_paid', QPM: 'invoice_mark_paid', QEXT: 'invoice_extend', QCAN: 'invoice_cancel',
  MSA: 'accept_margin_shield',
  BOOST1: 'view_subscription', BOOST2: 'view_subscription', PLANS: 'view_subscription', PAY: 'view_subscription', STOPREN: 'change_plan', TST: 'view_subscription',
  BUYV1: 'buy_credits', BUYV3: 'buy_credits', PAYOUT: 'view_wallet', WITHDRAW: 'view_wallet', SHARE: 'view_wallet',
  BTN_CHASE_DEBT: 'chase_debtors', MYMONEY: 'view_profit', WINBACK: 'customer_outreach', BTN_EXPORT_PDF: 'view_statement', DASHLINK: 'open_dashboard',
};
export const buttonCapability = (id: string): Capability | 'unknown_button' => BUTTON_CAPABILITY[id.split(':')[0] ?? ''] ?? 'unknown_button';

/** Pending conversation states: what the person is allowed to be in the middle of. Unlisted states are refused to staff. */
const STATE_CAPABILITY: Record<string, Capability> = {
  AWAITING_FLYER_INFO: 'make_flyer', AWAITING_VIDEO_DETAILS: 'make_video', AWAITING_TX_EDIT: 'record_sale', AWAITING_TX_CONFIRM: 'record_sale', AWAITING_BUYER: 'record_sale', AWAITING_DATE: 'backdate_entries',
  AWAITING_PAYOUT_DETAILS: 'view_wallet', AWAITING_FEEDBACK: 'view_subscription', AWAITING_TESTIMONIAL: 'view_subscription', AWAITING_SHEET_LINK: 'business_settings', ONBOARDING_REFERRAL: 'business_settings', ONBOARDING_NAME: 'business_settings', ONBOARDING_KIND: 'business_settings', ONBOARDING_ABOUT: 'business_settings',
};
export const stateCapability = (state: string): Capability | 'unknown_state' | null => (state === 'IDLE' ? null : STATE_CAPABILITY[state] ?? 'unknown_state');

// ───────────── Refusals ─────────────

export const OWNER_ONLY_TEXT = '🔒 That is for the business owner. Please ask the owner.';
export const STAFF_EXPENSE_TEXT = '🔒 Recording expenses and stock purchases needs the owner\'s permission. The owner can allow it by sending *STAFF EXPENSES ON*.';

/** The short, polite refusal. Costs nothing and touches no data. */
export const ownerOnlyText = (capability?: string): string => (capability === 'record_expense' || capability === 'record_restock' ? STAFF_EXPENSE_TEXT : OWNER_ONLY_TEXT);
export const ownerOnlyReply = (actor: Pick<Actor, 'phone'>, capability?: string): Reply => reply(actor.phone).text(ownerOnlyText(capability));

/** For the string-returning data functions (answerQuery): the first capability this actor lacks, or null if all are allowed. */
export const firstDenied = (actor: Parameters<typeof can>[0], caps: (Capability | string)[]): string | null => caps.find((c) => !can(actor, c)) ?? null;

// ───────────── Typed commands: a route cannot run until it has a classification ─────────────

/**
 * One typed command. `capability` is REQUIRED: the type will not compile without it, and at run time a route whose capability is missing,
 * empty or not a string is refused to staff (owners keep their existing access). The handler (`run`) is only ever called by `dispatchCommand`,
 * AFTER the permission check, so a command added without a classification cannot execute for staff by accident.
 *
 * `match` must only look at the text (no database, no side effects). Whatever it returns (truthy) is handed to `run`, and to `capability` when
 * the permission depends on what was typed (an invoice "paid" is not an invoice "cancel").
 */
export interface CommandRoute<C extends { actor: Actor }, M = any> {
  id: string;
  match: (ctx: C) => M | null | false | undefined;
  capability: Capability | ((match: NonNullable<M>, ctx: C) => Capability);
  /** Returning null means "I did not handle it after all": routing continues with the next route, then the AI. */
  run: (ctx: C, match: NonNullable<M>) => Promise<Reply | null> | Reply | null;
}
export const defineRoute = <C extends { actor: Actor }, M>(route: CommandRoute<C, M>): CommandRoute<C, M> => route;

/**
 * Did `match` match? A Promise is truthy, so an `async` match function would claim EVERY message (and would already have started its work before
 * any permission check). A thenable is therefore never a match: it is ignored and reported, and the route table test fails for it.
 */
const matched = (route: { id: string }, m: unknown): boolean => {
  if (m && typeof (m as { then?: unknown }).then === 'function') {
    console.error(`[routes] match() of "${route.id}" returned a Promise. A route's match must be synchronous and only read the text; the route was ignored.`);
    return false;
  }
  return !!m;
};

const capabilityOf = <C extends { actor: Actor }>(route: CommandRoute<C>, m: unknown, ctx: C): string => {
  try {
    const cap = typeof route.capability === 'function' ? route.capability(m as never, ctx) : route.capability;
    return typeof cap === 'string' ? cap : '';
  } catch { return ''; }
};

/** The first route that matches, and what it needs. Runs no handler. Used by the tests and by the startup check. */
export function classifyCommand<C extends { actor: Actor }>(routes: readonly CommandRoute<C>[], ctx: C): { id: string; capability: string } | null {
  for (const r of routes) {
    const m = r.match(ctx);
    if (matched(r, m)) return { id: r.id, capability: capabilityOf(r, m, ctx) };
  }
  return null;
}

/** Match, CHECK PERMISSION, and only then run. An unclassified route (empty capability) is refused to staff. */
export async function dispatchCommand<C extends { actor: Actor }>(routes: readonly CommandRoute<C>[], ctx: C): Promise<Reply | null> {
  for (const r of routes) {
    const m = r.match(ctx);
    if (!matched(r, m)) continue;
    const capability = capabilityOf(r, m, ctx);
    if (!can(ctx.actor, capability)) return ownerOnlyReply(ctx.actor, capability);   // '' (unclassified) is never in STAFF_ALLOWED
    const out = await r.run(ctx, m as never);
    if (out) return out;
  }
  return null;
}

/** Problems with the route table itself: a missing id, a duplicate id, or a fixed capability that is not a real one. Empty = healthy. */
export function routeTableProblems(routes: readonly CommandRoute<any>[]): string[] {
  const known = new Set<string>(ALL_CAPABILITIES);
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const r of routes) {
    if (!r.id) problems.push('a route has no id');
    else if (seen.has(r.id)) problems.push(`duplicate route id "${r.id}"`);
    seen.add(r.id);
    if (typeof r.capability !== 'function' && !known.has(r.capability as string)) problems.push(`route "${r.id}" has no valid capability (${String(r.capability)})`);
  }
  return problems;
}
