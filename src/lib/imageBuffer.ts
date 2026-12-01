/**
 * Photos waiting to be turned into a video / flyer / scan, per phone, and how a flush job takes them SAFELY.
 *
 *   img_buffer:<phone>          list. Photos are appended with RPUSH as they arrive (120s expiry, refreshed by each photo).
 *   img_inflight:<phone>        list. The ONE batch a flush job has taken and not yet finished with (24h expiry).
 *   img_inflight_meta:<phone>   hash. owner = the flush job's id, batch = the batch's id, at = when it was taken.
 *
 * A flush job TAKES the whole buffer with one atomic RENAME into the in-flight slot (so the batch boundary is exact), works on it, and only then
 * ACKNOWLEDGES it (deletes the slot). Nothing is ever "popped and hoped for":
 *   - the job fails or the whole process is killed → the slot is still there; the retry (same job id) ADOPTS the identical batch;
 *   - photos that arrive meanwhile wait in the buffer and become the NEXT batch (never mixed into the one in flight);
 *   - a second flush job finds the slot busy and waits; it can neither process nor share the batch;
 *   - the owner's job vanished (removed, finished or failed for good) → another job adopts the batch as its own, if it is not too old;
 *   - acknowledging is fenced by the owner id, so a zombie run can never delete someone else's batch.
 * Every step is one Lua script (atomic), kept as small as possible.
 */
import type { Redis } from 'ioredis';

export const IMG_BUFFER_TTL_MS = 120_000;
export const IMG_INFLIGHT_TTL_MS = 24 * 3600_000;
/** A batch whose owner is gone is adopted only if it is younger than this; an older one is discarded (the owner is told to resend). */
export const ORPHAN_MAX_AGE_MS = 15 * 60_000;
export const imgBufferKey = (phone: string): string => `img_buffer:${phone}`;
export const imgInflightKey = (phone: string): string => `img_inflight:${phone}`;
export const imgInflightMetaKey = (phone: string): string => `img_inflight_meta:${phone}`;

export type Claim =
  | { kind: 'claimed' | 'adopted'; batchId: string; items: string[] }
  | { kind: 'busy'; owner: string; at: number }
  | { kind: 'empty' };

const CLAIM_LUA = `
if redis.call('EXISTS', KEYS[3]) == 1 then
  local owner = redis.call('HGET', KEYS[3], 'owner')
  if owner == ARGV[1] then
    return {'adopted', redis.call('HGET', KEYS[3], 'batch'), unpack(redis.call('LRANGE', KEYS[2], 0, -1))}
  end
  return {'busy', owner, redis.call('HGET', KEYS[3], 'at')}
end
if redis.call('LLEN', KEYS[1]) == 0 then return {'empty'} end
redis.call('RENAME', KEYS[1], KEYS[2])
redis.call('HSET', KEYS[3], 'owner', ARGV[1], 'batch', ARGV[3], 'at', ARGV[2])
redis.call('PEXPIRE', KEYS[2], ARGV[4]); redis.call('PEXPIRE', KEYS[3], ARGV[4])
return {'claimed', ARGV[3], unpack(redis.call('LRANGE', KEYS[2], 0, -1))}
`;
// KEYS: inflight, meta   ARGV: expected owner, new owner
const ADOPT_LUA = `
if redis.call('HGET', KEYS[2], 'owner') == ARGV[1] then redis.call('HSET', KEYS[2], 'owner', ARGV[2]); return 1 end
return 0
`;
// KEYS: inflight, meta   ARGV: owner that may delete it
const ACK_LUA = `
if redis.call('HGET', KEYS[2], 'owner') == ARGV[1] then redis.call('DEL', KEYS[1], KEYS[2]); return 1 end
return 0
`;

/** Takes the buffer for `jobId`, adopts this job's own earlier batch, or reports that another job owns the slot. Throws on a Redis error (nothing was taken). */
export async function claimImageBatch(redis: Redis, phone: string, jobId: string, newBatchId: string, now = Date.now()): Promise<Claim> {
  const r = (await redis.eval(CLAIM_LUA, 3, imgBufferKey(phone), imgInflightKey(phone), imgInflightMetaKey(phone), jobId, String(now), newBatchId, String(IMG_INFLIGHT_TTL_MS))) as string[];
  if (r[0] === 'claimed' || r[0] === 'adopted') return { kind: r[0], batchId: r[1]!, items: r.slice(2) };
  if (r[0] === 'busy') return { kind: 'busy', owner: r[1]!, at: Number(r[2] ?? 0) };
  return { kind: 'empty' };
}
/** The slot's owner dead: hand the batch to `jobId`. False if somebody else got there first. */
export async function adoptOrphanBatch(redis: Redis, phone: string, deadOwner: string, jobId: string): Promise<boolean> {
  return (await redis.eval(ADOPT_LUA, 2, imgInflightKey(phone), imgInflightMetaKey(phone), deadOwner, jobId)) === 1;
}
/** The work is done (or abandoned for good): delete the slot, but only if `jobId` still owns it. */
export async function ackImageBatch(redis: Redis, phone: string, jobId: string): Promise<boolean> {
  return (await redis.eval(ACK_LUA, 2, imgInflightKey(phone), imgInflightMetaKey(phone), jobId)) === 1;
}
/** Who owns the slot and which batch it holds (null when the slot is empty). */
export async function inflightInfo(redis: Redis, phone: string): Promise<{ owner: string; batchId: string; at: number } | null> {
  const h = await redis.hgetall(imgInflightMetaKey(phone));
  return h.owner ? { owner: h.owner, batchId: h.batch ?? '', at: Number(h.at ?? 0) } : null;
}

// ───────────── phase 3 (pop + restore). Replaced by the in-flight functions above once the flush job uses them. ─────────────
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
