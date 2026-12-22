/**
 * "Your account with us": a plain statement the owner sends to ONE customer from their own WhatsApp.
 * No AI, no cost. Shows the last few purchases and payments, then the amount still owed.
 */
import { ngn } from './money.js';
import { firstName } from './debtReminders.js';

export interface StatementLine { date: string; kind: 'sale' | 'payment'; text: string; total: number; paid: number }

const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Lagos' });

export function lineText(l: StatementLine): string {
  if (l.kind === 'payment') return `• ${day(l.date)}: payment received ${ngn(l.paid)}`;
  const rest = l.total - l.paid;
  return `• ${day(l.date)}: ${l.text} ${ngn(l.total)}${rest > 0 ? ` (paid ${ngn(l.paid)}, ${ngn(rest)} left)` : ' (paid)'}`;
}

export function statementMessage(o: { customer: string; business: string; owes: number; lines: StatementLine[] }): string {
  const name = firstName(o.customer);
  const lines = o.lines.slice(0, 5).map(lineText);
  return [
    `Hello ${name}, this is ${o.business}. Here is your account with us:`,
    ...(lines.length ? ['', ...lines] : []),
    '',
    o.owes > 0 ? `*Balance to pay: ${ngn(o.owes)}*` : '*Your account is clear. You owe nothing.* ✅',
    o.owes > 0 ? 'Please send it when you can, or tell me the day you will. Thank you 🙏' : 'Thank you for your patronage 🙏',
  ].join('\n');
}

const FILLER = /^(?:please|pls|plz|now|today|again|thanks?|thank you|ok|okay|abeg|weekly|week|this week|last week|month|monthly|this month|last month|past month|previous month|report|pdf|me|my|our)[\s.!?]*$/i;

/** "BALANCE Mama Tunde", "balance of mama tunde", "statement for Mama Tunde". null = not this command. */
/** "STATEMENT MONTH" (this month so far) or "STATEMENT LAST MONTH". null = not this command. */
export function parseMonthStatement(text: string): 'this_month' | 'last_month' | null {
  const t = text.trim().replace(/[.!?]+$/, '').replace(/\s+/g, ' ').toUpperCase();
  if (/^(?:STATEMENT|MONTHLY STATEMENT)(?: (?:OF|FOR))?(?: (?:LAST|PAST|PREVIOUS) MONTH)$/.test(t) || t === 'LAST MONTH STATEMENT' || t === 'STATEMENT LAST MONTH') return 'last_month';
  if (/^STATEMENT (?:THIS MONTH|MONTH|MONTHLY)$/.test(t) || t === 'MONTHLY STATEMENT' || t === 'MONTH STATEMENT' || t === 'THIS MONTH STATEMENT') return 'this_month';
  return null;
}

export function parseBalanceCommand(text: string): { name: string } | null {
  const m = text.trim().match(/^(?:balance|statement)\s+(?:of\s+|for\s+)?(.{2,60})$/i);
  // Names only: a digit means it is a sentence about money ("balance 5000 from Ada"), which belongs to the normal router.
  // Filler is not a name either: "STATEMENT please" / "statement now" is someone asking for the weekly statement, not for a customer called "please".
  if (!m || /\d|₦/.test(m[1]!) || FILLER.test(m[1]!.trim())) return null;
  return { name: m[1]!.trim() };
}
