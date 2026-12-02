/** How many INCLUDED videos a shop has made today (WAT). Redis, 2-day expiry. Fails open: a Redis hiccup must never stop a customer. */
import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { watDateKey } from './money.js';

let client: Redis | null = null;
const redis = () => (client ??= new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, commandTimeout: 3000 }));
const key = (businessId: string) => `vid_today:${businessId}:${watDateKey()}`;
/** Videos are counted by ID in a set, so counting the same video twice (a retry) or giving it back twice is harmless. */
const setKey = (businessId: string) => `vid_set:${businessId}:${watDateKey()}`;

export async function videosToday(businessId: string): Promise<number> {
  try { const [n, c] = await Promise.all([redis().get(key(businessId)), redis().scard(setKey(businessId))]); return Number(n ?? 0) + c; } catch { return 0; }
}
export async function countVideoToday(businessId: string, videoId?: string): Promise<void> {
  if (videoId) { try { if ((await redis().sadd(setKey(businessId), videoId)) === 1) await redis().expire(setKey(businessId), 172_800); } catch { /* fail open */ } return; }
  try { const n = await redis().incr(key(businessId)); if (n === 1) await redis().expire(key(businessId), 172_800); } catch { /* fail open */ }
}
export async function uncountVideoToday(businessId: string, videoId?: string): Promise<void> {
  if (videoId) { try { await redis().srem(setKey(businessId), videoId); } catch { /* fail open */ } return; }
  try { const v = Number((await redis().get(key(businessId))) ?? 0); if (v > 0) await redis().decr(key(businessId)); } catch { /* fail open */ }
}
