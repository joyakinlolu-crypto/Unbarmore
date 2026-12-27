/**
 * Tells the OWNER what their staff did: who, what, how much, when. An audit and awareness aid, never a substitute for a permission check.
 * Uses the channel that already exists (the owner's own WhatsApp chat with the bot, free inside the 24-hour window). When the owner is outside
 * that window nothing paid is sent: the notice is held (3 days, newest 50) and handed over the next time the owner messages the bot.
 */
import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { isInServiceWindow, type Actor } from '../db/supabase.js';
import { ngn } from '../lib/money.js';
import { reply } from '../services/whatsapp.js';

let client: Redis | null = null;
const redis = () => (client ??= new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, commandTimeout: 4000 }));
const KEY = (businessId: string) => `staffnotes:${businessId}`;
const HOLD_SECONDS = 3 * 86_400;

/** "12 Dec, 3:42 PM" in Lagos time. */
export const watStamp = (d = new Date()): string =>
  d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Africa/Lagos' });

interface Line { description: string; total_amount_ngn: number | string; amount_paid_ngn?: number | string; payment_method?: string | null; tx_type?: string }

/** One readable line per ledger row. */
export const noticeLines = (rows: Line[]): string[] =>
  rows.map((t) => `• ${t.tx_type ? `${t.tx_type === 'debt_repayment' ? 'payment' : t.tx_type}: ` : ''}${t.description}: ${ngn(Number(t.total_amount_ngn))}${t.amount_paid_ngn !== undefined ? ` (paid ${ngn(Number(t.amount_paid_ngn))}${t.payment_method ? ` ${t.payment_method}` : ''})` : ''}`);

export const noticeText = (staffName: string, action: string, rows: Line[], now = new Date()): string[] =>
  [`👤 *${staffName}* ${action}:`, ...noticeLines(rows), `🕒 ${watStamp(now)}`];

/** Send to the owner now if the free window is open, otherwise hold it. Never throws: a failed notice must not break the staff member's work. */
export async function notifyOwner(actor: Pick<Actor, 'business' | 'user'>, action: string, rows: Line[]): Promise<'sent' | 'held' | 'failed'> {
  const lines = noticeText(actor.user.full_name, action, rows);
  try {
    if (await isInServiceWindow(actor.business.owner_phone)) {
      await reply(actor.business.owner_phone).text(...lines).send();
      return 'sent';
    }
  } catch { /* fall through and hold it */ }
  try {
    const r = redis();
    await r.lpush(KEY(actor.business.id), lines.join('\n'));
    await r.ltrim(KEY(actor.business.id), 0, 49);
    await r.expire(KEY(actor.business.id), HOLD_SECONDS);
    return 'held';
  } catch { return 'failed'; }
}

/** Notices held while the owner was outside the window; handed over once, oldest first. */
export async function takeHeldNotices(businessId: string): Promise<string[]> {
  try {
    const r = redis();
    const items = await r.lrange(KEY(businessId), 0, -1);
    if (!items.length) return [];
    await r.del(KEY(businessId));
    return items.reverse();
  } catch { return []; }
}

/** Hold any note for the owner until they next write in (outside the free window a normal message can not be sent). Handed over with the staff notices. */
export async function holdForOwner(businessId: string, text: string): Promise<boolean> {
  try { const r = redis(); await r.lpush(KEY(businessId), text); await r.ltrim(KEY(businessId), 0, 49); await r.expire(KEY(businessId), HOLD_SECONDS); return true; } catch { return false; }
}

