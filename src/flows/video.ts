import { etaLine } from '../lib/eta.js';
import { lowestPrice, sizesLine, type SizePrice } from '../lib/sizePrices.js';
import { aheadOfMe, avgRenderMinutes, videoPriority } from '../lib/videoLane.js';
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
import { REAL_PHOTOS_COMMAND, FIX_COMMAND, FIX_FREE_LIMIT, isRecentVideo, isWaitingForFix, parseFix, saysWrong, stopWaitingForFix, takeFreeFix, waitForFix } from '../lib/videoFix.js';
import { looksLikeLedgerEntry } from '../lib/ledgerVerb.js';
import { can } from '../lib/permissions.js';

/** The honest wait sentence for the owner's own place in line (paying customers are served first), using real render times once we have them. Free users are told, truthfully, that paying skips the line. */
async function waitLine(lane: number, jobId: string): Promise<string[]> {
  const ahead = await aheadOfMe(videoQueue, lane, jobId);
  const line = etaLine(ahead, Number(process.env.VIDEO_CONCURRENCY) || 1, await avgRenderMinutes());
  return ahead > 0 && lane >= 9 ? [line, '⭐ Paid plans go to the front of the line. Send *PLANS* to see them.'] : [line];
}

type VideoRequest = { productName: string; priceNgn: number | null; deliveryInfo: string | null; rawPaths: string[]; clearance?: boolean; pidgin?: boolean; voice?: Voice; sizes?: SizePrice[] };

/**
 * A product in sizes ("Palm oil, 1L 2500, 2L 4800"): each size is saved as its own product with its own price (so "sold 2 palm oil 2L" records the right price),
 * and the list goes on the video job so the badge shows every size. Before migration 059 the job can not hold the list: the product then gets the lowest
 * price, so the video still shows a real price. Never throws.
 */
