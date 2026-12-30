/**
 * "Not saved yet" reminder (every 5 minutes).
 *
 * Why: the live data on 30 Dec 2026 showed 20 entries that were never confirmed, and new shops among them who did the work, thought it was saved,
 * and left with nothing in their records ("Never started"). An entry still waiting 30 minutes after it was sent gets ONE reminder, with the same
 * Confirm and Edit buttons. Nothing is saved for them: the owner still decides (human-in-the-loop stays).
 *
 * Only inside the free 24-hour window (a service message, no Meta charge); once per entry, ever; only the newest waiting entry of each person;
 * never when they have sent anything since (they moved on, or sent it again); never while another question is waiting for their answer.
 */
import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { db, getSession, isInServiceWindow, type TxnDraft } from '../db/supabase.js';
import { BTN, draftLine } from '../flows/ledger.js';
import { reply } from '../services/whatsapp.js';

export const NUDGE_AFTER_MS = 30 * 60_000;
/** Older than this, the moment has passed: they are not reminded about yesterday's half-finished entry. */
export const NUDGE_UNTIL_MS = 3 * 3_600_000;

let client: Redis | null = null;
const redis = () => (client ??= new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, commandTimeout: 4000 }));

export interface WaitingRow {
  batch_id: string; business_id: string; logged_by_user_id: string; created_at: string;
  tx_type: TxnDraft['tx_type']; description: string; quantity: number; total_amount_ngn: number | string; amount_paid_ngn: number | string;
  payment_method: TxnDraft['payment_method']; customer_id: string | null;
}
export interface LaterRow { logged_by_user_id: string; batch_id: string; created_at: string }

/**
 * Pure: which waiting batches get a reminder. The newest batch per person, between 30 minutes and 3 hours old, and only if that person has
 * sent nothing newer since (any later entry, saved or waiting, means they moved on).
 */
export function pickNudges(waiting: WaitingRow[], later: LaterRow[], now: number): { batchId: string; userId: string; rows: WaitingRow[] }[] {
  const byBatch = new Map<string, WaitingRow[]>();
  for (const r of waiting) {
    const age = now - Date.parse(r.created_at);
    if (age < NUDGE_AFTER_MS || age > NUDGE_UNTIL_MS) continue;
    const a = byBatch.get(r.batch_id); if (a) a.push(r); else byBatch.set(r.batch_id, [r]);
  }
  const newestPerUser = new Map<string, { batchId: string; at: number; rows: WaitingRow[] }>();
  for (const [batchId, rows] of byBatch) {
    const at = Math.max(...rows.map((r) => Date.parse(r.created_at)));
    const user = rows[0]!.logged_by_user_id;
    const cur = newestPerUser.get(user);
    if (!cur || at > cur.at) newestPerUser.set(user, { batchId, at, rows });
  }
  const out: { batchId: string; userId: string; rows: WaitingRow[] }[] = [];
  for (const [userId, b] of newestPerUser) {
    const movedOn = later.some((l) => l.logged_by_user_id === userId && l.batch_id !== b.batchId && Date.parse(l.created_at) > b.at);
    if (!movedOn) out.push({ batchId: b.batchId, userId, rows: b.rows });
  }
  return out;
}

/** Pure: the reminder's words. The same lines they saw the first time, so they know exactly which entry it is. */
export function nudgeLines(rows: WaitingRow[], names: Map<string, string>): string[] {
  const lines = rows.map((r) => draftLine({
    tx_type: r.tx_type, description: r.description, category: '', quantity: Number(r.quantity) || 1, unit_price_ngn: null,
    total_amount_ngn: Number(r.total_amount_ngn), amount_paid_ngn: Number(r.amount_paid_ngn), payment_method: r.payment_method,
    item_name: null, customer_name: r.customer_id ? names.get(r.customer_id) ?? null : null,
  }));
  return [
    `⏳ *Not saved yet.* You told me${rows.length > 1 ? ` ${rows.length} entries` : ''}:`,
    ...lines,
    '',
    'Tap ✅ *Confirm* to save it, or ✏️ *Edit* to fix it. Until you confirm, it is not in your records.',
  ];
}

export async function runConfirmNudges(now = Date.now()): Promise<{ sent: number; considered: number }> {
  const from = new Date(now - NUDGE_UNTIL_MS).toISOString(), to = new Date(now - NUDGE_AFTER_MS).toISOString();
  const { data: waiting, error } = await db.from('transactions')
    .select('batch_id, business_id, logged_by_user_id, created_at, tx_type, description, quantity, total_amount_ngn, amount_paid_ngn, payment_method, customer_id')
    .eq('status', 'pending_confirm').gte('created_at', from).lte('created_at', to).limit(2000);
  if (error || !waiting?.length) return { sent: 0, considered: 0 };
  const users = [...new Set((waiting as WaitingRow[]).map((r) => r.logged_by_user_id).filter(Boolean))];
  const { data: later } = await db.from('transactions').select('logged_by_user_id, batch_id, created_at').in('logged_by_user_id', users).gte('created_at', from).limit(5000);
  const picks = pickNudges(waiting as WaitingRow[], (later ?? []) as LaterRow[], now);
  if (!picks.length) return { sent: 0, considered: 0 };
  const { data: people } = await db.from('business_users').select('id, phone_number, is_active').in('id', picks.map((p) => p.userId));
  const phoneOf = new Map((people ?? []).filter((p) => p.is_active !== false).map((p) => [p.id as string, p.phone_number as string]));
  const custIds = [...new Set(picks.flatMap((p) => p.rows.map((r) => r.customer_id)).filter((x): x is string => !!x))];
  const { data: custs } = custIds.length ? await db.from('customers').select('id, name').in('id', custIds) : { data: [] };
  const names = new Map((custs ?? []).map((c) => [c.id as string, c.name as string]));
  let sent = 0;
  for (const p of picks) {
    const phone = phoneOf.get(p.userId);
    if (!phone) continue;
    try {
      if ((await redis().exists(`confirmnudge:${p.batchId}`)) > 0) continue;                                    // already reminded about this entry
      if (!(await isInServiceWindow(phone))) continue;                                                          // outside the free window: never a paid message for this
      if ((await getSession(phone)).current_state !== 'IDLE') continue;                                         // another question is waiting: try again on the next run
      if ((await redis().set(`confirmnudge:${p.batchId}`, '1', 'EX', 7 * 86_400, 'NX')) !== 'OK') continue;   // once per entry, ever (two runs at once: only one sends)
      await reply(phone).text(...nudgeLines(p.rows, names)).button(BTN.confirm(p.batchId), '✅ Confirm').button(BTN.edit(p.batchId), '✏️ Edit').send();
      sent++;
    } catch (e) {
      console.error('[confirm-nudge] could not remind', String((e as Error)?.message ?? e).slice(0, 160));
    }
  }
  return { sent, considered: picks.length };
}
