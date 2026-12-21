/**
 * Room tabs: the rules, with no database. A tab is one running bill per guest ("Room 4"): a deposit is held, charges are added as they happen, and at checkout the tab
 * becomes ordinary ledger entries. Everything here is pure (text in, facts out), so it is tested without a database.
 */
import type { PayMethod, TxnDraft } from '../db/supabase.js';
import { normalisePhone } from './waLink.js';

export const SECTIONS = ['Rooms', 'Food', 'Bar', 'Other'] as const;
export type Section = (typeof SECTIONS)[number];
export const isSection = (s: unknown): s is Section => (SECTIONS as readonly string[]).includes(String(s));

export type TabMethod = 'cash' | 'transfer' | 'pos';

// ───────────── Names ─────────────

const KINDS = 'room|suite|table|chalet|apartment|flat';
/** "room 4", "Room 12B", "Suite A", "TABLE 3": a kind word and a short number or letter (a single letter only A to H, so ordinary words are not mistaken for a room). */
const LABEL = `(${KINDS})\\s*#?\\s*(\\d{1,3}[a-z]?|[a-h])`;

/** A single letter is a room only after suite, chalet, apartment or flat ("Suite A"). "room a" or "table a" is just words ("room a couple of beers"). */
const validKindToken = (kind: string, token: string): boolean => !(/^[a-h]$/i.test(token) && /^(room|table)$/i.test(kind));

/** "room 4" → "Room 4". null if it does not look like a room or table. */
export function cleanLabel(raw: string | null | undefined): string | null {
  const m = new RegExp(`^\\s*${LABEL}\\s*$`, 'i').exec(String(raw ?? ''));
  if (!m || !validKindToken(m[1]!, m[2]!)) return null;
  return `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1).toLowerCase()} ${m[2]!.toUpperCase()}`;
}
/** The same room however it is typed: "Room 4", "room4", "ROOM  4". */
export const labelKey = (label: string): string => label.toLowerCase().replace(/[^a-z0-9]/g, '');

// ───────────── Sections ─────────────

const BAR = /\b(beer|star|heineken|guinness|malt|maltina|wine|whisky|whiskey|vodka|gin|drink|drinks|soft drink|coke|fanta|sprite|water|juice|cocktail|champagne|bar|hennessy|smirnoff|stout|gulder|trophy|legend|zobo|chapman|palmwine|palm wine|cognac|brandy)\b/i;
const FOOD = /\b(rice|jollof|fried|soup|swallow|eba|amala|pounded|yam|egusi|okro|suya|chicken|fish|meat|pepper soup|breakfast|lunch|dinner|food|pizza|burger|noodles|egg|eggs|bread|tea|coffee|snack|salad|spaghetti|pasta|beans|plantain|dodo|moi moi|akara|stew|shawarma|sandwich|fruit)\b/i;
const ROOMS = /\b(night|nights|room|lodging|lodge|stay|suite|check ?in|late check ?out|early check ?in|extra bed|extension)\b/i;

/** Which part of the business earned it. The words decide; the owner can always name it ("... bar"). Anything else is Other. */
export function sectionOf(item: string, said?: string | null): Section {
  if (said) {
    const s = SECTIONS.find((x) => x.toLowerCase() === said.trim().toLowerCase());
    if (s) return s;
  }
  if (ROOMS.test(item)) return 'Rooms';
  if (BAR.test(item)) return 'Bar';     // before food: "bottled water" and "malt" are drinks
  if (FOOD.test(item)) return 'Food';
  return 'Other';
}

// ───────────── Money ─────────────