async function saveSizes(businessId: string, productId: string, productName: string, videoId: string, sizes: SizePrice[] | undefined): Promise<void> {
  if (!sizes || sizes.length < 2) return;
  for (const s of sizes) {
    try { const sp = await upsertProduct(businessId, `${productName} ${s.size}`); await db.from('products').update({ selling_price_ngn: s.price, updated_at: new Date().toISOString() }).eq('id', sp.id); } catch { /* the video still goes ahead */ }
  }
  const { error } = await db.from('video_jobs').update({ price_options: sizes }).eq('id', videoId);
  if (error) await db.from('products').update({ selling_price_ngn: lowestPrice(sizes), updated_at: new Date().toISOString() }).eq('id', productId).then(() => undefined, () => undefined);
}
const priceWords = (p: { priceNgn: number | null; sizes?: SizePrice[] }) => (p.sizes && p.sizes.length >= 2 ? ` (${sizesLine(p.sizes)})` : p.priceNgn ? ` at ${ngn(p.priceNgn)}` : '');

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
  if (p.priceNgn && !p.clearance && !(p.sizes && p.sizes.length >= 2)) await db.from('products').update({ selling_price_ngn: p.priceNgn, updated_at: new Date().toISOString() }).eq('id', product.id);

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
  await saveSizes(b.id, product.id, p.productName, videoId, p.sizes);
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
    const lane = videoPriority({ tier: b.subscription_tier, creditFunded: funded });
    await videoQueue.add('render', job, { jobId: `video-${videoId}`, priority: lane });
    const isMiniPlan = !funded && plan.videoLength === 'mini';
    const wait = await waitLine(lane, `video-${videoId}`);
    return reply(actor.phone).text(
      `🎬 Making your ${p.clearance ? '48-hour flash-sale ' : ''}video for *${p.productName}*${priceWords(p)}.`,
      'Customers will see your WhatsApp number on it so they can order.',
      ...(wanted === 'yoruba' && !note ? ['🗣️ Voice: Yoruba'] : []),
      ...(note ? [note] : []),
      ...(p.rawPaths.length > (isMiniPlan ? env.VIDEO_MAX_PHOTOS_MINI : env.VIDEO_MAX_PHOTOS_FULL) ? [`📸 I'll use your best ${isMiniPlan ? env.VIDEO_MAX_PHOTOS_MINI : env.VIDEO_MAX_PHOTOS_FULL} photos.`] : []),
      ...(funded ? [`🎟️ Used 1 video credit (${Math.max(0, Number(b.video_credits ?? 1) - 1)} left).`] : []),
      ...wait,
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
  p: VideoRequest,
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
  const lane = videoPriority({ tier: b.subscription_tier, creditFunded: funded });
  const plan = PLANS[actor.business.subscription_tier];
  const isMiniPlan = !funded && plan.videoLength === 'mini';
  const wanted = p.voice ?? (p.pidgin ? 'pidgin' : 'english');
  let note: string | null = null;
  try {
    const product = await upsertProduct(actor.business.id, p.productName);
    if (p.priceNgn && !p.clearance && !(p.sizes && p.sizes.length >= 2)) {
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
    await saveSizes(actor.business.id, product.id, p.productName, jobId, p.sizes);

    const job: VideoJob = { videoId: data.id as string, businessId: actor.business.id, phone: actor.phone };
    await videoQueue.add('render', job, { jobId: `video-${data.id}`, priority: lane });
  } catch (e) {
    if (jobId) await db.from('video_jobs').update({ status: 'failed', error_message: 'could not be queued' }).eq('id', jobId).then(() => undefined, () => undefined);
    await giveBack();
    throw e;
  }
  // How many videos are ahead of this one (waiting or being made, not counting itself): an honest wait instead of a fixed promise.
  const wait = await waitLine(lane, `video-${jobId}`);

  return reply(actor.phone).text(
    `🎬 Making your ${p.clearance ? '48-hour flash-sale ' : ''}video for *${p.productName}*${priceWords(p)}.`,
    'Customers will see your WhatsApp number on it so they can order.',
    ...(wanted === 'yoruba' && !note ? ['🗣️ Voice: Yoruba'] : []),
    ...(note ? [note] : []),
    ...(p.rawPaths.length > (isMiniPlan ? env.VIDEO_MAX_PHOTOS_MINI : env.VIDEO_MAX_PHOTOS_FULL) ? [`📸 I'll use your best ${isMiniPlan ? env.VIDEO_MAX_PHOTOS_MINI : env.VIDEO_MAX_PHOTOS_FULL} photos (the first ones you sent).`] : []),
    ...(funded ? [`🎟️ Used 1 video credit (${Math.max(0, Number(b.video_credits ?? 1) - 1)} left).`] : []),
    ...wait,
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

// ═════════════════════════ FIX A VIDEO (free) ═════════════════════════

const ASK_FIX = (phone: string) => reply(phone).text(
  '✏️ *What is it really called?*',
  'Send the right name, and a few words about it if you like. I remake the video, no photos needed, and it is free.',
  '_e.g. "Premium honey 500ml, pure honey from Ado"_');

/** The owner tapped "Fix this video" (or said FIX VIDEO with no name): ask for the right name; the next typed message is it. */
export async function askVideoFix(actor: Actor): Promise<Reply> {
  await waitForFix(actor.phone);
  return ASK_FIX(actor.phone);
}

/**
 * Remake the owner's latest video with the right product name (and what they said about it), from the photos already uploaded and cleaned.
 * It re-uses the SAME paid video: nothing is charged, twice per video at most. If the remake cannot be made, the first video stays valid.
 */
export async function fixLastVideo(actor: Actor, fix: { name: string; about: string | null }, opts: { realPhotos?: boolean } = {}): Promise<Reply> {
  const b = actor.business;
  const { data: last } = await db.from('video_jobs').select('id, product_id, status')
    .eq('business_id', b.id).order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (!last) return reply(actor.phone).text('I do not have a video of yours to fix yet. Send 2–5 product photos and I will make one.');
  if (last.status === 'queued' || last.status === 'processing') return reply(actor.phone).text('⏳ Your video is still being made. When it arrives, tap *Fix this video* if anything is wrong.');
  if (last.status !== 'completed') return reply(actor.phone).text('That video did not finish (and it did not count against you). Send the photos again and I will make it.');
  const id = last.id as string;
  const n = await takeFreeFix(id);
  if (n === null) {
    return reply(actor.phone).text(`I have already fixed that video ${FIX_FREE_LIMIT} times. To change it again, send the photos with the right name and price: that makes a new video, which counts like any other.`);
  }

  // The product: if it is the same one, keep it; if the name changed, rename it (it was named wrong), unless the owner already has a product with the new name.
  const { data: product } = await db.from('products').select('id, name').eq('id', last.product_id).maybeSingle();
  let productId = last.product_id as string;
  if (!product || nameKeyOf(product.name as string) !== nameKeyOf(fix.name)) {
    const { data: existing } = await db.from('products').select('id').eq('business_id', b.id).eq('name_key', nameKeyOf(fix.name)).maybeSingle();
    if (existing) productId = existing.id as string;
    else if (product) await db.from('products').update({ name: fix.name, updated_at: new Date().toISOString() }).eq('id', product.id);
    else productId = (await upsertProduct(b.id, fix.name)).id;
  }

  // Back into the queue. Claimed with the status check, so a double tap remakes it once. created_at restarts so the 3-hour "stuck video" clean-up does not cancel (and refund) a remake that is rendering.
  const claimed = await db.from('video_jobs').update({ status: 'queued', product_id: productId, error_message: null, created_at: new Date().toISOString() })
    .eq('id', id).eq('status', 'completed').select('id');
  if (!claimed.data?.length) return reply(actor.phone).text('⏳ That video is already being remade.');
  const lane = videoPriority({ tier: b.subscription_tier, redo: true });
  await videoQueue.add('render', { videoId: id, businessId: b.id, phone: actor.phone, redo: true, about: fix.about, realPhotos: opts.realPhotos === true } satisfies VideoJob, { jobId: `video-${id}-fix${n}`, priority: lane });
  return reply(actor.phone).text(opts.realPhotos ? '🖼️ Remaking your video with your *own photos*, exactly as you took them.' : `🔧 Remaking your video as *${fix.name}*.`, '🆓 Free: no video used. Your first video stays yours until the new one arrives.', ...(await waitLine(lane, `video-${id}-fix${n}`)));
}
/** "Real photos": the pictures looked too edited. Same free remake, from the owner's original photos, product name unchanged. */
export async function remakeWithRealPhotos(actor: Actor): Promise<Reply> {
  const { data: last } = await db.from('video_jobs').select('product_id').eq('business_id', actor.business.id).order('created_at', { ascending: false }).limit(1).maybeSingle();
  const { data: product } = last ? await db.from('products').select('name').eq('id', last.product_id as string).maybeSingle() : { data: null };
  if (!product) return reply(actor.phone).text('I do not have a video of yours to remake yet. Send 2–5 product photos and I will make one.');
  return fixLastVideo(actor, { name: product.name as string, about: null }, { realPhotos: true });
}
const nameKeyOf = (n: string) => n.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Typed words that mean "fix my video": FIX VIDEO [name], the right name after tapping Fix, or (for 30 minutes after a video arrives) "it is Premium Honey, not skin care".
 * null when the message is not about that, so everything else carries on as before.
 */
export async function videoFixHook(actor: Actor, text: string, state: string): Promise<Reply | null> {
  if (!can(actor, 'make_video')) return null;                                  // whoever may not make videos may not fix them
  const t = text.trim();
  if (REAL_PHOTOS_COMMAND.test(t)) return remakeWithRealPhotos(actor);
  const cmd = FIX_COMMAND.exec(t);
  if (cmd) {
    const fix = parseFix(t);
    return fix ? fixLastVideo(actor, fix) : askVideoFix(actor);
  }
  if (state !== 'IDLE') return null;                                           // mid-way through something else (video details, a pending edit): a typed word belongs to that
  if (await isWaitingForFix(actor.phone)) {
    if (/^(?:never\s*mind|nevermind|cancel|stop|forget\s*it|leave\s*it|no\s*thanks?|it(?:'s|\s+is)\s+fine|ok(?:ay)?\s+(?:leave|never))\b/i.test(t)) { await stopWaitingForFix(actor.phone); return reply(actor.phone).text('👍 Okay, I left your video as it is.'); }
    if (looksLikeLedgerEntry(t)) return null;                                  // a sale or expense typed meanwhile is a record, not a name
    const fix = parseFix(t);
    if (!fix) return reply(actor.phone).text('I could not use that as a name. Send just the product name (a few words), like _Premium honey 500ml_.');
    await stopWaitingForFix(actor.phone);
    return fixLastVideo(actor, fix);
  }
  if (await isRecentVideo(actor.phone)) {
    const fix = parseFix(t, { requireIsPhrase: true });
    if (fix) return fixLastVideo(actor, fix);
    if (saysWrong(t)) return askVideoFix(actor);
  }
  return null;
}
