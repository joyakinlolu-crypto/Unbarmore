import { db, isInServiceWindow, refundQuota, refundVideoCredit } from '../db/supabase.js';
import { videoQueue } from '../lib/queues.js';
import { uncountVideoToday } from '../lib/videoDaily.js';
import { reply } from '../services/whatsapp.js';

/**
 * A video that has not finished after this long is given up on, and what it cost the owner is returned. Well inside WhatsApp's 24-hour window,
 * so the owner can still be told in a normal message. After 24 hours we could no longer reach them without a paid template.
 */
export const STUCK_AFTER_HOURS = Number(process.env.VIDEO_STUCK_HOURS) || 3;

export const isStuck = (status: string, createdAtIso: string, now = Date.now(), hours = STUCK_AFTER_HOURS): boolean =>
  (status === 'queued' || status === 'processing') && now - Date.parse(createdAtIso) > hours * 3_600_000;

/** Give up on stuck videos: refund, tell the owner, and stop the worker from rendering them later. Returns how many were cancelled. */
export async function cancelStuckVideos(now = Date.now()): Promise<number> {
  const cutoff = new Date(now - STUCK_AFTER_HOURS * 3_600_000).toISOString();
  const { data, error } = await db.from('video_jobs').select('id, business_id, credit_funded, created_at, status, product_id, products(name)')
    .in('status', ['queued', 'processing']).lt('created_at', cutoff).limit(100);
  if (error || !data?.length) return 0;
  let done = 0;
  for (const v of data as unknown as { id: string; business_id: string; credit_funded?: boolean | null; created_at: string; status: string; products?: { name?: string } | { name?: string }[] | null }[]) {
    try {
      // Claim it: only one runner gets to refund, and the worker will skip a failed row.
      const claimed = await db.from('video_jobs').update({ status: 'failed', error_message: 'TIMED OUT: not finished in time, cancelled and refunded' }).eq('id', v.id).in('status', ['queued', 'processing']).select('id');
      if (!claimed.data?.length) continue;
      await videoQueue.getJob(`video-${v.id}`).then((j) => j?.remove()).catch(() => undefined);
      if (v.credit_funded) await refundVideoCredit(v.business_id); else { await refundQuota(v.business_id, 'videos_used_this_month'); await uncountVideoToday(v.business_id); }
      const { data: b } = await db.from('businesses').select('owner_phone').eq('id', v.business_id).maybeSingle();
      const phone = b?.owner_phone as string | undefined;
      const name = Array.isArray(v.products) ? v.products[0]?.name : v.products?.name;
      if (phone && (await isInServiceWindow(phone))) {
        await reply(phone).text(`😓 Your video${name ? ` for ${name}` : ''} could not be finished, so I have cancelled it and it did not count against you${v.credit_funded ? ' (your video credit is back)' : ''}.`, 'Please send the photos again.').send().catch(() => undefined);
      }
      done += 1;
    } catch (e) { console.error('[stuck-videos]', v.id, e); }
  }
  return done;
}