/** "6k" → 6000, "1.5k" → 1500, "6,000" → 6000, "2m" → 2000000. null if it is not a plain amount. */
export function amountOf(raw: string | null | undefined): number | null {
  const m = /^\s*(\d[\d,]*(?:\.\d+)?)\s*([km])?\s*$/i.exec(String(raw ?? ''));
  if (!m) return null;
  const n = Number(m[1]!.replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  const v = Math.round(n * (m[2] ? (m[2].toLowerCase() === 'k' ? 1_000 : 1_000_000) : 1));
  return v > 0 && v <= 500_000_000 ? v : null;
}

export interface TabItem { item: string; qty: number; unit: number; amount: number; section: Section }
export interface TabPayment { amount: number; method: TabMethod }

/** What the guest has been charged, what is held, what is still to pay, and what is to be handed back if the deposit was more than the bill. */
export function billOf(items: Pick<TabItem, 'amount'>[], payments: Pick<TabPayment, 'amount'>[]): { charged: number; held: number; balance: number; refund: number } {
  const charged = items.reduce((a, i) => a + i.amount, 0);
  const held = payments.reduce((a, p) => a + p.amount, 0);
  return { charged, held, balance: Math.max(0, charged - held), refund: Math.max(0, held - charged) };
}

/** The day a stay ends, from the day it started and the nights. `start` is a Lagos date key (YYYY-MM-DD). */
export function endDate(start: string, nights: number): string {
  const d = new Date(`${start}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Math.max(0, Math.min(365, Math.round(nights))));
  return d.toISOString().slice(0, 10);
}

// ───────────── Typed commands ─────────────

export type TabCommand =
  | { kind: 'open'; label: string; guest: string | null; phone: string | null; nights: number | null; rate: number | null; deposit: number | null; method: TabMethod | null }
  | { kind: 'charge'; label: string; item: string; qty: number; amount: number }
  | { kind: 'deposit'; label: string; amount: number; method: TabMethod | null }
  | { kind: 'name'; label: string; guest: string }
  | { kind: 'phone'; label: string; phone: string }
  | { kind: 'show'; label: string | null }
  | { kind: 'checkout'; label: string; pay: TabMethod | 'owes' | null }
  | { kind: 'cancel'; label: string }
  | { kind: 'remove'; label: string; what: 'charge' | 'deposit' };

const RESERVED = /^(check ?out|checkout|check ?in|cancel|bill|show|close|open|deposit|name|total|paid|owes?|void|remove|phone|number|mobile)\b/i;   // a charge never STARTS with a command word: a mistyped command is not a charge
const METHOD = '(cash|transfer|pos)';
const AMT = '(\\d[\\d,]*(?:\\.\\d+)?\\s*[km]?)';
const method = (s: string | undefined | null): TabMethod | null => (s ? (s.toLowerCase() as TabMethod) : null);

/** The guest's name from what is left of an "open" message once the numbers and words are taken out. Never a number, never empty. */
function guestFrom(rest: string): string | null {
  const cleaned = rest.replace(/[,;:]/g, ' ').replace(/\b(for|guest|mr|mrs|miss|ms)\b\.?/gi, (w) => (/^(mr|mrs|miss|ms)$/i.test(w.replace('.', '')) ? w : ' '))
    .replace(/\s{2,}/g, ' ').trim();
  if (cleaned.length < 2 || /^\d/.test(cleaned) || !/[a-z]/i.test(cleaned)) return null;
  return cleaned.slice(0, 60);
}

/** Open: "OPEN ROOM 4 MR OKON 3 NIGHTS 30K A NIGHT DEPOSIT 50K TRANSFER" (also CHECK IN ROOM 4 …). Anything we cannot read is left out and asked for. */
/** A Nigerian mobile number in a sentence ("0803 123 4567", "+234 803 123 4567"). Never part of an amount: it must start like a phone number and have the right number of digits. */
const PHONE = /(?<![\d.,])(?:\+?234|0)[\s-]?[789][01]\d(?:[\s-]?\d){7}(?!\d)/;

function parseOpen(label: string, restRaw: string): TabCommand {
  let rest = ` ${restRaw} `;
  let deposit: number | null = null, m: RegExpExecArray | null;
  let phone: string | null = null;
  if ((m = PHONE.exec(rest))) { phone = normalisePhone(m[0]); rest = rest.replace(m[0], ' '); }
  if ((m = new RegExp(`\\bdeposit(?:ed)?\\s*(?:of\\s*)?${AMT}`, 'i').exec(rest))) { deposit = amountOf(m[1]); rest = rest.replace(m[0], ' '); }
  let pay: TabMethod | null = null;
  if ((m = new RegExp(`\\b${METHOD}\\b`, 'i').exec(rest))) { pay = method(m[1]); rest = rest.replace(m[0], ' '); }
  let rate: number | null = null;
  if ((m = new RegExp(`(?:at|@)?\\s*${AMT}\\s*(?:a|per|each|every|/)\\s*night\\b`, 'i').exec(rest))) { rate = amountOf(m[1]); rest = rest.replace(m[0], ' '); }
  let nights: number | null = null;
  if ((m = /\b(\d{1,2})\s*nights?\b/i.exec(rest))) { nights = Number(m[1]); rest = rest.replace(m[0], ' '); }
  if (nights !== null && (nights < 1 || nights > 60)) nights = null;
  return { kind: 'open', label, guest: guestFrom(rest), phone, nights, rate, deposit, method: pay };
}

/** A charge: "ROOM 4 ORDERED 2 JOLLOF 6K" · "ROOM 4 BEER 1500 EACH 3" is not understood on purpose: "[qty] item amount [each]" only. */
function parseCharge(label: string, rest: string): TabCommand | null {
  const m = new RegExp(`^(?:(\\d+(?:\\.\\d+)?)\\s*(?:x|×)?\\s+)?(.+?)\\s+${AMT}(\\s+each)?$`, 'i').exec(rest.trim());
  if (!m) return null;
  const qty = m[1] ? Number(m[1]) : 1;
  const item = m[2]!.replace(/^(of|for)\s+/i, '').trim();
  const money = amountOf(m[3]);
  if (!(qty > 0 && qty <= 1000) || !money || item.length < 2 || item.length > 80 || RESERVED.test(item) || /^\d+$/.test(item)) return null;
  return { kind: 'charge', label, item, qty, amount: m[4] ? Math.round(money * qty) : money };
}

export function parseTabCommand(textRaw: string): TabCommand | null {
  const t = String(textRaw ?? '').trim().replace(/[.!]+$/g, '').replace(/\s{2,}/g, ' ');
  if (!t || t.length > 200) return null;
  if (/^(tabs|open tabs|room tabs|room bills|open bills)$/i.test(t)) return { kind: 'show', label: null };

  const lead = new RegExp(`^(?:(open|new|check ?in|checkin)\\s+(?:tab\\s+)?)?${LABEL}\\b\\s*(.*)$`, 'i').exec(t);
  const tail = new RegExp(`^(check ?out|checkout|cancel|bill|close)\\s+${LABEL}\\s*(?:\\s+${'(cash|transfer|pos|owes?|credit)'})?$`, 'i').exec(t);
  if (tail) {
    const label = cleanLabel(`${tail[2]} ${tail[3]}`);
    if (!label) return null;
    const w = tail[1]!.toLowerCase().replace(/\s/g, '');
    if (w === 'cancel') return tail[4] ? null : { kind: 'cancel', label };
    if (w === 'bill') return tail[4] ? null : { kind: 'show', label };
    const p = tail[4]?.toLowerCase();
    return { kind: 'checkout', label, pay: p ? (p === 'owe' || p === 'owes' || p === 'credit' ? 'owes' : (p as TabMethod)) : null };
  }
  if (!lead) return null;
  const label = cleanLabel(`${lead[2]} ${lead[3]}`);
  if (!label) return null;
  const rest = (lead[4] ?? '').trim();
  if (lead[1]) return parseOpen(label, rest);              // OPEN / NEW / CHECK IN
  if (!rest) return { kind: 'show', label };               // ROOM 4

  let m: RegExpExecArray | null;
  if ((m = /^(?:check ?out|checkout)(?:\s+(cash|transfer|pos|owes?|credit))?$/i.exec(rest))) {
    const p = m[1]?.toLowerCase();
    return { kind: 'checkout', label, pay: p ? (p === 'owe' || p === 'owes' || p === 'credit' ? 'owes' : (p as TabMethod)) : null };
  }
  if (/^(?:check ?in)\b/i.test(rest)) return parseOpen(label, rest.replace(/^check ?in\s*/i, ''));
  if (/^bill$/i.test(rest)) return { kind: 'show', label };
  if (/^cancel$/i.test(rest)) return { kind: 'cancel', label };
  if (/^(?:remove|delete|undo)(?:\s+(?:last|that|it|last charge|the last charge))?$/i.test(rest)) return { kind: 'remove', label, what: 'charge' };      // ROOM 4 REMOVE LAST: the newest charge came out (a mistyped amount)
  if (/^(?:remove|delete|undo)\s+(?:the\s+)?(?:last\s+)?deposit$/i.test(rest)) return { kind: 'remove', label, what: 'deposit' };           // ROOM 4 REMOVE DEPOSIT: the newest deposit came out
  if ((m = new RegExp(`^deposit\\s*(?:of\\s*)?${AMT}(?:\\s+${METHOD})?$`, 'i').exec(rest))) { const a = amountOf(m[1]); return a ? { kind: 'deposit', label, amount: a, method: method(m[2]) } : null; }
  if ((m = /^name\s+(.{2,60})$/i.exec(rest))) { const g = guestFrom(m[1]!); return g ? { kind: 'name', label, guest: g } : null; }
  if ((m = /^(?:phone|number|mobile)\s+(.{10,20})$/i.exec(rest))) { const p = PHONE.test(m[1]!) ? normalisePhone(m[1]!) : null; return p ? { kind: 'phone', label, phone: p } : null; }
  const charge = rest.replace(/^(?:ordered|order|orders|add|added|charge|took|take|has|had|wants|:|-)\s*/i, '');
  return parseCharge(label, charge);
}

// ───────────── Checkout ─────────────

export interface CheckoutInput {
  label: string; tabId: string; guest: string | null;
  items: TabItem[]; deposits: TabPayment[];
  /** What the guest pays at the desk now, if anything. */
  payNow: { amount: number; method: TabMethod } | null;
}

/**
 * The tab becomes ordinary ledger entries: one sale per charge, in the order they were added. What was received (the deposit and anything paid now) is spread over them
 * in that order; what is left is the guest's debt. A deposit larger than the bill never makes a negative entry: the extra is returned to the guest, and the reply says so.
 */
export function checkoutDrafts(c: CheckoutInput): TxnDraft[] {
  let left = c.deposits.reduce((a, p) => a + p.amount, 0) + (c.payNow?.amount ?? 0);
  const lastMethod: TabMethod | null = c.payNow?.method ?? c.deposits[c.deposits.length - 1]?.method ?? null;
  return c.items.map((i) => {
    const paid = Math.min(i.amount, left); left -= paid;
    return {
      tx_type: 'sale', description: `${i.item} (${c.label})`, category: 'Sales', quantity: i.qty, unit_price_ngn: i.unit, total_amount_ngn: i.amount,
      amount_paid_ngn: paid, payment_method: (paid > 0 ? lastMethod ?? 'cash' : 'credit') as PayMethod, item_name: null, customer_name: c.guest,
      section: i.section, tab_id: c.tabId, tab_label: c.label,
    };
  });
}

// ───────────── Words ─────────────

const naira = (n: number) => `₦${Math.round(n).toLocaleString('en-NG')}`;
export const money = naira;

/** "2 × jollof" / "3 nights". */
export const itemText = (i: Pick<TabItem, 'item' | 'qty'>): string => (i.qty === 1 ? i.item : `${i.qty} × ${i.item}`);

/** The bill, as the front desk reads it. Staff see the figures of ONE room at a time, never the totals of the business. */
export function billLines(label: string, guest: string | null, items: TabItem[], payments: TabPayment[]): string[] {
  const b = billOf(items, payments);
  return [
    `🛏️ *${label}*${guest ? ` · ${guest}` : ''}`,
    ...(items.length ? items.map((i) => `• ${itemText(i)}: ${naira(i.amount)} (${i.section})`) : ['• nothing charged yet']),
    `Charged: *${naira(b.charged)}*`,
    ...(b.held > 0 ? [`Deposit held: ${naira(b.held)}`] : []),
    b.refund > 0 ? `Deposit is more than the bill: hand back *${naira(b.refund)}*` : `Still to pay: *${naira(b.balance)}*`,
  ];
}

// ───────────── The morning note ─────────────

export interface OpenTabFact { label: string; guest: string | null; expectedEnd: string | null; charged: number }

const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** The owner's morning lines about open rooms: who should leave today, who is past their date, and how much is on open tabs. Empty when there are none. */
export function morningTabLines(tabs: OpenTabFact[], today: string): string[] {
  if (!tabs.length) return [];
  const who = (t: OpenTabFact) => `${t.label}${t.guest ? ` (${t.guest})` : ''}`;
  const due = tabs.filter((t) => t.expectedEnd === today), late = tabs.filter((t) => t.expectedEnd && t.expectedEnd < today);
  const out = ['🛏️ *Rooms*'];
  if (due.length) out.push(`• Checking out today: ${due.slice(0, 6).map(who).join(', ')}`);
  for (const t of late.slice(0, 4)) out.push(`• Past their date: ${who(t)}, ${daysBetween(t.expectedEnd!, today)} ${daysBetween(t.expectedEnd!, today) === 1 ? 'day' : 'days'}`);
  out.push(`• ${tabs.length} open ${tabs.length === 1 ? 'tab' : 'tabs'}, ${naira(tabs.reduce((a, t) => a + t.charged, 0))} charged so far (not in your sales until checkout)`);
  return out;
}

/** "SECTIONS" · "SECTIONS WEEK": the owner's money by section. */
export function parseSectionsCommand(text: string): 'today' | 'yesterday' | 'week' | 'month' | null {
  const m = /^sections?(?:\s+(today|yesterday|week|month))?$/i.exec(String(text ?? '').trim());
  return m ? ((m[1] ?? 'today').toLowerCase() as 'today' | 'yesterday' | 'week' | 'month') : null;
}
