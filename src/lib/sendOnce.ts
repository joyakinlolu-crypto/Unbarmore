/**
 * Send a notification at most once per key, even if the job that sends it is retried, re-run after a crash, or run by two workers at once.
 *   SET key 'sending' NX EX 60   → this run owns the send
 *   success                      → key becomes 'sent' for 2 days (every later attempt skips)
 *   the send fails (throws)      → key is deleted, so the retry can send
 *   the process dies mid-send    → 'sending' expires after 60s and the re-run sends: a notification is never lost, at worst repeated after a crash.
 * Redis trouble never blocks the notification: if the guard itself cannot be used, the message is sent (a duplicate is better than silence).
 */
import { Redis } from 'ioredis';
import { env } from '../config/env.js';

let client: Redis | null = null;
const redis = () => (client ??= new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, commandTimeout: 3000 }));
const KEY = (k: string) => `sent:${k}`;
export const SENDING_SECONDS = 60, SENT_SECONDS = 2 * 86_400;

export async function sendOnce<T>(key: string, send: () => Promise<T>): Promise<{ sent: true; value: T } | { sent: false }> {
  let owned = false;
  try { owned = (await redis().set(KEY(key), 'sending', 'EX', SENDING_SECONDS, 'NX')) === 'OK'; }
  catch { return { sent: true, value: await send() }; }                       // guard unavailable: send anyway
  if (!owned) return { sent: false };
  try {
    const value = await send();
    await redis().set(KEY(key), 'sent', 'EX', SENT_SECONDS).catch(() => undefined);
    return { sent: true, value };
  } catch (e) {
    await redis().del(KEY(key)).catch(() => undefined);
    throw e;
  }
}
export const __sendOnceRedis = (): Redis => redis();
