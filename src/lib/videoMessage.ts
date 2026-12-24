import { PLANS } from '../config/plans.js';
import { signedUrl, type getBusiness, type getProduct } from '../db/supabase.js';
import { displayPhone } from './phone.js';
import { videoWatermark } from './watermark.js';
import { postText } from './videoPost.js';
import { lastTrialVideoLine } from './upgradeMoments.js';
import { recordPrompt } from './limitHits.js';
import { reply, type Reply } from '../services/whatsapp.js';
import { env } from '../config/env.js';

type Args = { phone: string; videoId: string; business: Awaited<ReturnType<typeof getBusiness>>; product: Awaited<ReturnType<typeof getProduct>>; row: Record<string, unknown>; videoPath: string; bytes: number | null; late?: boolean };

/**
 * MESSAGE 1 of 2: the video itself, with ONLY the words to post as its caption. Forwarding or posting the video carries the caption along, and nothing in it
 * is an instruction or a question. (The questions and buttons are the second message: videoFollowup.)
 */
export async function videoMessage(a: Args): Promise<Reply> {
  const { business, product, row } = a;
  const shopPhone = displayPhone(business.sales_phone ?? business.owner_phone);
  return reply(a.phone).video(await signedUrl('videos', a.videoPath, 6 * 3600)).text(
    postText({ hook: (row.promo_hook as string | null) ?? null, productName: product.name, priceNgn: Number(product.selling_price_ngn) || null, delivery: (row.delivery_info as string | null) ?? null, shopPhone, shopName: business.name,
      promo: videoWatermark(row, business.subscription_tier) !== 'none' && business.referral_code ? { botNumber: env.WHATSAPP_DISPLAY_NUMBER, referralCode: String(business.referral_code) } : null }),
  );
}

/** MESSAGE 2 of 2: what to do next, and the buttons to change it. Short. Never contains the post text. */
export function videoFollowup(a: Args): Reply {
  const { videoId, business, row } = a;
  const plan = PLANS[business.subscription_tier];
  const funded = row.credit_funded === true;
  const mini = !funded && plan.videoLength === 'mini';
  const wm = videoWatermark(row, business.subscription_tier);
  const shopPhone = displayPhone(business.sales_phone ?? business.owner_phone);
  const r = reply(a.phone).text(
    ...(a.late ? ['⏰ *Sorry for the wait.* Your video was ready earlier but could not reach you.', ''] : []),
    '✅ *Your video is ready.* Post it to your Status and forward it to customers. The words above go with it: hold the caption to copy them.',
    ...(shopPhone ? [`_Your number *${shopPhone}* is on the video. Wrong? Reply *MY NUMBER 0803 123 4567*._`] : []),
    ...(a.bytes !== null ? [`_(${(a.bytes / 1024 / 1024).toFixed(1)}MB, light on data)_`] : []),
    ...(mini ? ['', '🎞️ This is a ~10-second preview. Starter makes full 15–18 second HD ads.'] : []),
    ...(wm !== 'none' ? ['', `🏷️ This video has the Unbarmore watermark. On Starter or with a ₦1,500 test pack your videos come out clean.`] : []),
    ...(lastTrialVideoLine(business.subscription_tier, Number(business.videos_used_this_month ?? 0), funded) ? ['', lastTrialVideoLine(business.subscription_tier, Number(business.videos_used_this_month ?? 0), funded)!] : []),
    '', 'Something wrong? Pick one (free):',
    '✏️ *Fix words*: the name or what it says',
    '🖼️ *Real photos*: if the picture looks too edited or "AI", I remake it from your own photos',
  ).button(`VFIX:${videoId}`, '✏️ Fix words').button(`VREAL:${videoId}`, '🖼️ Real photos');
  if (lastTrialVideoLine(business.subscription_tier, Number(business.videos_used_this_month ?? 0), funded)) void recordPrompt(business, 'last_trial_video');
  if (wm !== 'none') void recordPrompt(business, 'watermark');
  return wm !== 'none' ? r.button('PLANS', '⭐ Remove watermark') : r;
}
