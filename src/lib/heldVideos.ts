import { Redis } from 'ioredis';
import { env } from '../config/env.js';

/**
 * A finished video that WhatsApp would not take (most often: the person's 24-hour chat window had closed). It is kept, never re-rendered and never
 * charged again, and handed over the moment they next message us (a message from them opens a new window). Held in Redis for 14 days; the video file
 * itself stays in storage for 45 days.
 */
let client: Redis | undefined;
const redis = () => (client ??= new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, commandTimeout: 3000 }));

export const HELD_TTL_S = 14 * 86_400;
export const HELD_MAX_TRIES = 3;
export interface HeldVideo { id: string; tries: number }
const key = (phone: string) => `heldvideo:${phone}`;

/** Remember a video that could not be delivered. `tries` = how many hand-over attempts already failed. Same video twice = one entry. */
export async function holdVideo(phone: string, videoId: string, tries = 0): Promise<void> {
  const now = await takeHeldVideos(phone).catch(() => [] as HeldVideo[]);
  const next = [...now.filter((h) => h.id !== videoId), { id: videoId, tries }];
  await redis().set(key(phone), JSON.stringify(next), 'EX', HELD_TTL_S).catch(() => undefined);
}

/** Everything waiting for this person, removed from the list (the caller puts back what still fails). */
export async function takeHeldVideos(phone: string): Promise<HeldVideo[]> {
  const raw = await redis().getdel(key(phone)).catch(() => null);
  if (!raw) return [];
  try {
    const list = JSON.parse(raw) as HeldVideo[];
    return Array.isArray(list) ? list.filter((h) => h && typeof h.id === 'string').map((h) => ({ id: h.id, tries: Number(h.tries) || 0 })) : [];
  } catch { return []; }
}
