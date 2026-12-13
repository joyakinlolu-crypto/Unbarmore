import { db, type TxnDraft } from '../db/supabase.js';
import { ngn, watDateKey } from '../lib/money.js';

/**
 * Before the owner confirms, say so if an entry looks like one already saved (or already waiting for Confirm): "You already saved ₦6,000,000 today".
 *
 * Why: the same message sent twice, or typed and then voice-noted, makes the same entry twice and doubles the day's figures. The owner then has to find it
 * and remove it. Catching it at save time costs one line. It only READS records we already hold, never blocks (the owner still decides: a second identical
 * sale is often real), and never touches the entry: nothing is saved until Confirm.
 */
export const DUPLICATE_WINDOW_HOURS = 24;
const QUICK_REPEAT_MINUTES = 15;

export interface PriorEntry { batch_id?: string | null; tx_type: string; description?: string | null; total_amount_ngn: number | string; status: string; created_at: string }

/** "Sold 2 Laces!" and "sold 2 laces" are the same words. */
const norm = (s: string | null | undefined): string => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Pure. Is this draft (about to be proposed) the same entry as one already there? Same kind of entry and the same amount, AND either the same words, or saved
 * within the last 15 minutes (a repeat of what was just typed, even if the AI worded it differently the second time).
 */
export function looksLikeRepeat(draft: Pick<TxnDraft, 'tx_type' | 'description' | 'total_amount_ngn'>, prior: PriorEntry, now: Date): boolean {
  if (draft.tx_type !== prior.tx_type) return false;
  if (!(Number(draft.total_amount_ngn) > 0) || Math.round(Number(draft.total_amount_ngn)) !== Math.round(Number(prior.total_amount_ngn))) return false;
  const sameWords = norm(draft.description) === norm(prior.description);
  const quick = now.getTime() - new Date(prior.created_at).getTime() < QUICK_REPEAT_MINUTES * 60_000;
  return sameWords || quick;
}

const KIND: Record<string, string> = { sale: 'sale', expense: 'expense', restock: 'restock', debt_repayment: 'payment' };
const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-NG', { timeZone: 'Africa/Lagos', hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s?(am|pm)$/i, (m) => ` ${m.trim().toUpperCase()}`);

/** Pure. One short note per draft that repeats something; null = nothing to say. */
export function duplicateText(drafts: Pick<TxnDraft, 'tx_type' | 'description' | 'total_amount_ngn'>[], priors: PriorEntry[], now: Date = new Date()): string | null {
  const lines: string[] = []; const used = new Set<PriorEntry>();
  for (const d of drafts) {
    const hit = priors.filter((p) => !used.has(p) && looksLikeRepeat(d, p, now)).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    if (!hit) continue;
    used.add(hit);
    const today = watDateKey(new Date(hit.created_at)) === watDateKey(now);
    const when = `${today ? 'today' : 'yesterday'} at ${clock(hit.created_at)}`;
    lines.push(`• ${ngn(Number(d.total_amount_ngn))} ${KIND[d.tx_type] ?? 'entry'}: you ${hit.status === 'confirmed' ? 'already saved' : 'already have waiting'} the same ${when}.`);
  }
  if (!lines.length) return null;
  return [`⚠️ *Looks like a repeat.*`, ...lines, '_If this is a second one, ignore this note. If it is the same entry twice, tap Edit or just do not Confirm: nothing is saved until you tap Confirm._'].join('\n');
}

/** What is already there for this business (last 24 hours, saved or waiting), except the batch being proposed now. */
export async function duplicateWarning(businessId: string, drafts: Pick<TxnDraft, 'tx_type' | 'description' | 'total_amount_ngn'>[], thisBatchId: string, now: Date = new Date()): Promise<string | null> {
  if (!drafts.length) return null;
  const since = new Date(now.getTime() - DUPLICATE_WINDOW_HOURS * 3_600_000).toISOString();
  const { data } = await db.from('transactions').select('batch_id, tx_type, description, total_amount_ngn, status, created_at')
    .eq('business_id', businessId).in('status', ['confirmed', 'pending_confirm']).gte('created_at', since).order('created_at', { ascending: false }).limit(300);
  const priors = ((data ?? []) as PriorEntry[]).filter((p) => p.batch_id !== thisBatchId);
  return duplicateText(drafts, priors, now);
}
