import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import type { Actor } from '../db/supabase.js';
import { previewOf } from '../lib/inquiry.js';
import { reply, type Reply } from '../services/whatsapp.js';
import { inquiryAwaitingName, nameInquiry, recordInquiry } from './inquiry.js';

let client: Redis | undefined;
const redis = () => (client ??= new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, commandTimeout: 3000 }));
const STASH_KEY = (phone: string, token: string) => `fwd:${phone}:${token}`;
const STASH_TTL_S = 2 * 3600;

export type ForwardKind = 'text' | 'voice' | 'image';
export const isForwarded = (msg: { context?: { forwarded?: boolean; frequently_forwarded?: boolean } }): boolean => !!(msg.context?.forwarded || msg.context?.frequently_forwarded);

/**
 * The bot cannot tell what this forwarded message is. It never guesses and never stays silent: it asks, in one message, with two taps.
 * What was forwarded is kept for 2 hours so a "Yes" can save it without asking the owner to forward it again.
 */
export async function askIsInquiry(actor: Actor, snippet: string, kind: ForwardKind): Promise<Reply> {
  const token = randomUUID().slice(0, 8);
  await redis().set(STASH_KEY(actor.phone, token), JSON.stringify({ snippet: previewOf(snippet, 300), kind }), 'EX', STASH_TTL_S).catch(() => undefined);
  const what = kind === 'voice' ? 'a voice message' : kind === 'image' ? 'a picture' : 'a message';
  return reply(actor.phone)
    .text(`📨 You forwarded ${what}.`, ...(kind === 'text' && snippet ? [`“${previewOf(snippet, 100)}”`] : []), '', '*Is this from a customer asking about something you sell?*')
    .button(`FWD:inq:${token}`, '✅ Yes, they asked').button(`FWD:no:${token}`, '❌ No, ignore it');
}

/** The owner tapped Yes / No on that question. */
export async function forwardButton(actor: Actor, act: string | undefined, token: string | undefined): Promise<Reply> {
  if (act === 'no') { if (token) await redis().del(STASH_KEY(actor.phone, token)).catch(() => undefined); return reply(actor.phone).text('👍 OK, I left it alone.'); }
  if (act !== 'inq' || !token) return reply(actor.phone).text('Thanks! I could not match that.');
  const raw = await redis().get(STASH_KEY(actor.phone, token)).catch(() => null);
  if (!raw) return reply(actor.phone).text('That one has expired. Please forward it again.');
  const { snippet, kind } = JSON.parse(raw) as { snippet: string; kind: ForwardKind };
  await redis().del(STASH_KEY(actor.phone, token)).catch(() => undefined);
  // Text: their words are kept as their message; what they asked about can follow ("They asked about …"). The saved item falls back to their words.
  const item = kind === 'voice' ? 'something they asked about (a voice message)' : kind === 'image' ? 'something they sent a picture of' : undefined;
  return recordInquiry(actor, { item, customer_message: snippet }, kind === 'voice' ? 'voice' : 'text', { forwarded: true, snippet });
}

/** A shared contact card: its name and number go to the inquiry the bot asked "who is this?" about (or the newest one without a name). */
export async function contactCardReply(actor: Actor, contacts: { name?: { formatted_name?: string; first_name?: string; last_name?: string }; phones?: { phone?: string; wa_id?: string }[] }[] | undefined): Promise<Reply> {
  const c = contacts?.[0];
  const name = (c?.name?.formatted_name ?? [c?.name?.first_name, c?.name?.last_name].filter(Boolean).join(' ')).trim() || null;
  const phone = c?.phones?.[0]?.wa_id ?? c?.phones?.[0]?.phone ?? null;
  const id = await inquiryAwaitingName(actor);
  if (!id) return reply(actor.phone).text('👤 Thanks for the contact. If this person asked about something, tell me what, or forward their message, and I will keep it with them.');
  return nameInquiry(actor, id, { name, phone });
}
