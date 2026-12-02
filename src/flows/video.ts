import { etaLine } from '../lib/eta.js';
import { PLANS, VIDEOS_PER_DAY } from '../config/plans.js';
import { consumeQuota, consumeVideoCredit, db, ledgerReady, opCharged, opKeyColumnReady, refundQuota, refundVideoCredit, upsertProduct, type Actor, type Business } from '../db/supabase.js';
import { nextOpRef, onFinalAttempt } from '../lib/opScope.js';
import { refundVideoCharge } from './videoCharge.js';
import { allocateVideo } from '../lib/videoAllocation.js';
import { countVideoToday, uncountVideoToday, videosToday } from '../lib/videoDaily.js';
import { videoLimitReply } from './videoCredits.js';
import { videoQueue, type VideoJob } from '../lib/queues.js';
import { ngn } from '../lib/money.js';
import { reply, type Reply } from '../services/whatsapp.js';
import type { Voice } from '../lib/videoCaption.js';
import { env } from '../config/env.js';

type VideoRequest = { productName: string; priceNgn: number | null; deliveryInfo: string | null; rawPaths: string[]; clearance?: boolean; pidgin?: boolean; voice?: Voice };

/** Creates the product lazily, records the job, enqueues the render. Returns the single acknowledgement reply.
 *  With the usage ledger (migrations 025 + 026) the request is idempotent: ONE job row, ONE charge, ONE queue entry, however often it is retried. */
export async function startVideo(actor: Actor, p: VideoRequest): Promise<Reply> {
  const key = nextOpRef('video');
  if (key && (await ledgerReady()) && (await opKeyColumnReady('video_jobs'))) return startVideoOnce(actor, p, key.op);
  return startVideoInterim(actor, p);
}

async function startVideoOnce(actor: Actor, p: VideoRequest, opKey: string): Promise<Reply> {
  const b = actor.business;
  const plan = PLANS[b.subscription_tier];
  const wanted = p.voice ?? (p.pidgin ? 'pidgin' : 'english');
  const product = await upsertProduct(b.id, p.productName);
  if (p.priceNgn && !p.clearance) await db.from('products').update({ selling_price_ngn: p.priceNgn, updated_at: new Date().toISOString() }).eq('id', product.id);

  // 1. ONE job row per request: a retry (or a re-run after a crash) finds the row its first attempt made instead of creating a second.
  let note: string | null = null;
  const insertJob = (voiceLanguage: string) => db.from('video_jobs').insert({
    business_id: b.id, product_id: product.id, raw_image_urls: p.rawPaths, include_watermark: plan.watermark !== 'none', is_clearance: !!p.clearance,
    delivery_info: p.deliveryInfo, voice_language: voiceLanguage, op_key: opKey,
  }).select('id').single();
  const existing = await db.from('video_jobs').select('id').eq('op_key', opKey).maybeSingle();
  let videoId = (existing.data as { id: string } | null)?.id ?? null;
  if (!videoId) {
    let { data, error } = await insertJob(wanted === 'yoruba' ? 'yoruba' : wanted === 'pidgin' ? 'pidgin' : 'en-NG');
    if (error && wanted === 'yoruba' && error.code !== '23505') {
      console.error('[video] Yoruba not allowed by the database yet (migration 006?):', error.message);   // still make it, in English, and say so
      ({ data, error } = await insertJob('en-NG'));
      note = '⚠️ The Yoruba voice is not switched on yet, so this video is in English.';
    }
    if (error?.code === '23505') {                                              // two workers at once: the other one made the row
      videoId = ((await db.from('video_jobs').select('id').eq('op_key', opKey).maybeSingle()).data as { id: string } | null)?.id ?? null;
    } else if (error || !data) throw new Error(`video_jobs insert: ${error?.message}`);
    else videoId = data.id as string;
    if (!videoId) throw new Error('video_jobs: could not find or create the job row');
  }
  const scope = `video:${videoId}`;

  try {
    // 2. Charge ONCE. A retry finds the earlier charge in the ledger and reuses it, from the same wallet, instead of charging again.
    const hasIncludedLeft = Number(b.videos_used_this_month ?? 0) < plan.videos_used_this_month;
    const alloc = await allocateVideo({
      dailyLimit: VIDEOS_PER_DAY,
      usedToday: () => videosToday(b.id),
      consumeIncluded: () => consumeQuota(b, 'videos_used_this_month', 1, { op: `${scope}:incl`, scope }),
      countToday: () => countVideoToday(b.id, videoId!),
      consumeCredit: () => consumeVideoCredit(b.id, { op: `${scope}:credit`, scope }),
      priorSource: async () => ((await opCharged(`${scope}:credit`)) ? 'credit' : (await opCharged(`${scope}:incl`)) ? 'included' : null),
    }, hasIncludedLeft);
    if (alloc.source === 'none') {
      await db.from('video_jobs').update({ status: 'failed', error_message: 'limit reached: not charged' }).eq('id', videoId).eq('status', 'queued');
      return videoLimitReply(actor, alloc.reason);
    }
    const funded = alloc.source === 'credit';
    // 3. Record how it was paid BEFORE it can be rendered, then queue it. The queue entry has the job's id, so queueing twice is one entry.
    await db.from('video_jobs').update({ credit_funded: funded }).eq('id', videoId);
    const job: VideoJob = { videoId, businessId: b.id, phone: actor.phone };
    await videoQueue.add('render', job, { jobId: `video-${videoId}` });
    const isMiniPlan = !funded && plan.videoLength === 'mini';
    const ahead = await videoQueue.getJobCounts('waiting', 'active').then((c) => Math.max(0, (c.waiting ?? 0) + (c.active ?? 0) - 1)).catch(() => 0);
    return reply(actor.phone).text(
      `🎬 Making your ${p.clearance ? '48-hour flash-sale ' : ''}video for *${p.productName}*${p.priceNgn ? ` at ${ngn(p.priceNgn)}` : ''}.`,
      'Customers will see your WhatsApp number on it so they can order.',
      ...(wanted === 'yoruba' && !note ? ['🗣️ Voice: Yoruba'] : []),
      ...(note ? [note] : []),
      ...(p.rawPaths.length > (isMiniPlan ? env.VIDEO_MAX_PHOTOS_MINI : env.VIDEO_MAX_PHOTOS_FULL) ? [`📸 I'll use your best ${isMiniPlan ? env.VIDEO_MAX_PHOTOS_MINI : env.VIDEO_MAX_PHOTOS_FULL} photos.`] : []),
      ...(funded ? [`🎟️ Used 1 video credit (${Math.max(0, Number(b.video_credits ?? 1) - 1)} left).`] : []),
      etaLine(ahead, Number(process.env.VIDEO_CONCURRENCY) || 1),
    );
  } catch (e) {
    // A failure is retried and the retry reuses everything above. Only when no retry is coming is the job cancelled and the charge returned.
    if (onFinalAttempt()) {
      await db.from('video_jobs').update({ status: 'failed', error_message: 'could not be queued' }).eq('id', videoId).eq('status', 'queued').then(() => undefined, () => undefined);
      await refundVideoCharge({ id: videoId, business_id: b.id }).catch((err) => console.error('[video] refund after a failed start:', String((err as Error)?.message ?? err).slice(0, 200)));
    }
    throw e;
  }
}

