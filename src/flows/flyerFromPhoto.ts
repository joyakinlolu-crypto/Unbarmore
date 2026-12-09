import { downloadMedia, reply, type Reply } from '../services/whatsapp.js';
import { dailyCount, uncountOnce } from '../lib/rateLimit.js';
import { forgetPhoto, markPhotoUsed, recallPhoto, type KV, type RememberedPhoto } from '../lib/lastPhoto.js';
import { setSession, uploadFile, type Actor } from '../db/supabase.js';
import { watDateKey } from '../lib/money.js';
import { FLYER_PER_DAY, FLYER_HELP, aiPosterReply, colourNamed, flyerCaption, flyerReply, flyersOn, FLYERS_OFF, parseFlyerOptions, wantsAiPoster } from './flyer.js';

/**
 * "Make flyer with this", typed AFTER the photo was sent as its own message. Uses the photo from the last few minutes (see lib/lastPhoto.ts).
 * No photo remembered → the same how-to as before (nothing changes for someone who really has no photo yet).
 */
const USED_NOTE = '_I used the photo you sent a few minutes ago. To use a different one, send it again with the word *flyer*._';

/** Keep the photo, ask for the missing name and price (the same question and state as a photo sent with just the word "flyer"). */
export async function askNameAndPriceForPhoto(actor: Actor, photo: { data: Buffer; mimeType: string }, palette = 0, tag: string | null = null): Promise<Reply> {
  const path = await uploadFile('raw-images', `${actor.business.id}/flyers/pending-${Date.now()}.${photo.mimeType.split('/')[1] ?? 'jpg'}`, photo.data, photo.mimeType);
  await setSession(actor.phone, 'AWAITING_FLYER_INFO', { path, palette, tag });
  return reply(actor.phone).text('🖼️ Got your photo. *What is the product name and price?*', 'Like: _Oyin Ado 7k_', 'Add *SALE*, *NEW* or *RESTOCK* for a headline and *NAVY* or *WINE* for a colour.');
}

export async function flyerFromRememberedPhoto(actor: Actor, text: string, kv: KV & { incr?: unknown }, scope?: string, remembered?: RememberedPhoto | null): Promise<Reply> {
  const photo = remembered === undefined ? await recallPhoto(kv, actor.phone) : remembered;
  if (photo) await markPhotoUsed(kv, photo.mediaId);   // the photo's own "what should I do with it?" (sent after the wait) is no longer needed
  if (!flyersOn()) return reply(actor.phone).text(...FLYERS_OFF);
  if (!photo) return reply(actor.phone).text(...FLYER_HELP);
  let media: { data: Buffer; mimeType: string };
  try { media = await downloadMedia(photo.mediaId); }
  catch { await forgetPhoto(kv, actor.phone); return reply(actor.phone).text('😓 I could not open that photo again. Please send it once more, with the word *flyer* in the caption.'); }

  const pick = parseFlyerOptions(text);
  const named = !!flyerCaption(pick.caption);
  if (!named && !wantsAiPoster(text)) {
    await forgetPhoto(kv, actor.phone);                                  // the photo now lives in the "waiting for name and price" step
    return askNameAndPriceForPhoto(actor, media, pick.palette, pick.tag ?? null);
  }
  const flyerKey = `flyer:${actor.phone}:${watDateKey()}`;
  const { ok } = await dailyCount(kv as never, flyerKey, FLYER_PER_DAY, scope);
  if (!ok) return reply(actor.phone).text(`You've made ${FLYER_PER_DAY} pictures today. Try again tomorrow.`);
  try {
    const r = wantsAiPoster(text) ? await aiPosterReply(actor, media, text) : await flyerReply(actor, media.data, pick.caption, pick.palette, pick.tag, !colourNamed(text));
    // Only when a picture was actually made (not when the reply is "you have used your flyers").
    // The note goes in the follow-up message (the caption stays exactly the words to post).
    if ((r.toPayload() as { type?: string }).type === 'image') (r.followUps[0] ?? r).text('', USED_NOTE);
    return r;
  } catch (err) {
    if (scope) await uncountOnce(kv as never, flyerKey, scope).catch(() => undefined);   // a failed drawing must not use up one of today's pictures
    throw err;
  }
}

/** A single photo with no words on it: say what can be done with it (instead of a thank-you that goes nowhere). */
export function photoNextStepReply(phone: string): Reply {
  const r = reply(phone).text(
    '📸 Got your photo. What should I do with it?',
    '🖼️ *Flyer:* tap the button, or reply _flyer Ankara gown 15k_ (the name and price).',
    '🎬 *Video:* send 2 or 3 photos together, with the name and price.',
    '🧾 *Transfer screenshot:* I check it for you.',
  );
  return flyersOn() ? r.button('PHOTO:flyer', '🖼️ Make a flyer') : r;
}

