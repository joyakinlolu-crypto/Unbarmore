import { db, getProduct, type Actor } from '../db/supabase.js';
import { alertAdmin } from '../lib/alerts.js';
import { HELD_MAX_TRIES, holdVideo, takeHeldVideos } from '../lib/heldVideos.js';
import { explainSendFailure } from '../lib/sendFailure.js';
import { videoFollowup, videoMessage } from '../lib/videoMessage.js';
import { noteVideoDelivered } from '../lib/videoFix.js';
import type { Reply } from '../services/whatsapp.js';

export type Sender = (r: Reply, to: string, dedupeKey: string) => Promise<{ sent: boolean; error: string | null; code: number | null }>;

/**
 * This person just messaged us, so we can send again: hand over any finished video that WhatsApp refused earlier. Never throws (it must not block
 * the message they just sent). A video that is gone, was cancelled and refunded, or belongs to another business is dropped; one that fails again is
 * kept for a few more tries, then the admin is told once. Nothing is charged or re-rendered. Returns how many videos were delivered.
 */
export async function deliverHeldVideos(actor: Pick<Actor, 'phone' | 'business'>, send: Sender): Promise<number> {
  let delivered = 0;
  try {
    const held = await takeHeldVideos(actor.phone);
    for (const h of held.slice(0, 5)) {
      try {
        const { data: row } = await db.from('video_jobs').select('*').eq('id', h.id).maybeSingle();
        if (!row || row.business_id !== actor.business.id || row.status !== 'completed' || !row.final_video_url) continue;
        const product = await getProduct(row.product_id as string);
        const args = { phone: actor.phone, videoId: h.id, business: actor.business, product, row, videoPath: String(row.final_video_url), bytes: null, late: true };
        const out = await send(await videoMessage(args), actor.phone, `video-done:${h.id}`);
        if (out.sent) { delivered++; await noteVideoDelivered(actor.phone, h.id); await send(videoFollowup(args), actor.phone, `video-menu:${h.id}`).catch(() => undefined); continue; }
        if (out.error === null) continue;                                    // already delivered by an earlier run
        if (h.tries + 1 < HELD_MAX_TRIES) await holdVideo(actor.phone, h.id, h.tries + 1);
        else void alertAdmin('video', `Gave up delivering a held video (…${actor.phone.slice(-4)})`, `${explainSendFailure(out.error, out.code).plain}. Tried ${HELD_MAX_TRIES} times after they messaged. The video is saved: grant them a credit if needed (GRANT VIDEOS).`, { key: `held-giveup:${h.id}`, cooldownS: 86_400 });
      } catch {
        if (h.tries + 1 < HELD_MAX_TRIES) await holdVideo(actor.phone, h.id, h.tries + 1);
      }
    }
  } catch { /* never block the person's own message */ }
  return delivered;
}