async function startVideoInterim(
  actor: Actor,
  p: { productName: string; priceNgn: number | null; deliveryInfo: string | null; rawPaths: string[]; clearance?: boolean; pidgin?: boolean; voice?: Voice },
): Promise<Reply> {
  // Which wallet pays: an included video (max VIDEOS_PER_DAY a day), else a bought credit, else a friendly "here's how to get more".
  const b = actor.business;
  const hasIncludedLeft = Number(b.videos_used_this_month ?? 0) < PLANS[b.subscription_tier].videos_used_this_month;
  const alloc = await allocateVideo({
    dailyLimit: VIDEOS_PER_DAY,
    usedToday: () => videosToday(b.id),
    consumeIncluded: () => consumeQuota(b, 'videos_used_this_month'),
    countToday: () => countVideoToday(b.id),
    consumeCredit: () => consumeVideoCredit(b.id),
  }, hasIncludedLeft);
  if (alloc.source === 'none') return videoLimitReply(actor, alloc.reason);
  const funded = alloc.source === 'credit';
  const giveBack = async () => { // nothing was queued: return exactly what was taken
    if (funded) await refundVideoCredit(b.id); else { await refundQuota(b.id, 'videos_used_this_month'); await uncountVideoToday(b.id); }
  };

  // INTERIM (replaced by the usage ledger): anything that fails after the allowance was taken gives it back, and a job row that was
  // written but never queued is marked failed, so neither a retry nor the stuck-video cleanup can charge or refund it twice.
  let jobId: string | null = null;
  const plan = PLANS[actor.business.subscription_tier];
  const isMiniPlan = !funded && plan.videoLength === 'mini';
  const wanted = p.voice ?? (p.pidgin ? 'pidgin' : 'english');
  let note: string | null = null;
  try {
    const product = await upsertProduct(actor.business.id, p.productName);
    if (p.priceNgn && !p.clearance) {
      await db.from('products').update({ selling_price_ngn: p.priceNgn, updated_at: new Date().toISOString() }).eq('id', product.id);
    }
    const insertJob = (voiceLanguage: string) => db.from('video_jobs').insert({
      business_id: actor.business.id,
      product_id: product.id,
      raw_image_urls: p.rawPaths,
      include_watermark: plan.watermark !== 'none',
      is_clearance: !!p.clearance,
      delivery_info: p.deliveryInfo,
      voice_language: voiceLanguage,
      ...(funded ? { credit_funded: true } : {}), // a bought credit = a full-length video (migration 008)
    }).select('id').single();
    let { data, error } = await insertJob(wanted === 'yoruba' ? 'yoruba' : wanted === 'pidgin' ? 'pidgin' : 'en-NG');
    if (error && wanted === 'yoruba') {
      // The database rule that allows a Yoruba voice (migration 006) is not applied yet: still make the video, in English, and say so.
      console.error('[video] Yoruba not allowed by the database yet (migration 006?):', error.message);
      ({ data, error } = await insertJob('en-NG'));
      note = '⚠️ The Yoruba voice is not switched on yet, so this video is in English.';
    }
    if (error || !data) throw new Error(`video_jobs insert: ${error?.message}`);
    jobId = data.id as string;

    const job: VideoJob = { videoId: data.id as string, businessId: actor.business.id, phone: actor.phone };
    await videoQueue.add('render', job, { jobId: `video-${data.id}` });
  } catch (e) {
    if (jobId) await db.from('video_jobs').update({ status: 'failed', error_message: 'could not be queued' }).eq('id', jobId).then(() => undefined, () => undefined);
    await giveBack();
    throw e;
  }
  // How many videos are ahead of this one (waiting or being made, not counting itself): an honest wait instead of a fixed promise.
  const ahead = await videoQueue.getJobCounts('waiting', 'active').then((c) => Math.max(0, (c.waiting ?? 0) + (c.active ?? 0) - 1)).catch(() => 0);

  return reply(actor.phone).text(
    `🎬 Making your ${p.clearance ? '48-hour flash-sale ' : ''}video for *${p.productName}*${p.priceNgn ? ` at ${ngn(p.priceNgn)}` : ''}.`,
    'Customers will see your WhatsApp number on it so they can order.',
    ...(wanted === 'yoruba' && !note ? ['🗣️ Voice: Yoruba'] : []),
    ...(note ? [note] : []),
    ...(p.rawPaths.length > (isMiniPlan ? env.VIDEO_MAX_PHOTOS_MINI : env.VIDEO_MAX_PHOTOS_FULL) ? [`📸 I'll use your best ${isMiniPlan ? env.VIDEO_MAX_PHOTOS_MINI : env.VIDEO_MAX_PHOTOS_FULL} photos (the first ones you sent).`] : []),
    ...(funded ? [`🎟️ Used 1 video credit (${Math.max(0, Number(b.video_credits ?? 1) - 1)} left).`] : []),
    etaLine(ahead, Number(process.env.VIDEO_CONCURRENCY) || 1),
  );
}

