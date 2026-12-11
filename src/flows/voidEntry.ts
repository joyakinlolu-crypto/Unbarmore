import { db, type Actor } from '../db/supabase.js';
import { readAmount } from '../lib/billParse.js';
import { lagosDay } from '../lib/dateSpec.js';
import { ngn, ngnShort } from '../lib/money.js';
import { can, ownerOnlyReply } from '../lib/permissions.js';
import { reply, type Reply } from '../services/whatsapp.js';

/**
 * REMOVE ENTRY: taking an OLDER saved entry (a duplicate, a wrong amount noticed days later) out of the books. UNDO only works for 5 minutes; this works for 90 days.
 * Owner only. Shows exactly what will change and removes nothing until the owner taps Yes. The database function (void_batch, migration 041) puts back what saving the
 * entry changed, keeps the row as a record (who, when), and refuses anything older than 90 days, another shop's entry, or an entry already removed.
 */
export const VOID_DAYS = 90;
const CAP = 'void_entries';
const ICON: Record<string, string> = { sale: '💰', expense: '💸', restock: '📦', debt_repayment: '🤝' };
const KIND: Record<string, string> = { sale: 'sale', expense: 'expense', restock: 'stock bought', debt_repayment: 'customer payment' };

interface Line { id: string; batch_id: string; tx_type: string; description: string; total_amount_ngn: number; amount_paid_ngn: number; balance_due_ngn: number | null; quantity: number; transaction_date: string; confirmed_at: string | null; customers: { name: string } | null }
const COLS = 'id, batch_id, tx_type, description, total_amount_ngn, amount_paid_ngn, balance_due_ngn, quantity, transaction_date, confirmed_at, customers(name)';
const since = () => new Date(Date.now() - VOID_DAYS * 86_400_000).toISOString();
const clip = (s: string, n: number) => (s.length <= n ? s : s.slice(0, n - 1) + '…');
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Lagos' });

async function recentLines(businessId: string): Promise<Line[]> {
  const { data } = await db.from('transactions').select(COLS).eq('business_id', businessId).eq('status', 'confirmed').gte('confirmed_at', since()).order('confirmed_at', { ascending: false }).limit(120);
  return ((data ?? []) as unknown as Line[]).map((l) => ({ ...l, total_amount_ngn: Number(l.total_amount_ngn), amount_paid_ngn: Number(l.amount_paid_ngn), balance_due_ngn: l.balance_due_ngn === null ? null : Number(l.balance_due_ngn), quantity: Number(l.quantity) }));
}
const byBatch = (lines: Line[]) => { const m = new Map<string, Line[]>(); for (const l of lines) (m.get(l.batch_id) ?? m.set(l.batch_id, []).get(l.batch_id)!).push(l); return m; };

/** REMOVE ENTRY · REMOVE ENTRY 6m (entries of that amount): the newest saved entries, to pick from. */
export async function removeEntryReply(actor: Actor, query = ''): Promise<Reply> {
  if (!can(actor, CAP)) return ownerOnlyReply(actor, CAP);                 // owner only: checked before anything is read
  const amount = readAmount(query)?.amount;
  const lines = await recentLines(actor.business.id);
  let batches = [...byBatch(lines)];
  if (amount) batches = batches.filter(([, ls]) => ls.some((l) => Math.round(l.total_amount_ngn) === Math.round(amount)));
  if (!batches.length) return reply(actor.phone).text(amount ? `I found no entry of ${ngn(amount)} in the last ${VOID_DAYS} days.` : `You have no saved entries in the last ${VOID_DAYS} days.`, amount ? 'Send *REMOVE ENTRY* on its own to see the newest ones.' : '');
  const rows = batches.slice(0, 10).map(([id, ls]) => {
    const total = ls.reduce((a, l) => a + l.total_amount_ngn, 0), first = ls[0]!;
    return { id: `VOIDPICK:${id}`, title: clip(`${ngnShort(total)} ${ls.length > 1 ? `${ls.length} entries` : first.description}`, 24), description: clip(`${day(first.transaction_date)} · ${KIND[first.tx_type] ?? first.tx_type}${first.customers?.name ? ` · ${first.customers.name}` : ''}`, 72) };
  });
  return reply(actor.phone)
    .text('🗑 *Which entry should I remove?*', `The newest first${amount ? ` (only ${ngn(amount)})` : ''}. Pick the one that is wrong or a duplicate. I show you what will change before anything is removed.`, `_Works for entries from the last ${VOID_DAYS} days._`)
    .listMenu('Choose entry', rows);
}

