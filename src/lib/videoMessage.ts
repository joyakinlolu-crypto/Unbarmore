import { PLANS } from '../config/plans.js';
import { signedUrl, type getBusiness, type getProduct } from '../db/supabase.js';
import { displayPhone } from './phone.js';
import { ngn } from './money.js';
import { videoWatermark } from './watermark.js';
import { reply, type Reply } from '../services/whatsapp.js';

/** The ONE message that delivers a finished video: the video, what to do with it, and the free "Fix this video" button. `late` = it is being handed over after a failed first try. */
export async function videoMessage(a: { phone: string; videoId: string; business: Awaited<ReturnType<typeof getBusiness>>; product: Awaited<ReturnType<typeof getProduct>>; row: Record<string, unknown>; videoPath: string; bytes: number | null; late?: boolean }): Promise<Reply> {
  const { videoId, business, product, row } = a;
  const plan = PLANS[business.subscription_tier];
  const funded = row.credit_funded === true;
  const mini = !funded && plan.videoLength === 'mini';
  const wm = videoWatermark(row, business.subscription_tier);
  const price = Number(product.selling_price_ngn) || null;
  const shopPhone = displayPhone(business.sales_phone ?? business.owner_phone);
  const r = reply(a.phone)
    .video(await signedUrl('videos', a.videoPath, 6 * 3600))
    .text(
      ...(a.late ? ['⏰ *Sorry for the wait.* Your video was ready earlier but could not reach you. Here it is:', ''] : []),
      `🎬 *${product.name}*${price ? ` — ${ngn(price)}` : ''}`,
      '',
      `👉 Post it to your WhatsApp Status and forward it to customers.${shopPhone ? ` Your number *${shopPhone}* is on the video, so they know where to order.` : ''}`,
      `When someone buys, just tell me: _"sold 1 ${product.name}"_ and I'll log it.`,
      ...(shopPhone ? [`_Wrong number on it? Reply *MY NUMBER 0803 123 4567* and your next videos will use that one._`] : []),
      ...(a.bytes !== null ? [`_(${(a.bytes / 1024 / 1024).toFixed(1)}MB — light on data)_`] : []),
      ...(row.voice_language === 'en-NG' ? ['', '🗣️ Want a Yoruba or Pidgin voice? Reply *YORUBA VIDEO* or *PIDGIN VIDEO*.'] : []),
      ...(mini ? ['', '🎞️ This is a ~10-second preview. Starter makes full 15–18 second HD ads.'] : []),
      ...(wm !== 'none' ? ['', `🏷️ This video has the Unbarmore watermark. ${funded ? 'Videos you buy one at a time carry a small one.' : 'Subscribe to Starter and your videos come out clean.'} Tap *Remove watermark*.`] : []),
      '', '✏️ Something wrong on it (the name, what it says)? Tap *Fix this video*. Fixing it is free.',
    ).button(`VFIX:${videoId}`, '✏️ Fix this video');
  return wm !== 'none' ? r.button('PLANS', '⭐ Remove watermark') : r;
}
