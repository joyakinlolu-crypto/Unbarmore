/**
 * Admin check-in, sent through the PROSPECTING line. A website link can not choose which WhatsApp line it opens (the phone decides), so the admin console asks
 * the bot to send the ready message, with a tap-to-open chat link, TO the prospecting line (OUTREACH_OPERATOR_PHONE, set in Railway, never in code), the same
 * way outreach batches arrive. Tapping it there opens the chat from that line.
 *
 * Safe by construction: the recipient is always the shop's own owner phone, read here from the database (the website can not name a number); the destination
 * is always the operator line; free messages only inside its 24-hour window (Meta rule), otherwise nothing is sent and the admin is told how to open it.
 */
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { db, isInServiceWindow } from '../db/supabase.js';
import { loadOutreachConfig } from '../outreach/config.js';
import { waLink } from '../lib/waLink.js';
import { reply } from '../services/whatsapp.js';

export const HandoffSchema = z.object({ business_id: z.string().uuid(), message: z.string().trim().min(10).max(700) });
export type HandoffResult = { status: number; body: { ok: true; to_tail: string } | { ok: false; reason: 'bad_request' | 'no_line' | 'window_closed' | 'not_found' | 'unauthorized' | 'send_failed' } };

const keyOk = (got: unknown, want: string | undefined) => {
  const k = String(got ?? '');
  return !!want && k.length === want.length && timingSafeEqual(Buffer.from(k), Buffer.from(want));
};
const tail = (p: string) => p.replace(/\D/g, '').slice(-4);

export async function internalHandoff(key: unknown, want: string | undefined, body: unknown, deps = { line: () => loadOutreachConfig().operatorPhone, inWindow: isInServiceWindow }): Promise<HandoffResult> {
  if (!keyOk(key, want)) return { status: 401, body: { ok: false, reason: 'unauthorized' } };
  const p = HandoffSchema.safeParse(body);
  if (!p.success) return { status: 400, body: { ok: false, reason: 'bad_request' } };
  const line = deps.line();
  if (!line) return { status: 409, body: { ok: false, reason: 'no_line' } };
  const { data } = await db.from('businesses').select('name, owner_phone').eq('id', p.data.business_id).maybeSingle();
  const shop = data as { name: string; owner_phone: string } | null;
  if (!shop?.owner_phone) return { status: 404, body: { ok: false, reason: 'not_found' } };
  if (!(await deps.inWindow(line))) return { status: 409, body: { ok: false, reason: 'window_closed' } };
  const link = waLink(shop.owner_phone, p.data.message);
  if (!link) return { status: 404, body: { ok: false, reason: 'not_found' } };
  try {
    await reply(line).text(`💬 *Check-in for ${shop.name}* (…${tail(shop.owner_phone)})`, '', 'Tap to open the chat from this line, with the message ready:', link, '', '_You can change the message before you press send._').send();
  } catch { return { status: 502, body: { ok: false, reason: 'send_failed' } }; }
  return { status: 200, body: { ok: true, to_tail: tail(shop.owner_phone) } };
}