/** What the owner is asked to approve: every line of that saved message, and what removing it puts back. */
export async function proposeVoid(actor: Actor, batchId: string, intro?: string): Promise<Reply> {
  if (!can(actor, CAP)) return ownerOnlyReply(actor, CAP);
  const { data } = await db.from('transactions').select(COLS).eq('business_id', actor.business.id).eq('batch_id', batchId).eq('status', 'confirmed').gte('confirmed_at', since());
  const ls = ((data ?? []) as unknown as Line[]).map((l) => ({ ...l, total_amount_ngn: Number(l.total_amount_ngn), balance_due_ngn: l.balance_due_ngn === null ? null : Number(l.balance_due_ngn), quantity: Number(l.quantity) }));
  if (!ls.length) return reply(actor.phone).text('I could not find that entry. It may already be removed, or it is older than 90 days.');
  const effects = new Set<string>();
  for (const l of ls) {
    if (l.tx_type === 'sale') { effects.add(`takes ${ngn(l.total_amount_ngn)} out of your sales`); effects.add('puts the stock back'); if (l.customers?.name && (l.balance_due_ngn ?? 0) > 0) effects.add(`reduces what ${l.customers.name} owes by ${ngn(l.balance_due_ngn!)}`); }
    else if (l.tx_type === 'expense') effects.add(`takes ${ngn(l.total_amount_ngn)} out of your expenses`);
    else if (l.tx_type === 'restock') { effects.add('takes the stock bought out of your records'); effects.add('lowers the stock'); }
    else if (l.tx_type === 'debt_repayment') effects.add(`puts back the ${ngn(l.total_amount_ngn)} the customer owes you`);
  }
  const tk = batchId;
  return reply(actor.phone)
    .text(
      ...(intro ? [intro, ''] : []),
      '🗑 *Remove this entry?*',
      ...ls.slice(0, 6).map((l) => `${ICON[l.tx_type] ?? '•'} ${clip(l.description, 40)} · ${ngn(l.total_amount_ngn)} · ${day(l.transaction_date)}${l.customers?.name ? ` · ${l.customers.name}` : ''}`),
      ...(ls.length > 6 ? [`…and ${ls.length - 6} more in the same message`] : []),
      '',
      `Removing it ${[...effects].join(', ')}.`,
      '_Money already received for a sale stays as its own entry. It stays in your records as removed, with the date._',
    )
    .button(`VOIDYES:${tk}`, '🗑 Yes, remove')
    .button(`VOIDNO:${tk}`, '↩️ Keep it');
}

export async function keepEntryReply(actor: Actor): Promise<Reply> {
  if (!can(actor, CAP)) return ownerOnlyReply(actor, CAP);
  return reply(actor.phone).text('👍 Kept. Nothing was changed.');
}

/** Yes, remove. The database does the work in one step; a second tap finds nothing left to remove. */
export async function confirmVoid(actor: Actor, batchId: string): Promise<Reply> {
  if (!can(actor, CAP)) return ownerOnlyReply(actor, CAP);
  const { data, error } = await db.rpc('void_batch', { p_business_id: actor.business.id, p_batch_id: batchId, p_user_id: actor.user.id, p_reason: 'removed by the owner', p_max_age_days: VOID_DAYS });
  if (error) return reply(actor.phone).text('I could not remove it just now. Nothing was changed. Please try again in a minute.');
  const n = Number(data ?? 0);
  if (!n) return reply(actor.phone).text('That entry is already removed, or it is older than 90 days. Nothing was changed.');
  return reply(actor.phone).text(
    `✅ Removed${n > 1 ? ` ${n} entries` : ''}. Your sales, stock and balances are corrected.`,
    'If there was a right version, send it now.',
    ...(actor.business.google_sheet_id ? ['', '_Your Google Sheet keeps its old row. Delete that row there too._'] : []));
}

/** The "Fix this record: 1 × item on 2026-12-07" message the app sends: find that entry, and offer to remove it. */
export async function fixRecordReply(actor: Actor, what: string): Promise<Reply> {
  if (!can(actor, CAP)) return ownerOnlyReply(actor, CAP);
  const m = /^(.+?)\s+on\s+(\d{4}-\d{2}-\d{2})\s*$/i.exec(what.trim());
  if (!m) return removeEntryReply(actor);
  const lines = (await recentLines(actor.business.id)).filter((l) => lagosDay(l.transaction_date) === m[2] && l.description.trim().toLowerCase() === m[1]!.trim().toLowerCase());
  const batches = [...byBatch(lines)];
  if (batches.length === 1) return proposeVoid(actor, batches[0]![0], 'You asked to fix this record. To correct it: remove it, then send the right entry.');
  return removeEntryReply(actor);
}
