import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { looksLikeBusinessName } from './businessName.js';
import { looksLikeLedgerEntry } from './ledgerVerb.js';

/**
 * "The video got my product wrong": the owner fixes it by naming it, without sending the photos again and without paying for a second video.
 * - RECENT: for 30 minutes after a video arrives, "it is Premium Honey" means "fix that video" (outside that window the same words mean something else).
 * - AWAIT: after the owner taps "Fix this video", the next typed message is the right name.
 * - A video can be fixed free twice; after that it is a new video and costs like one.
 */
let client: Redis | undefined;
const redis = () => (client ??= new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, commandTimeout: 3000 }));

export const FIX_FREE_LIMIT = 2;
/** "REAL PHOTOS" / "USE MY PHOTOS": the pictures look too edited, remake the video from the originals. */
export const REAL_PHOTOS_COMMAND = /^(?:real\s*photos?|use\s+my\s+(?:real\s+|own\s+)?photos?|original\s*photos?|no\s*ai\s*(?:photos?|edit)?)$/i;
const RECENT_TTL_S = 30 * 60;
const AWAIT_TTL_S = 15 * 60;
const recentKey = (phone: string) => `vidrecent:${phone}`;
const awaitKey = (phone: string) => `vidfixwait:${phone}`;

export const noteVideoDelivered = (phone: string, videoId: string) => redis().set(recentKey(phone), videoId, 'EX', RECENT_TTL_S).then(() => undefined, () => undefined);
export const isRecentVideo = async (phone: string) => (await redis().get(recentKey(phone)).catch(() => null)) !== null;
export const waitForFix = (phone: string) => redis().set(awaitKey(phone), '1', 'EX', AWAIT_TTL_S).then(() => undefined, () => undefined);
export const isWaitingForFix = async (phone: string) => (await redis().get(awaitKey(phone)).catch(() => null)) !== null;
export const stopWaitingForFix = (phone: string) => redis().del(awaitKey(phone)).then(() => undefined, () => undefined);
/** 1, 2 … while free fixes are left for this video; null when they are used up. */
export async function takeFreeFix(videoId: string): Promise<number | null> {
  const k = `vidfix:${videoId}`;
  const n = await redis().incr(k);
  if (n === 1) await redis().expire(k, 7 * 86_400).catch(() => undefined);
  return n <= FIX_FREE_LIMIT ? n : null;
}

/** Words that mean "fix the video I just got". Only trusted inside the RECENT window. */
const IT_IS = /^(?:no[\s,.!-]+)?(?:it(?:'s|\s+is)|its|this\s+is|that(?:'s|\s+is)|call\s+it|name\s+it|the\s+(?:product|name)\s+is)\s+(.+)$/i;
export const FIX_COMMAND = /^(?:fix|redo|correct|edit|change|remake)\s+(?:the\s+|my\s+|that\s+|this\s+)?(?:video|ad)(?:\s*[:,-]?\s+(.+))?$/i;
const WRONG = /^(?:wrong|that(?:'s|\s+is)\s+wrong|not\s+right|you\s+got\s+it\s+wrong|wrong\s+(?:product|name|video))\b/i;
export const saysWrong = (t: string) => WRONG.test(t.trim());

/** "Premium honey 500ml, pure honey from Ado" → name "Premium honey 500ml", about "pure honey from Ado". "…, not skin care" is dropped. null when there is no usable name. */
export function parseFix(raw: string, opts: { requireIsPhrase?: boolean } = {}): { name: string; about: string | null } | null {
  let t = raw.replace(/\s+/g, ' ').trim();
  const m = IT_IS.exec(t) ?? FIX_COMMAND.exec(t);
  if (m) t = (m[1] ?? '').trim(); else if (opts.requireIsPhrase) return null;
  t = t.replace(/[,.;\s]*\bnot\s+.+$/i, '').trim();                       // "…, not skin care"
  const cut = /^([^,.;\n]+)[,.;\n]\s*(.*)$/.exec(t);
  const name = (cut ? cut[1]! : t).replace(/^["'“‘]+|["'”’]+$/g, '').trim();
  const about = (cut ? cut[2]! : '').trim().slice(0, 200) || null;
  if (name.length < 2 || name.length > 60 || !/\p{L}{2}/u.test(name) || !looksLikeBusinessName(name) || looksLikeLedgerEntry(name)) return null;   // "Hi", "ok", "5000" are never a product name
  return { name, about };
}
