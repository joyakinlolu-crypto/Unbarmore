/**
 * The per-phone photo buffer (a Redis list `img_buffer:<phone>`). Photos are appended with RPUSH as they arrive, and one flush job
 * takes them all after a quiet moment.
 *
 * pop     takes the WHOLE list and removes it in one atomic step (MULTI), so two flush jobs can never process the same photo.
 * restore puts a popped batch back when processing failed, so the retry finds it. It must go back at the FRONT (the popped photos are the
 *         older ones) while photos that arrived during processing stay behind them, and it must be one atomic step, so a photo arriving
 *         mid-restore cannot slip in front. A plain LPUSH of the whole batch would reverse the order, and several LPUSH calls would not be atomic.
 *         The Lua script is small on purpose: it only pushes in reverse order and refreshes the expiry.
 */
import type { Redis } from 'ioredis';

export const IMG_BUFFER_TTL_MS = 120_000;
export const imgBufferKey = (phone: string): string => `img_buffer:${phone}`;

/** Atomically takes every buffered photo, oldest first. Returns the raw stored strings so a restore is byte-identical. */
export async function popImageBatch(redis: Redis, phone: string): Promise<string[]> {
  const res = await redis.multi().lrange(imgBufferKey(phone), 0, -1).del(imgBufferKey(phone)).exec();
  return (res?.[0]?.[1] as string[] | undefined) ?? [];
}

const RESTORE_LUA = `
for i = #ARGV, 2, -1 do redis.call('LPUSH', KEYS[1], ARGV[i]) end
redis.call('PEXPIRE', KEYS[1], ARGV[1])
return #ARGV - 1
`;

/** Puts a popped batch back at the front, in its original order, in front of anything that arrived since. */
export async function restoreImageBatch(redis: Redis, phone: string, raw: string[]): Promise<void> {
  if (!raw.length) return;
  await redis.eval(RESTORE_LUA, 1, imgBufferKey(phone), String(IMG_BUFFER_TTL_MS), ...raw);
}
