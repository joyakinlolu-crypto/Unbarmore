import { isPaidTierId } from '../config/plans.js';
import { Redis } from 'ioredis';
import type { Queue } from 'bullmq';
import { env } from '../config/env.js';

/**
 * Who goes first in the video line, and how long renders really take.
 * BullMQ runs LOWER numbers first. Paying customers (a paid plan, or a bought video credit) skip ahead of free-trial users; a free remake
 * ("Fix this video") goes one step ahead of its own group because the owner is already waiting for the first one to be right.
 */
export const LANE = { paidRedo: 1, paid: 2, freeRedo: 9, free: 10 } as const;

export function videoPriority(o: { tier: string; creditFunded?: boolean; redo?: boolean }): number {
  const paid = isPaidTierId(o.tier) || o.creditFunded === true;
  return paid ? (o.redo ? LANE.paidRedo : LANE.paid) : (o.redo ? LANE.freeRedo : LANE.free);
}

/** How many videos will be made before this one: those being made now, plus those waiting with the same or a better lane. Never counts itself. */
export async function aheadOfMe(queue: Pick<Queue, 'getJobs'>, myPriority: number, myJobId?: string): Promise<number> {
  try {
    const jobs = await queue.getJobs(['active', 'waiting', 'prioritized'], 0, 200);
    return jobs.filter((j) => j && j.id !== myJobId && (j.opts?.priority ?? 0) <= myPriority).length;
  } catch { return 0; }
}

// ── real render times (Redis list, newest first, capped) ──
let client: Redis | null = null;
const redis = () => (client ??= new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, commandTimeout: 3000 }));
const KEY = 'video:render_secs';

export async function recordRender(seconds: number): Promise<void> {
  if (!Number.isFinite(seconds) || seconds <= 0) return;
  await redis().lpush(KEY, String(Math.round(seconds))).then(() => redis().ltrim(KEY, 0, 199)).catch(() => undefined);
}

export async function renderTimes(): Promise<number[]> {
  const raw = await redis().lrange(KEY, 0, 199).catch(() => [] as string[]);
  return raw.map(Number).filter((n) => Number.isFinite(n) && n > 0);
}

export function summarize(secs: number[]): { n: number; avg: number; p90: number; max: number } | null {
  if (!secs.length) return null;
  const s = [...secs].sort((a, b) => a - b);
  return { n: s.length, avg: Math.round(s.reduce((a, b) => a + b, 0) / s.length), p90: s[Math.min(s.length - 1, Math.floor(s.length * 0.9))]!, max: s[s.length - 1]! };
}

/** Average minutes for ONE render, for the wait estimate. Falls back to 2 until at least 3 real renders are recorded; never below 1 or above 15. */
export async function avgRenderMinutes(): Promise<number> {
  const s = summarize(await renderTimes());
  if (!s || s.n < 3) return 2;
  return Math.min(15, Math.max(1, Math.round((s.avg / 60) * 10) / 10));
}