/** Clearance video for the oldest dead-stock item, reusing the photos from its last video. */
export async function startClearanceVideo(actor: Actor, b: Business, productId: string): Promise<Reply> {
  const { data: last } = await db.from('video_jobs').select('raw_image_urls').eq('product_id', productId)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  const { data: product } = await db.from('products').select('name, selling_price_ngn').eq('id', productId).single();
  if (!last?.raw_image_urls?.length) {
    return reply(actor.phone).text(`Send me 2–5 photos of *${product?.name}* and I'll turn them into a 48-hour flash-sale video.`);
  }
  const price = Number(product?.selling_price_ngn ?? 0);
  void b;
  return startVideo(actor, {
    productName: product!.name as string,
    priceNgn: price > 0 ? Math.round((price * 0.9) / 100) * 100 : null, // 10% off, rounded
    deliveryInfo: null,
    rawPaths: last.raw_image_urls as string[],
    clearance: true,
  });
}

/** "YORUBA VIDEO": remake the owner's latest video (same photos, product, price) with a different voice. Counts as a new video. */
export async function remakeLastVideo(actor: Actor, voice: Voice): Promise<Reply> {
  const { data: last } = await db.from('video_jobs').select('product_id, raw_image_urls, delivery_info')
    .eq('business_id', actor.business.id).order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (!last?.raw_image_urls?.length) {
    return reply(actor.phone).text('I don\'t have photos from an earlier video yet. Send 2–5 product photos first, and add the word *Yoruba* with the name and price, like _"Cord lace, 17,500, Yoruba"_.');
  }
  const { data: product } = await db.from('products').select('name, selling_price_ngn').eq('id', last.product_id).single();
  if (!product) return reply(actor.phone).text('I couldn\'t find that product. Please send the photos again.');
  return startVideo(actor, {
    productName: product.name as string, priceNgn: Number(product.selling_price_ngn) || null,
    deliveryInfo: (last.delivery_info as string | null) === 'null' ? null : (last.delivery_info as string | null),
    rawPaths: last.raw_image_urls as string[], voice,
  });
}
