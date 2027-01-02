import { liteBlock, liteOn, starterTag } from '../lib/planOffer.js';
import { lowestPrice, parseSizePrices, type SizePrice } from '../lib/sizePrices.js';
import { checkoutById, runTabCommand, sectionsReply, tabFromBrain, tabsOn } from '../flows/tabs.js';
import { parseSectionsCommand, parseTabCommand } from '../lib/tabs.js';
import { isPaidTierId, PLAN_NAME, PLAN_RANK } from '../config/plans.js';
import { boostMenu, startBoostPurchase } from '../flows/boost.js';
import type { BoostPackId } from '../config/plans.js';
import { extractSource } from '../lib/source.js';
import { isGreeting, welcomeLines } from '../lib/greeting.js';
import { helpFromText, helpPicker, helpTopicReply } from '../flows/help.js';
import { HOW_TO_USE, isHowToUse, parseHelpCommand } from '../lib/help.js';
import { calendarReply } from '../flows/calendar.js';
import { parseCalendarCommand } from '../lib/calendar.js';
import { recordVideoResult } from '../flows/videoResults.js';
import { DelayedError, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { z } from 'zod';
import { env } from '../config/env.js';
import { foundingPrice } from '../lib/pricing.js';
import { FREE_VOICE_PER_DAY, ADVICE_PER_DAY, BOOST_PACKS, PLANS, PRICES_NGN, rewardForTier, TRIAL_DAYS, VIDEO_CREDIT_PACKS } from '../config/plans.js';
import {
  addStaff, getBusiness, claimMessage, findProductBySku, getBatchRows, getSession, latestUndoableBatch, recentProductNames,
  recordCheckoutAttempt, resolveActor, setSession, undoBatch, updateBusiness, uploadFile, downloadFile, consumeQuota, refundQuota, flagScopeForReview, refundUnlessLedgered, createBusiness, debtors,
  type Actor, type Session,
} from '../db/supabase.js';
import { imageBatchQueue, QUEUE, redisConnection } from '../lib/queues.js';
import { ngn, watDateKey } from '../lib/money.js';
import { dailyCount, uncountOnce } from '../lib/rateLimit.js';
import { generateStructured, readBankAlert, routeMessage, transcribeVoice, type BrainResult } from '../services/geminiBrain.js';
import { connectSheet, extractSheetId, SHEETS_SERVICE_EMAIL } from '../services/googleSheets.js';
import { canChoosePayMethod, createCheckoutLink, paymentsLive, PaymentsNotLiveError, type PayMethod } from '../services/paystack.js';
import { pendingPayout } from '../services/payouts.js';
import { stopRenewingAsk, stopRenewingConfirm } from '../flows/stopRenewing.js';
import { adminPayoutCommand, adminTarget, maskAccount, PAYOUT_DETAILS_TTL_MS, setRenewalCredit, submitPayout, withdrawStart } from '../flows/payouts.js';
import { looksLikePersonName, looksLikeShortName } from '../lib/personName.js';
import { addInquiryNote, closeByName, describeAwaitingInquiry, inquiriesReply, waitingForMoreNow, nameInquiry, recordInquiry, removeInquiry, waitingForNameNow } from '../flows/inquiry.js';
import { askedAbout } from '../lib/inquiry.js';
import { askIsInquiry, contactCardReply, forwardButton, isForwarded } from '../flows/forwardInquiry.js';
import { askFeedback, feedbackButton, saveFeedbackText } from '../flows/feedback.js';
import { testimonialButton, testimonialWords } from '../flows/testimonial.js';
import { askWhoIsHappy, askWhoPromised, happyFrom, isHappyReply, isPaymentPromise, promiseFrom } from '../flows/followUps.js';
import { answerStaffQuestion, staffInfoReply } from '../flows/staffQuestion.js';
import { voiceCommand } from '../lib/voiceCommand.js';
import { isPaidTier, planCard } from '../lib/planCard.js';
import { referralSummary } from '../services/referralHold.js';
import { walletLines } from '../lib/referralHold.js';
import { REFERRAL } from '../config/plans.js';
import { downloadMedia, markReadWithTyping, reply, type Reply, type WaInboundMessage } from '../services/whatsapp.js';
import { answerQuery } from '../flows/insights.js';
import {
  acceptMarginShield, attachBuyerToPending, pendingPaidInFull, BTN, bankAlertReply, latestNamelessPending, eachNotTotal, customerPaidDelivery, canTouchBatch, confirmAndRespond, discardPending, linesToDrafts, MAX_LINES_PER_MESSAGE, proposeBatch, quotaReply, undoAndRespond,
} from '../flows/ledger.js';
import { balanceReply } from '../flows/balance.js';
import { parseBalanceCommand, parseMonthStatement } from '../lib/balanceStatement.js';
import { chaseDebtsReply, deadStockPromoReply, statementReply } from '../flows/reports.js';
import { linkReferrer, lookupReferrer, referredLines, referredShops, REF_CODE_RE } from '../flows/referral.js';
import { parseShareKind, referralLink, SHARE_KINDS, SHARE_LABEL, shareText, type ShareKind } from '../lib/shareText.js';
import { parseChaseCommand, parsePromise } from '../lib/debtReminders.js';
import { recordPromise } from '../flows/promises.js';
import { occurredAt } from '../lib/sentAt.js';
import { cashCountReply, splitCommandReply } from '../flows/cashCount.js';
import { addressReply, createQuote, payDetailsReply, quoteCancel, quoteExtend, quotePaid, quotesListReply, payDetailsForWaitingInvoice } from '../flows/quotes.js';
import { parseAddressCommand, parsePayDetailsCommand, parseQuoteCommand } from '../lib/quote.js';
import { FLYER_HELP, FLYER_PER_DAY, aiPosterReply, colourNamed, flyerCaption, flyerReply, flyersOn, FLYERS_OFF, isFlyerCaption, stripAiWord, wantsAiPoster, logoColourPicker, makeLogoReply, parseFlyerOptions, wantsFlyerHelp } from '../flows/flyer.js';
import { parseCount } from '../lib/cashCount.js';
import { askVideoFix, remakeLastVideo, remakeWithRealPhotos, startVideo, videoFixHook } from '../flows/video.js';
import { isWaitingForFix, stopWaitingForFix } from '../lib/videoFix.js';
import { looksLikeLedgerEntry } from '../lib/ledgerVerb.js';
import { addBuyerFromText, startAddBuyer, useAsBuyers } from '../flows/buyers.js';
import { parseBuyerSpec } from '../lib/buyerSpec.js';
import { balanceMenu, BALANCE_ASK, clarifyAnswer, FOLLOW_UP_ASK, followUpMenu } from '../flows/clarify.js';
import { importFileReply, isSheetDocument } from '../flows/importFile.js';
import { exportReply } from '../flows/exportData.js';
import { changeDateFromText, startChangeDate } from '../flows/dateChange.js';
import { dateHint, FUTURE_TEXT, parseDateSpec, splitDate, TOO_OLD_TEXT } from '../lib/dateSpec.js';
import { detectVoice, parseVideoCaption, type Voice } from '../lib/videoCaption.js';
import { createOwnerMagicLink, createUserMagicLink } from '../services/webLink.js';
import { withInterimNotice } from '../lib/interim.js';
import { claimInbound, type ClaimState } from '../lib/inboundClaim.js';
import { currentOpScope, runInScope } from '../lib/opScope.js';
import { sendOnce } from '../lib/sendOnce.js';
import { refundScopeSafely, settleScopeSafely } from '../lib/ledgerActions.js';
import { classifyFailure } from '../lib/failureKind.js';
import { randomUUID } from 'node:crypto';
import { ackImageBatch, adoptOrphanBatch, claimImageBatch, imgBufferKey, inflightInfo, ORPHAN_MAX_AGE_MS } from '../lib/imageBuffer.js';
import { displayPhone } from '../lib/phone.js';
import { alertAdmin, classifyGeminiError } from '../lib/alerts.js';
import { bindUsageToBusiness } from '../lib/usage.js';
import { extractBusinessName, isUnnamed, looksLikeBusinessName, plainNameCandidate, UNNAMED_BUSINESS } from '../lib/businessName.js';
import { aboutAskDue, heardAskDue, nameAskDue, welcomeTail } from '../lib/nameGate.js';
import { firstWinGuide } from '../flows/firstWin.js';
import { forgetPhoto, markPhotoUsed, recallPhoto, rememberPhoto, shouldKeepPhoto } from '../lib/lastPhoto.js';
import { askNameAndPriceForPhoto, flyerFromRememberedPhoto, photoNextStepReply } from '../flows/flyerFromPhoto.js';
import { parseBrandCommand } from '../lib/brandColour.js';
import { brandColourReply } from '../flows/brandColour.js';
import { recordLimitHit, recordPrompt } from '../lib/limitHits.js';
import { shopKind, isServiceShop } from '../lib/shopKind.js';
import { paidByDefault } from '../lib/paidByDefault.js';
import { aboutQuestion, firstWinLines, introLines, kindQuestion, parseArrival, shortWelcomeLines, type Hook } from '../lib/arrival.js';
import { describedBusiness, isSkip, parseAbout, parseHeard, parseKind, type Heard, type Kind } from '../lib/onboardingAnswers.js';
import { looksLikeRooms } from '../lib/roomsGuess.js';
import { adminAlertCommand, deleteDataRequest, missedAlertsReply } from '../flows/adminAlerts.js';
import { deliverHeldVideos } from '../flows/videoDelivery.js';
import { startCreditPurchase, videoLimitReply } from '../flows/videoCredits.js';
import { closeShopReply } from '../flows/close.js';
import { AWAIT_LIST_KEY, AWAIT_LIST_TTL_S, importPhotoReply, listPhotoAskReply } from '../flows/importPhoto.js';
import { isListPhotoCaption } from '../lib/listPhoto.js';
import { catalogueEditReply, catalogueStatsReply } from '../flows/catalogueImport.js';
import { formatGuardStats, readGuardStats, trackGuard } from '../lib/aiGuardStats.js';
import { confirmVoid, fixRecordReply, keepEntryReply, proposeVoid, removeEntryReply } from '../flows/voidEntry.js';
import { askPartAmount, billAmountReply, doneBill, linkExpense, payBill, payBillByName, skipBill, unlinkExpense } from '../flows/billPayments.js';
import { billsHelpReply, cancelBill, confirmBill, editBill, myBillsReply, proposeBill, proposeStopBill, setBillPaused } from '../flows/bills.js';
import { AWAIT_LOGO_KEY, AWAIT_LOGO_TTL_S, logoAskReply, saveLogo, useNameAsLogo } from '../flows/branding.js';
import { customerReceiptReply, latestReceiptBatch } from '../flows/receipts.js';
import {
  ACKNOWLEDGE_REPLY, cancelAction, confirmAction, CORRECT_LAST_REPLY, notSupportedReply, owingContext, proposeClients, proposeDebts, normalisePhone as normaliseNgPhone, proposeProducts, saveCustomerPhone, undoAction,
} from '../flows/records.js';
import { customerMessagesReply, lapsedReply, myClientsReply } from '../flows/clients.js';
import { buttonCapability, can, defineRoute, dispatchCommand, firstDenied, ownerOnlyReply, requiredCapabilities, routeTableProblems, stateCapability, TAB_ACTION_CAPABILITY, type CommandRoute } from '../lib/permissions.js';
import { parseSplitCommand } from '../lib/setAside.js';
import { takeHeldNotices } from '../flows/staffNotices.js';
import { staffCustomerSettingReply, staffExpenseSettingReply } from '../flows/staffSettings.js';
import { checklistReply } from '../flows/onboarding.js';
import { setReminders } from '../flows/reminders.js';
import { adminStatsReply, isAdmin, supportReply } from '../flows/platform.js';
import { maybeOperatorCommand } from '../outreach/jobs.js';

export interface InboundJob { msg: WaInboundMessage; profileName: string | null }
export type InboundJobData = InboundJob & ClaimState;

const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
const IMG_KEY = imgBufferKey;
const IMG_WINDOW_MS = 8000;
const MAX_VIDEO_PHOTOS = 5;
const LOCK_KEY = (phone: string) => `lock:msg:${phone}`;

// ═════════════════════════ SAFE SEND ═════════════════════════

/**
 * Sending the reply must NEVER make BullMQ retry the whole job: by then the message has already been processed
 * (onboarding state advanced, pending ledger rows created, video quota charged), so a retry would run those side
 * effects twice — e.g. the user's "Hi" becoming their business name. We retry only the HTTP send, and only for
 * transient errors (network, 429, 5xx). Permanent errors (expired token, user not allowed, …) are logged, not thrown.
 */
export interface SendOutcome {
  sent: boolean;
  /** Why it was refused (WhatsApp's own words). null when it was sent, or when an earlier run already sent it (a duplicate is not a failure). */
  error: string | null;
  /** WhatsApp's error code, when it gave one. */
  code: number | null;
}

/** Same as sendReplySafely, but says WHY a message failed, so callers can alert with the real reason or hold the message for later. Follow-up messages (Reply.followUp) go out right after, in order. */
export async function sendReplyOutcome(r: Reply, to: string, dedupeKey?: string): Promise<SendOutcome> {
  const out = await sendOneReply(r, to, dedupeKey);
  if (out.error === null) {   // sent, or an earlier run already sent it. A refused message is not followed by its follow-ups.
    let i = 0;
    for (const f of r.followUps) await sendOneReply(f, to, dedupeKey ? `${dedupeKey}:f${i++}` : undefined);
  }
  return out;
}

async function sendOneReply(r: Reply, to: string, dedupeKey?: string): Promise<SendOutcome> {
  let error: string | null = null;
  let code: number | null = null;
  const deliver = async (): Promise<boolean> => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await r.send();
        return true;
      } catch (err) {
        const msg = String((err as Error)?.message ?? err);
        error = msg; code = (err as { code?: number })?.code ?? null;
        const transient = /fetch failed|ECONNRESET|ETIMEDOUT|WhatsApp API (429|5\d\d)\b/.test(msg);
        if (!transient || attempt === 2) {
          console.error(`[send] reply to ${to} not delivered (${transient ? 'gave up after retries' : 'permanent error'}${code ? `, code ${code}` : ''}): ${msg}`);
          // WhatsApp refused the message itself (not a network problem): send the words without the buttons rather than leave the person in silence, and tell the admin.
          const plain = !transient ? r.plainFallback() : null;
          if (plain) {
            try {
              await plain.send();
              void alertAdmin('worker', 'WhatsApp refused a message with buttons; the text was sent without them', msg.slice(0, 160), { key: `btn:${msg.slice(0, 60)}`, cooldownS: 3600 });
              return true;
            } catch (e2) { console.error(`[send] the plain version to ${to} failed too: ${String((e2 as Error)?.message ?? e2)}`); }
          }
          return false;
        }
        await new Promise((res) => setTimeout(res, 1000 * (attempt + 1) ** 2)); // 1s, 4s
      }
    }
    return false;
  };
  if (!dedupeKey) { const sent = await deliver(); return { sent, error: sent ? null : error, code: sent ? null : code }; }
  // With a key the notification is sent at most once even if the job is retried or re-run after a crash (lib/sendOnce.ts).
  // A send that FAILED releases the key, so the retry can still deliver it.
  try {
    const out = await sendOnce(dedupeKey, async () => { if (!(await deliver())) throw new Error('not delivered'); return true; });
    return { sent: out.sent, error: null, code: null };
  } catch { return { sent: false, error: error ?? 'not delivered', code }; }
}

export async function sendReplySafely(r: Reply, to: string, dedupeKey?: string): Promise<boolean> {
  return (await sendReplyOutcome(r, to, dedupeKey)).sent;
}

/** True when a failed job will not be retried: it used all its attempts, or BullMQ gave up on it (e.g. its worker kept dying: attemptsMade is then LOWER than attempts). */
export async function isPermanentFailure(job: { attemptsMade: number; opts: { attempts?: number }; getState(): Promise<string> }): Promise<boolean> {
  if (job.attemptsMade >= (job.opts.attempts ?? 1)) return true;
  return (await (job.getState?.() ?? Promise.resolve('unknown')).catch(() => 'unknown')) === 'failed';
}

// ═════════════════════════ ENTRY ═════════════════════════

export async function processInbound(job: Job<InboundJobData>, token?: string): Promise<void> {
  const { msg, profileName } = job.data;
  const phone = msg.from;

  // Per-user serialisation: a "Confirm" tap must never overtake the message that created the batch.
  const locked = await redis.set(LOCK_KEY(phone), job.id ?? '1', 'PX', 60_000, 'NX');
  if (!locked) {
    await job.moveToDelayed(Date.now() + 400, token);
    throw new DelayedError();
  }
  try {
    // Idempotency for Meta re-deliveries. Claimed AFTER taking the lock and remembered on the job: a job that waited for the
    // lock is re-run with attemptsMade still 0, and re-claiming then would wrongly drop it as a "duplicate"
    // (this silently lost the 2nd/3rd photo when several arrived at once, and any message sent while another was processing).
    // The claim carries a recovery marker (see lib/inboundClaim.ts): a genuine duplicate is dropped, but a retry of the job that made the
    // claim before it crashed is processed. Without the marker, a crash between the database insert and saving `claimed` lost the message.
    if ((await claimInbound(job, msg.id, claimMessage)) === 'duplicate') return;
    void markReadWithTyping(msg.id);
    // Everything this message charges belongs to ONE scope (lib/opScope.ts): charged once even if the job is retried, settled when it succeeds,
    // refunded only if it fails permanently (the failed handler below).
    const scope = `msg:${msg.id}`;
    const { touched } = await runInScope(scope, async () => {
      // If the AI is slow (>12s), tell the user we are on it — once. Silence on WhatsApp reads as "broken".
      const r = await withInterimNotice(() => handle(msg, profileName), env.INTERIM_NOTICE_MS, async () => { await sendOnce(`interim:${msg.id}`, () => reply(phone).text('⏳ Processing your entry...').send()); });
      if (r && !r.isEmpty) {
        // Still no business name? Ask softly on the 3rd and 6th reply AFTER the first win (the first reply is the win itself), inside the same message (one message per action).
        const asked = await redis.get(UNNAMED_KEY(phone));
        let nameAskedNow = false;
        if (asked !== null) {
          await redis.sadd(UNNAMED_COUNT_KEY(phone), msg.id);            // a set of message ids: a retry of the same message does not count twice
          const n = await redis.scard(UNNAMED_COUNT_KEY(phone));
          if (nameAskDue(n)) { nameAskedNow = true; r.text('', '📝 One more thing: what is your business name? Reply like: _my business is Ada Fabrics_. It shows on your receipts, invoices and flyers.'); await redis.set(NAME_ASKED_KEY(phone), '1', 'EX', 86_400); }
        }
        if ((await redis.get(WELCOME_TAIL_KEY(phone)).catch(() => null)) !== null) { await redis.del(WELCOME_TAIL_KEY(phone)).catch(() => 0); r.text(...welcomeTail(TRIAL_DAYS)); }
        let aboutAskedNow = false;
        let heardAskedNow = false;
        // Sign-up is one tap now, so "what do you sell or do?" is asked here, in words, a few replies after the first win. Once, and only when nothing else is waiting for an answer.
        if ((await redis.get(ABOUT_ASK_KEY(phone))) !== null) {
          await redis.sadd(ABOUT_COUNT_KEY(phone), msg.id);
          const idle = (await getSession(phone).catch(() => null))?.current_state === 'IDLE';
          if (aboutAskDue(await redis.scard(ABOUT_COUNT_KEY(phone)), nameAskedNow, idle)) {
            r.text('', ...aboutQuestion(null));
            await setSession(phone, 'ONBOARDING_ABOUT', { late: true, hook: 'generic' });      // anything else they type (a sale, a command) simply carries on as normal
            await redis.del(ABOUT_ASK_KEY(phone), ABOUT_COUNT_KEY(phone));
            aboutAskedNow = true;
          }
        }
        // "How did you hear about Unbarmore?" (no longer asked at sign-up): once, later, with its own buttons, on a reply that has none.
        if (!aboutAskedNow && (await redis.get(HEARD_ASK_KEY(phone))) !== null) {
          await redis.sadd(HEARD_COUNT_KEY(phone), msg.id);
          const idle = (await getSession(phone).catch(() => null))?.current_state === 'IDLE';
          if (heardAskDue(await redis.scard(HEARD_COUNT_KEY(phone)), nameAskedNow, idle, r.isInteractive)) {
            r.text('', '🙏 *Quick one: how did you hear about Unbarmore?* Tap one, or type it: _Instagram_, _a friend_, or the *name or phone number* of the person who told you, so they get thanked.')
              .button('ONB_SRC:facebook', '📘 Facebook').button('ONB_SRC:radio', '📻 Radio').button('ONB_SKIP', 'Skip');
            await setSession(phone, 'ONBOARDING_REFERRAL', { late: true, hook: 'generic' });   // a sale typed instead simply carries on as normal (leaveOnboarding)
            await redis.del(HEARD_ASK_KEY(phone), HEARD_COUNT_KEY(phone));
            heardAskedNow = true;
          }
        }
        // First-win guide: a new shop with no saved entry yet gets ONE next step on replies that have nothing else waiting (src/flows/firstWin.ts).
        if (!nameAskedNow && !aboutAskedNow && !heardAskedNow) {
          const who = await resolveActor(phone).catch(() => null);
          if (who) {
            const idle = (await getSession(phone).catch(() => null))?.current_state === 'IDLE';
            const lines = await firstWinGuide({ phone, shop: who.business, isStaff: who.isStaff, replyText: JSON.stringify(r.toPayload()), replyHasButtons: r.isInteractive, sessionIdle: idle, inboundText: msg.text?.body ?? '' });
            if (lines) r.text(...lines);
          }
        }
        await sendReplySafely(r, phone, `reply:${msg.id}`);             // at most once, even if this job runs again after a crash
      }
    }, { final: () => job.attemptsMade + 1 >= (job.opts.attempts ?? 1) });
    // The work is delivered. Settle exactly the charges THIS run used (an earlier attempt's charge for something this run did not need is given back).
    // If the database is unavailable the settlement is queued, never refunded, and this job still finishes (lib/ledgerActions.ts).
    await settleScopeSafely(scope, touched);
  } finally {
    await redis.del(LOCK_KEY(phone));
  }
}

/** Exported only so the permission tests can drive the real router. */
export async function handle(msg: WaInboundMessage, profileName: string | null): Promise<Reply | null> {
  const phone = msg.from;
  if (msg.type === 'text' && /^admin$/i.test(msg.text?.body?.trim() ?? '') && isAdmin(phone)) return adminStatsReply(phone);
  if (isAdmin(phone)) { // the owner just messaged: their 24h window is open, so hand over any alerts that were waiting
    const missed = await missedAlertsReply(phone);
    if (missed) await sendReplySafely(missed, phone);
  }
  // OUTREACH (internal): the founder's commands (DROP, SENT BATCH, REPLIED 3 …) from the configured operator number only. Everyone else is untouched, with no database work.
  if (msg.type === 'text') {
    const out = await maybeOperatorCommand(phone, msg.text?.body ?? '');
    if (out !== null) return reply(phone).text(out);
  }
  if (msg.type === 'text' && isAdmin(phone) && /^catalogue\s+stats$/i.test(msg.text?.body?.trim() ?? '')) return catalogueStatsReply(phone, redis);
  if (msg.type === 'text' && isAdmin(phone) && /^(?:guard|safety)\s+stats$/i.test(msg.text?.body?.trim() ?? '')) return reply(phone).text(formatGuardStats(await readGuardStats(redis)));
  if (msg.type === 'text' && isAdmin(phone)) {
    const alertCmd = await adminAlertCommand(phone, msg.text?.body ?? ''); // ALERTS · TEST ALERT
    if (alertCmd) return alertCmd;
    const cmd = await adminPayoutCommand(phone, msg.text?.body ?? ''); // PAYOUTS · PAID WD-XXXXXX · REJECT WD-XXXXXX
    if (cmd) { if (cmd.userNotice) await sendReplySafely(cmd.userNotice.reply, cmd.userNotice.to); return cmd.reply; }
  }
  let actor = await resolveActor(phone);
  let session = await getSession(phone);

  if (!actor) {
    const first = await onboarding(msg, session, profileName);
    if (first !== RERUN_AS_SHOP) return first;
    actor = await resolveActor(phone);                    // the shop now exists: handle the first message like any other
    session = await getSession(phone);
    if (!actor) return reply(phone).text('Welcome to Unbarmore! Send that again in a moment and I will record it.');
  }
  bindUsageToBusiness(actor.business.id); // from here on, AI work is attributed to this shop in the usage log
  if (!actor.isStaff) {
    // Staff actions that happened while the owner was outside the free window are handed over now, once.
    const held = await takeHeldNotices(actor.business.id);
    if (held.length) await sendReplySafely(reply(phone).text('👤 *While you were away:*', ...held.flatMap((h) => ['', h])), phone);
  }

  // They just messaged us, so the 24-hour window is open: hand over any finished video WhatsApp refused earlier (before replying to this message).
  await deliverHeldVideos(actor, sendReplyOutcome);

  // The owner asked to set a logo and is now sending it: this photo is the logo, not a product shot.
  const photoId = msg.type === 'image' ? msg.image?.id : msg.type === 'document' && msg.document?.mime_type?.startsWith('image/') ? msg.document.id : null;
  if (photoId && !actor.isStaff) {
    const waiting = await redis.getdel(AWAIT_LOGO_KEY(phone));
    // A photo whose caption says "logo" is a logo, whether or not the owner typed LOGO first.
    const saidLogo = /\blogo\b/i.test((msg.type === 'image' ? msg.image?.caption : msg.document?.caption) ?? '');
    if (waiting !== null || saidLogo) {
      const keep = waiting ?? '-';
      try { await saveLogo(actor, (await downloadMedia(photoId)).data); }
      catch { await redis.set(AWAIT_LOGO_KEY(phone), keep, 'EX', AWAIT_LOGO_TTL_S); return reply(phone).text('I couldn\'t read that picture. Please send your logo again as a normal photo (or as a file).'); }
      return keep !== '-' ? customerReceiptReply(actor, keep) : reply(phone).text('✅ *Your logo is saved.* It now appears at the top of your receipts, invoices and statements.', 'Wrong picture? Send *LOGO* and try again.');
    }
  }

  // A photo of a LIST (customers, prices): after IMPORT PHOTO, or when the caption says so. It stays open for a few minutes so a second page works too.
  if (photoId && !actor.isStaff) {
    const caption = (msg.type === 'image' ? msg.image?.caption : msg.document?.caption) ?? '';
    if ((await redis.get(AWAIT_LIST_KEY(phone))) !== null || isListPhotoCaption(caption)) {
      await redis.set(AWAIT_LIST_KEY(phone), '1', 'EX', AWAIT_LIST_TTL_S);
      let image;
      try { image = await downloadMedia(photoId); } catch { return reply(phone).text('I couldn\'t open that photo. Please send it again.'); }
      return importPhotoReply(actor, redis, image);
    }
  }
  // MY BILLS: after "Part paid" the next message that is nothing but an amount is the payment (anything else is left alone).
  if (msg.type === 'text') {
    const paid = await billAmountReply(actor, redis, msg.text?.body ?? '');
    if (paid) return paid;
  }
  // A product-list photo is open for review: FIX / REMOVE / OK / APPLY / KEEP / SAME / NEW / SHOW act on its numbered lines. Nothing else is taken over (the check is an open review AND a strict command).
  if (msg.type === 'text' && !actor.isStaff) {
    const edited = await catalogueEditReply(actor, redis, msg.text?.body ?? '');
    if (edited) return edited;
  }
  // Anything that is not a photo (a word, a tap) ends "the next photos are lists": product photos for a video must never be swallowed.
  if (!photoId) await redis.del(AWAIT_LIST_KEY(phone));

  // Images are debounced (3–5 product photos arrive as separate webhooks within milliseconds).
  if (msg.type === 'image' && msg.image) {
    await stopWaitingForFix(phone);   // new photos mean a new video: a name typed next is for that one, not a fix
    // Remember a photo with no words ON ARRIVAL, not after the wait below: "make flyer with this" is often typed within seconds, and that text is handled first.
    if (!msg.image.caption) await rememberPhoto(redis as never, phone, { mediaId: msg.image.id, mime: msg.image.mime_type }).catch(() => undefined);
    await redis.set(`img_seen:${phone}`, String(Date.now()), 'EX', 90);   // when the last photo arrived (the next batch waits for a quiet moment)
    await redis.multi()
      .rpush(IMG_KEY(phone), JSON.stringify({ mediaId: msg.image.id, caption: msg.image.caption ?? '', mime: msg.image.mime_type, forwarded: isForwarded(msg) }))
      .pexpire(IMG_KEY(phone), 120_000)
      .exec();
    await imageBatchQueue.add('flush', { phone }, {
      delay: IMG_WINDOW_MS,
      // Sliding window: every new photo replaces the pending flush and restarts the timer. 8s, not 4s: photos forwarded
      // from a gallery over a slow phone connection can arrive more than 4s apart and used to split into two batches.
      deduplication: { id: `img:${phone}`, ttl: IMG_WINDOW_MS, extend: true, replace: true },
    });
    return null;
  }

  const buttonId = msg.interactive?.button_reply?.id ?? msg.interactive?.list_reply?.id ?? msg.button?.payload ?? null;
  if (buttonId) return onButton(actor, buttonId, session);

  // A shared contact card: the name and number of someone the owner is telling us about (kept with the inquiry we just asked "who is this?" about).
  if (msg.type === 'contacts') return actor.isStaff ? null : contactCardReply(actor, msg.contacts);

  // A FORWARDED message is what someone else wrote (usually a customer asking). It is never the owner's own words, so it must not be read as a command, as the answer
  // to a question the bot is asking, or as a sale: it goes straight to the router, which decides whether it is an inquiry or asks the owner.
  if (isForwarded(msg) && msg.type === 'text' && msg.text?.body?.trim()) {
    return runBrain(actor, { text: msg.text.body.trim(), forwarded: true, sentAt: occurredAt(msg.timestamp) }, session);
  }

  // Edit flow: whatever comes next (text OR voice) replaces the pending batch. Nothing was charged for the pending
  // batch (metering happens at confirmation), so there is nothing to refund. A voice note the plan can't take
  // must NOT discard the pending entry — the user would lose it for nothing.
  const voiceBlocked = msg.type === 'audio' && !PLANS[actor.business.subscription_tier].voiceNotes;
  let carriedDate: string | null = null;      // the day of an entry being edited, kept for its replacement
  let replacing: string | null = null;        // the entry being edited: it is only replaced once a REAL replacement entry exists (see runBrain)
  if (session.current_state === 'AWAITING_TX_EDIT' && (msg.type === 'text' || msg.type === 'audio') && !voiceBlocked) {
    // The batch id was saved from a button: confirm it is this person's own entry (own business; for staff, one they logged) before touching it.
    const editing = String(session.pending_payload.batch_id ?? '');
    if (editing) {
      const old = await getBatchRows(editing);
      if (canTouchBatch(actor, old)) {
        // The bot asked "who is the customer?" and the owner answered with just the name: that completes THIS entry. It is not a new entry.
        const typed = msg.text?.body?.trim() ?? '';
        if (typed && looksLikePersonName(typed)) {
          const attached = await attachBuyerToPending(actor, editing, typed);
          if (attached) { await setSession(phone, 'IDLE', {}); return attached; }
        }
        // The day the owner chose (or the time the message was really sent) must survive an edit: the corrected entry is dated like the one it replaces.
        const d = old[0]?.transaction_date, c = old[0]?.created_at as string | undefined;
        if (d && c && Math.abs(Date.parse(d) - Date.parse(c)) > 5 * 60_000) carriedDate = d;
        replacing = editing;
      }
    }
    await setSession(phone, 'IDLE', {});
    session = { ...session, current_state: 'IDLE', pending_payload: {} };
  }

  const text = msg.text?.body?.trim() ?? '';
  if (text) {
    // While a first-time question is open, a hello ("Hi") or a name sentence ("my business name is Ada Fabrics") answers THAT question. They must not
    // reach the greeting / rename commands first (the rename would save the name but never ask question 2). Everything else (MENU, HELP…) is still a command.
    if (session.current_state.startsWith('ONBOARDING_') && (isGreeting(text) || (session.current_state === 'ONBOARDING_NAME' && /^(?:my |our )?(?:business|shop)\b|^(?:rename|change)\b/i.test(text)))) {
      const step = await onState(actor, text, session);
      if (step) return step;
      session = { ...session, current_state: 'IDLE', pending_payload: {} };   // they walked away from the questions (real work, or days later)
    }
    const cmd = await onCommand(actor, text, session);
    if (cmd) return cmd;
    // A sale or expense typed while the bot waits for details of a video or flyer is a RECORD to log, not a product name
    // ("Sold 5 cases of 250ml honey at 7k each" used to start a video and answer with a video-allowance upsell). The half-finished step is dropped.
    if ((session.current_state === 'AWAITING_VIDEO_DETAILS' || session.current_state === 'AWAITING_FLYER_INFO') && looksLikeLedgerEntry(text)) {
      await setSession(phone, 'IDLE', {});
      session = { ...session, current_state: 'IDLE', pending_payload: {} };
    }
    const fixed = await videoFixHook(actor, text, session.current_state);
    if (fixed) return fixed;
    // The bot just asked "who is this?" about a forwarded inquiry: a name and/or a number now belongs to it (30 minutes).
    if (!actor.isStaff && session.current_state === 'IDLE') {
      // Right after "All saved": "he wants 3 rooms" / "she will come Monday" is a note on that enquiry. Only sentences about THEM; a sale, a question or a command goes on as usual.
      // The bot asked for the business name and a short plain name came back ("Ayoadire D&R Limited"): check it with one tap, never guess (it could be a customer).
      if (isUnnamed(actor.business.name) && (await redis.get(NAME_ASKED_KEY(phone)))) {
        const cand = plainNameCandidate(text);
        if (cand && !looksLikeCommand(actor, text, session)) {
          await redis.set(NAME_CAND_KEY(phone), JSON.stringify({ name: cand, text }), 'EX', 3600);
          return reply(phone).text(`📝 Is *${cand}* your business name?`, 'It shows on your receipts, invoices and flyers.').button('BNAME:yes', '✅ Yes, my business').button('BNAME:no', '👥 No, a customer');
        }
      }
      // An invoice was just made with no bank details and the owner replied with them: save, and resend the invoice with them on it.
      const payTo = await payDetailsForWaitingInvoice(actor, text).catch(() => null);
      if (payTo) return payTo;
      const more = await waitingForMoreNow(phone);
      if (more && !looksLikeLedgerEntry(text) && !/\?\s*$/.test(text) && (askedAbout(text) || /^(?:he|she|they|him|her|his|their)\b/i.test(text.trim()))) return addInquiryNote(actor, more, text);
      const waiting = await waitingForNameNow(phone);
      if (waiting) {
        const said = askedAbout(text);   // "They asked about using it in their guest house": what they wanted, for the enquiry just saved
        if (said && !looksLikeLedgerEntry(text)) return describeAwaitingInquiry(actor, waiting, said);
        const num = text.match(/(?:\+?234|0)[\d\s-]{9,13}/)?.[0] ?? null;
        const nm = text.replace(num ?? '', '').replace(/\s+/g, ' ').trim();
        if (num || (nm && looksLikeShortName(nm))) return nameInquiry(actor, waiting, { name: looksLikeShortName(nm) ? nm : null, phone: num });
      }
    }
    // A lone name right after an entry that owes money but has no customer: it is the customer's name (no need to tap Edit first).
    if (session.current_state === 'IDLE' && looksLikePersonName(text)) {
      const waiting = await latestNamelessPending(actor).catch(() => null);
      const attached = waiting ? await attachBuyerToPending(actor, waiting, text) : null;
      if (attached) return attached;
    }
    const stateful = await onState(actor, text, session);
    if (stateful) return stateful;
  }

  if (msg.type === 'audio' && msg.audio && session.current_state === 'AWAITING_FEEDBACK') {
    // They are answering "what would make it better?" by voice: write it down for the team, word for word.
    let said = '';
    try { said = await transcribeVoice(await downloadMedia(msg.audio.id)); } catch { said = ''; }
    if (said.trim()) return saveFeedbackText(actor, said, String(session.pending_payload.stage ?? 'free'), true);
    return reply(phone).text('Sorry, I could not hear that clearly. Please say it again, or type it. (Say *cancel* to skip.)');
  }

  if (msg.type === 'audio' && msg.audio && session.current_state === 'AWAITING_TESTIMONIAL' && session.pending_payload.stage === 'words') {
    // Their experience, by voice: written down word for word, then they are asked whether we may show it.
    let said = '';
    try { said = await transcribeVoice(await downloadMedia(msg.audio.id)); } catch { said = ''; }
    if (said.trim()) return testimonialWords(actor, said);
    return reply(phone).text('Sorry, I could not hear that clearly. Please say it again, or type it. (Say *cancel* to skip.)');
  }

  if (msg.type === 'audio' && msg.audio && session.current_state.startsWith('ONBOARDING_')) {
    // A voice note answering a setup question: listen, then treat the words exactly like a typed answer.
    let said = '';
    try { said = await transcribeVoice(await downloadMedia(msg.audio.id)); } catch { said = ''; }
    if (said) {
      const answered = await onState(actor, said, session);
      if (answered) return answered;
      session = { ...session, current_state: 'IDLE', pending_payload: {} }; // they moved on to real business: carry on below
    } else {
      const skipId = session.current_state === 'ONBOARDING_NAME' ? 'ONB_NSKIP' : session.current_state === 'ONBOARDING_ABOUT' ? 'ONB_ASKIP' : 'ONB_SKIP';
      if (session.current_state === 'ONBOARDING_KIND') return reply(phone).text('Sorry, I could not hear that clearly. Please tap one.').button('ONB_KIND:products', '🛍️ Products').button('ONB_KIND:services', '🛠️ Services').button('ONB_KIND:both', '🔀 Both');
      return reply(phone).text('Sorry, I could not hear that clearly. Please say it again, or type it.').button(skipId, 'Skip');
    }
  }

  if (msg.type === 'audio' && msg.audio) {
    if (!PLANS[actor.business.subscription_tier].voiceNotes) {
      return reply(phone)
        .text(`🎙️ *Speak a full day's sales & expenses in one voice note* — that's Starter (${ngn(PRICES_NGN.starter_5k.monthly)}/mo). On the free plan you can get a *Boost* for a few days (send *BOOST*).`, 'On the free plan, just type it: _"sold 2 lace 50k transfer"_')
        .button('PLANS', '⭐ See plans');
    }
    // The free plan can send voice notes (inside its 60 messages), but each one costs a little to transcribe even if never confirmed, so a daily limit applies.
    if (actor.business.subscription_tier === 'free_limited') {
      const { ok } = await dailyCount(redis, `voice:${phone}:${watDateKey()}`, FREE_VOICE_PER_DAY, currentOpScope() ?? undefined);
      if (!ok) void recordLimitHit(actor.business, 'voice_per_day');   // measurement only
      if (!ok) return reply(phone).text(`🎙️ You've sent ${FREE_VOICE_PER_DAY} voice notes today, the daily limit on the free plan. You can still *type* it, or try again tomorrow.`, `Starter (${ngn(PRICES_NGN.starter_5k.monthly)}/mo): unlimited voice notes.`).button('PLANS', '⭐ See plans');
    }
    // Waiting for the right product name to fix a video: a voice note cannot be turned into a name safely, so ask for it typed (not sent to the AI, which used to mistake it for a stock entry).
    if (await isWaitingForFix(phone)) return reply(phone).text('🎙️ Please *type* the right product name (a few words), like _Premium honey 500ml_, and I will remake the video.');
    const audio = await downloadMedia(msg.audio.id);
    return runBrain(actor, { audio, sentAt: occurredAt(msg.timestamp), carried: carriedDate, replacing, forwarded: isForwarded(msg) }, session);
  }
  if (msg.type === 'document' && msg.document?.mime_type?.startsWith('image/')) {
    const image = await downloadMedia(msg.document.id);
    return runBrain(actor, { image: { ...image, caption: msg.document.caption } }, session);
  }
  if (text) return runBrain(actor, { text, sentAt: occurredAt(msg.timestamp), carried: carriedDate, replacing }, session);

  // A reaction (👍 on a message) is not a request: replying would spam the owner and cost a WhatsApp conversation.
  if (msg.type === 'reaction') return null;
  console.warn('[inbound] unsupported message type from', phone.slice(-4), '→', msg.type, JSON.stringify((msg as { errors?: unknown }).errors ?? null).slice(0, 300));
  if (msg.type === 'unsupported') {
    // WhatsApp sends a hidden "unsupported" wrapper event alongside a multi-photo album. Do NOT wait here (that would hold this
    // phone's processing lock and block the photos themselves): check a few seconds later, on the queue, whether photos arrived.
    await imageBatchQueue.add('unsupported', { phone }, { delay: 7000, deduplication: { id: `unsupp:${phone}`, ttl: 7000 } });
    return null;
  }
  if (msg.type === 'document' && msg.document && isSheetDocument(msg.document)) return importFileReply(actor, redis, msg.document, downloadMedia);
  if (msg.type === 'video' || msg.type === 'document' || msg.type === 'sticker') {
    return reply(phone).text('I can\'t open that kind of file yet. Send product *photos*, a voice note, or type it: _"sold 3 Ankara 45k cash"_');
  }
  return reply(phone).text('I can read text, voice notes and photos. Try: _"sold 3 Ankara 45k cash"_');
}

// ═════════════════════════ ONBOARDING (name → who referred you → what hurts most) ═════════════════════════

const REF_RE = REF_CODE_RE;
const PHOTO_USED_KEY = (mediaId: string) => `photo_used:${mediaId}`;   // a photo already answered by a typed "make flyer": its own "what should I do with it?" is skipped
const UNNAMED_KEY = (phone: string) => `unnamed:${phone}`;
/** The bot just asked "what is your business name?" (24 hours): a plain name sent now is probably the answer, so it is checked with one tap. */
const NAME_ASKED_KEY = (phone: string) => `nameasked:${phone}`;
const HEARD_ASK_KEY = (phone: string) => `heard_ask:${phone}`;          // set at sign-up when we do not know how they heard: asked a few replies after the first win
const HEARD_COUNT_KEY = (phone: string) => `heard_ids:${phone}`;
const WELCOME_TAIL_KEY = (phone: string) => `welcome_tail:${phone}`;    // their first message was handled as work: add the welcome line to that reply
/** onboarding() created the shop and the first message should now be handled as a normal shop message. */
const RERUN_AS_SHOP = Symbol('rerun-as-shop');
/** A first message that is already real work: a voice note, a photo or document, or a typed sale/expense. */
export const firstMessageIsWork = (type: string, text: string): boolean => type === 'audio' || type === 'image' || type === 'document' || (type === 'text' && looksLikeLedgerEntry(text));
const NAME_CAND_KEY = (phone: string) => `namecand:${phone}`;
const ABOUT_ASK_KEY = (phone: string) => `about_ask:${phone}`;          // set when sign-up ended without "what do you sell?": it is asked a few replies later
const ABOUT_COUNT_KEY = (phone: string) => `about_ids:${phone}`;
const UNNAMED_COUNT_KEY = (phone: string) => `unnamed_ids:${phone}`;   // a SET of message ids (the old key held a plain counter: a new name avoids a WRONGTYPE clash)

async function onboarding(msg: WaInboundMessage, session: Session, profileName: string | null): Promise<Reply | typeof RERUN_AS_SHOP> {
  const phone = msg.from;
  const text = msg.text?.body?.trim() ?? '';

  // Staff number not yet added, or an ex-staff of a downgraded business.
  if (session.current_state === 'IDLE' || !['ONBOARDING_NAME', 'ONBOARDING_REFERRAL'].includes(session.current_state)) {
    // Referral deep link: wa.me/<bot>?text=Hi%20UNBAR-XXXX. The shop is created RIGHT AWAY (no name form first), so the very
    // first reply can hand over a result. The business name is asked softly later; "RADIO" / tagged links record their channel.
    const code = text.match(REF_RE)?.[0]?.toUpperCase() ?? null;
    const arrival = parseArrival(text);
    const biz = await createBusiness(phone, UNNAMED_BUSINESS, profileName);
    if (arrival.source === 'outreach') await import('../outreach/convert.js').then((m) => m.markLeadConvertedFromText(text, phone, biz.id)).catch(() => 0);   // signed up from a lead's own link but from another phone: the code in the message ties it to the lead
    if (arrival.source) await updateBusiness(biz.id, { signup_source: arrival.source }).catch(() => undefined);   // migration 017 not run yet: skip quietly
    let referrer: string | null = null;
    if (code) {
      const found = await lookupReferrer(code, biz.id, phone);
      referrer = found.kind === 'found' ? (await linkReferrer(biz, found.referrer.id))?.name ?? null : null;
    }
    // They already told us how they heard (a tagged link or a referral code): do not ask again. Otherwise it is question 3.
    const heardKnown = !!arrival.source || !!referrer || !!code;
    if (arrival.source) await updateBusiness(biz.id, { heard_from: arrival.source }).catch(() => undefined);   // migration 030 not run yet: skip quietly
    // NO QUESTIONS FIRST (from 30 Dec 2026). The live data showed one in five new shops quit at the setup questions (products/services, how they heard)
    // before they ever saw a result. Now every arrival gets the shop at once: a two-line welcome and the first win to copy. "How did you hear" is asked
    // a few replies AFTER the first win (see HEARD_ASK_KEY in the reply loop), and the business name and what they sell are asked later, as before.
    await setSession(phone, 'IDLE', {}, biz.id);
    await redis.del(UNNAMED_COUNT_KEY(phone)); await redis.set(UNNAMED_KEY(phone), '0', 'EX', 14 * 86_400); await armAboutAsk(phone, null);
    if (!heardKnown) { await redis.del(HEARD_COUNT_KEY(phone)); await redis.set(HEARD_ASK_KEY(phone), '0', 'EX', 14 * 86_400); }
    // Their very first message is already work (a voice note, a photo, "sold 2 bags rice 30k"): do it now instead of asking them to send it again.
    // The welcome line rides at the end of that same reply (WELCOME_TAIL_KEY), so it is still one message.
    if (firstMessageIsWork(msg.type, text) && !code && !arrival.source && arrival.hook === 'generic') {   // a pre-filled link message ("Help me track who owes me #outreach…") is an arrival, not a sale
      await redis.set(WELCOME_TAIL_KEY(phone), '1', 'EX', 600);
      return RERUN_AS_SHOP;
    }
    const hello = shortWelcomeLines(profileName ? profileName.split(' ')[0]! : null, !!referrer || !!code);
    return welcomeDone(phone, biz.name, referrer, arrival.hook, null, null, arrival.source === 'lcci' ? [hello[0]!, '🏛️ Great to meet you at the *LCCI* event!', ...hello.slice(1)] : hello);
  }

  if (session.current_state === 'ONBOARDING_NAME') {
    const name = extractBusinessName(text);
    if (!name) return reply(phone).text('I need just the *short name* of your business, the name customers know you by. It will show on your receipts, e.g. _Ada Fabrics_.');
    const biz = await createBusiness(phone, name, profileName);
    const source = (session.pending_payload.source as string | null) ?? null;
    if (source) await updateBusiness(biz.id, { signup_source: source }).catch(() => undefined);   // migration 017 not run yet: skip quietly
    const savedCode = (session.pending_payload.referral_code as string | null) ?? null;
    if (savedCode) {
      const found = await lookupReferrer(savedCode, biz.id, phone);
      const referrer = found.kind === 'found' ? await linkReferrer(biz, found.referrer.id) : null;
      await setSession(phone, 'IDLE', {}, biz.id);
      return welcomeDone(phone, name, referrer?.name ?? null);
    }
    await setSession(phone, 'ONBOARDING_REFERRAL', {}, biz.id);
    return reply(phone)
      .text(`✅ *${name}* is set up. Your ${TRIAL_DAYS}-day free trial has started.`, '', '*Who told you about Unbarmore?* Type their *business name* (or phone number or code) so they get thanked. Or tap Skip.')
      .button('ONB_SKIP', 'Skip');
  }

  // ONBOARDING_REFERRAL — the business exists but resolveActor found it only after createBusiness;
  // this path is reached only if the owner row is missing, which createBusiness guarantees it isn't.
  return reply(phone).text('Type your business name to start.');
}

// ───────── The first questions: products, services or both (ONE TAP) → how you heard (only if we do not know yet) → the first win. What you sell, in words, and the business name come AFTER the first win. Every one can be skipped; none can trap a person. ─────────
const ONBOARDING_MAX_AGE_MS = 48 * 3_600_000;
const hookOf = (p: Record<string, unknown>): Hook => (p.hook === 'flyer' || p.hook === 'debt' || p.hook === 'quiet' || p.hook === 'clarity' || p.hook === 'receipt' || p.hook === 'alert' || p.hook === 'prices' || p.hook === 'asked' ? p.hook : 'generic');
const kindOf = (p: Record<string, unknown>): Kind | null => (p.kind === 'products' || p.kind === 'services' || p.kind === 'both' ? p.kind : null);
const aboutOf = (p: Record<string, unknown>): string | null => (typeof p.about === 'string' && p.about ? p.about : null);

/** true = this person is already doing real work (a sale typed in answer to a question) or left long ago: drop the questions and handle the message normally. */
async function leaveOnboarding(actor: Actor, text: string, session: Session): Promise<boolean> {
  const stale = Date.now() - Number(session.pending_payload._at ?? 0) > ONBOARDING_MAX_AGE_MS;
  // Questions 2 and 3 ask "what do you sell?" / "products or services?", so "I sell radio air time" is the ANSWER, not a sale to log. Only a message with an amount in it counts as a ledger entry there.
  const isAnswer = (session.current_state === 'ONBOARDING_ABOUT' || session.current_state === 'ONBOARDING_KIND') && !/\d/.test(text) && /^\s*(?:i|we)\s+(?:(?:don|just)\s+)*(?:sell|buy)(?![\w-])/i.test(text);
  if (!stale && (isAnswer || !looksLikeLedgerEntry(text))) return false;
  await setSession(actor.phone, 'IDLE', {});
  await startNameAsk(actor);
  return true;
}

/** Question 1. */
async function onboardingName(actor: Actor, text: string, session: Session): Promise<Reply> {
  const p = session.pending_payload;
  const skipped = isSkip(text);
  const name = skipped ? null : extractBusinessName(text);
  if (!skipped && !name && !p.tries) {
    await setSession(actor.phone, 'ONBOARDING_NAME', { ...p, tries: 1 });
    return reply(actor.phone).text('I need just the *short name* of your business, the name customers know you by. It shows on your receipts, e.g. _Ada Fabrics_.').button('ONB_NSKIP', 'Skip for now');
  }
  return afterName(actor, name, p);
}
async function afterName(actor: Actor, name: string | null, p: Record<string, unknown>): Promise<Reply> {
  if (name) { await updateBusiness(actor.business.id, { name }); await redis.del(UNNAMED_KEY(actor.phone)); }
  await setSession(actor.phone, 'ONBOARDING_ABOUT', { hook: hookOf(p), skipHeard: !!p.skipHeard });
  return reply(actor.phone).text(...aboutQuestion(name)).button('ONB_ASKIP', 'Skip');
}

/** Question 2. */
async function onboardingAbout(actor: Actor, text: string, session: Session): Promise<Reply> {
  const p = session.pending_payload;
  const about = parseAbout(text);
  if (!about && !isSkip(text) && !p.tries) {
    await setSession(actor.phone, 'ONBOARDING_ABOUT', { ...p, tries: 1 });
    return reply(actor.phone).text('Tell me in a few words what you sell or do, e.g. _Ankara and lace_ or _braiding and makeup_.').button('ONB_ASKIP', 'Skip');
  }
  return afterAbout(actor, about, p);
}
async function afterAbout(actor: Actor, about: string | null, p: Record<string, unknown>): Promise<Reply> {
  if (about) await updateBusiness(actor.business.id, { about_business: about }).catch(() => undefined);   // migration 030 not run yet: skip quietly
  // Asked a few replies after the first win: there is nothing more to ask, so save it, say thanks and let them carry on.
  if (p.late) { await setSession(actor.phone, 'IDLE', {}); return reply(actor.phone).text(about ? `Thanks! 🙌 I will remember that you sell *${about}*.` : 'No problem 👍 Carry on whenever you are ready.'); }
  await setSession(actor.phone, 'ONBOARDING_KIND', { hook: hookOf(p), skipHeard: !!p.skipHeard, about });
  return askKind(actor.phone);
}
const askKind = (phone: string): Reply => reply(phone).text(...kindQuestion()).button('ONB_KIND:products', '🛍️ Products').button('ONB_KIND:services', '🛠️ Services').button('ONB_KIND:both', '🔀 Both');

/** Question 3: products, services or both. Tapped, or typed in any form. Anything unclear is asked once more, then we move on. */
async function onboardingKind(actor: Actor, text: string, session: Session): Promise<Reply> {
  const p = session.pending_payload;
  const kind = parseKind(text);
  // They typed what they sell instead of tapping ("Ankara and lace"): that is a fine answer. Keep it, and carry on without making them tap.
  const typedAbout = !kind && !isSkip(text) ? describedBusiness(text) : null;
  if (typedAbout) { await updateBusiness(actor.business.id, { about_business: typedAbout }).catch(() => undefined); return afterKind(actor, null, { ...p, about: typedAbout }); }
  if (!kind && !isSkip(text) && !p.tries) {
    await setSession(actor.phone, 'ONBOARDING_KIND', { ...p, tries: 1 });
    return reply(actor.phone).text('Just tap one: do you sell *products*, offer *services*, or *both*?').button('ONB_KIND:products', '🛍️ Products').button('ONB_KIND:services', '🛠️ Services').button('ONB_KIND:both', '🔀 Both');
  }
  return afterKind(actor, kind, p);
}
async function afterKind(actor: Actor, kind: Kind | null, p: Record<string, unknown>): Promise<Reply> {
  if (kind) await updateBusiness(actor.business.id, { business_kind: kind }).catch(() => undefined);   // migration 031 not run yet: skip quietly
  const next = { ...p, kind };
  if (p.skipHeard) return finishOnboarding(actor, null, next);
  await setSession(actor.phone, 'ONBOARDING_REFERRAL', { hook: hookOf(p), about: aboutOf(p), kind });
  return reply(actor.phone)
    .text('*How did you hear about Unbarmore?*', 'Tap one, or just type it: _Instagram_, _a friend_, or the *business name or phone number* of the person who told you, so they get thanked.')
    .button('ONB_SRC:facebook', '📘 Facebook').button('ONB_SRC:radio', '📻 Radio').button('ONB_SKIP', 'Skip');
}

async function saveHeard(actor: Actor, heard: Heard | 'referral'): Promise<void> {
  await updateBusiness(actor.business.id, { heard_from: heard }).catch(() => undefined);   // migration 030 not run yet: skip quietly
}

/** Question 3. Typed: a channel word (Facebook, radio…), "a friend", or the name / phone / code of whoever told them. */
async function referralAnswer(actor: Actor, text: string, session: Session): Promise<Reply> {
  const r = reply(actor.phone);
  const p = session.pending_payload;
  if (isSkip(text)) return finishOnboarding(actor, null, p);
  const heard = parseHeard(text);
  if (heard === 'friend') {
    await saveHeard(actor, 'friend');
    return r.text('Lovely! What is their *business name or phone number*? So they get thanked. Or tap Skip.').button('ONB_SKIP', 'Skip');
  }
  if (heard) { await saveHeard(actor, heard); return finishOnboarding(actor, null, p); }
  const found = await lookupReferrer(text, actor.business.id, actor.phone);
  if (found.kind === 'found') {
    const ref = await linkReferrer(actor.business, found.referrer.id);
    await saveHeard(actor, 'referral');
    return finishOnboarding(actor, ref?.name ?? null, p);
  }
  if (found.kind === 'none') {
    return r.text(`I couldn't find a business called _${text.slice(0, 40)}_ on Unbarmore. Check the spelling, or type their phone number or code. Or tap Skip.`).button('ONB_SKIP', 'Skip');
  }
  if (found.candidates.length === 1) {
    r.text(`Is it *${found.candidates[0]!.name}*?`).button(`REFY:${found.candidates[0]!.id}`, '✅ Yes, that\'s them').button('ONB_SKIP', 'Skip');
  } else {
    r.text('Which one told you about Unbarmore?');
    for (const c of found.candidates) r.button(`REFY:${c.id}`, c.name.slice(0, 20));
  }
  return r;
}

const dashLine = (link: string | null) => link ? `📲 *Your dashboard:* ${link}` : '📲 Type *DASHBOARD* any time for your charts.';

/** Sign-up did not ask what the shop sells in words: ask it a few replies after the first win (see the reply loop). */
async function armAboutAsk(phone: string, about: string | null): Promise<void> {
  if (about) return;
  await redis.del(ABOUT_COUNT_KEY(phone));
  await redis.set(ABOUT_ASK_KEY(phone), '0', 'EX', 14 * 86_400);
}

/** The shop is still "My Business": start counting replies so the name is asked softly AFTER the first win (see the reply loop). */
async function startNameAsk(actor: Actor): Promise<void> {
  if (!isUnnamed(actor.business.name)) return;
  await redis.del(UNNAMED_COUNT_KEY(actor.phone));
  await redis.set(UNNAMED_KEY(actor.phone), '0', 'EX', 14 * 86_400);
}

async function finishOnboarding(actor: Actor, referredBy: string | null, p: Record<string, unknown>): Promise<Reply> {
  await setSession(actor.phone, 'IDLE', {});
  // Asked late (after the first win, see HEARD_ASK_KEY): they are already using the app, so just say thank you. No second welcome.
  if (p.late) return reply(actor.phone).text(`🙏 Thank you!${referredBy ? ` *${referredBy}* will be thanked for sending you.` : ''} Carry on: send your next sale or expense any time.`);
  await startNameAsk(actor);
  await armAboutAsk(actor.phone, aboutOf(p));
  const done = welcomeDone(actor.phone, actor.business.name, referredBy, hookOf(p), aboutOf(p), kindOf(p));
  // A guest house, hotel, restaurant or bar keeps a running bill per room or table: ask once, after the welcome. Nothing is switched on unless they say yes.
  if (looksLikeRooms(actor.business.name, aboutOf(p)) && actor.business.tabs_enabled !== true) done.followUp(roomsQuestion(actor.phone));
  return done;
}

const roomsQuestion = (phone: string): Reply => reply(phone)
  .text('🛏️ *Do you keep a running bill for each room or table?*', 'For a guest house, hotel, restaurant or bar: add food, drinks and deposits to a room or table as they happen, and settle it all at checkout. Your sales are then split into Rooms, Food and Bar.')
  .button('ROOMS:on', '✅ Yes, switch on').button('ROOMS:off', 'No, thanks');

/** Room or table bills on or off, for this shop. Anyone's choice to make, and always reversible. */
async function setRooms(actor: Actor, on: boolean): Promise<Reply> {
  if (!can(actor, 'business_settings')) return ownerOnlyReply(actor, 'business_settings');
  const failed = await updateBusiness(actor.business.id, { tabs_enabled: on }).then(() => false, () => true);
  if (failed) return reply(actor.phone).text('I could not change that just now. Please try again in a little while.');
  return on
    ? reply(actor.phone).text('🛏️ *Room and table bills are on.*', '', '• Open: _OPEN ROOM 4 Mr Okon 3 nights 30k a night deposit 50k transfer_', '• Add: _ROOM 4 ordered 2 jollof 6k_ (or send a voice note)', '• The bill: _ROOM 4_ · all open: _TABS_', '• Check out: _ROOM 4 CHECKOUT_', '• Money by section: _SECTIONS_', '', 'You can also do all of this in the app, under *Room bills*. Say *ROOMS OFF* to turn it off.')
    : reply(actor.phone).text('👍 Room and table bills are off. Say *ROOMS ON* any time you want them.');
}

/** Last onboarding message: the first win for where they came from, or ONE question that decides what we help them remember first. */
function welcomeDone(phone: string, name: string, referredBy: string | null, hook: Hook = 'generic', about: string | null = null, kind: Kind | null = null, before: string[] = []): Reply {
  const r = reply(phone).text(...before, ...firstWinLines(hook, isUnnamed(name) ? null : name, about, kind), ...(referredBy ? ['', `🎁 *${referredBy}* will be thanked for sending you.`] : []));
  if (hook === 'generic') r.button('PAIN_OWE', '💸 Who owes me').button(kind === 'services' ? 'PAIN_PROFIT' : 'PAIN_STOCK', kind === 'services' ? '📊 My profit' : '📦 Stock & prices').button('PAIN_FOLLOW', '📞 Who to follow up');
  return r;
}

export type PainKind = 'PAIN_OWE' | 'PAIN_STOCK' | 'PAIN_FOLLOW' | 'PAIN_PROFIT' | 'PAIN_START';

/** The first small win for each thing owners forget. One action, one example they can copy: and only what the app really does. */
async function painReply(actor: Actor, kindIn: PainKind): Promise<Reply> {
  const kind: PainKind = kindIn === 'PAIN_STOCK' && isServiceShop(actor.business) ? 'PAIN_PROFIT' : kindIn;   // a service shop has no stock to count: show profit instead
  const link = await createOwnerMagicLink(actor.business.id).catch(() => null); // never let a link problem block this
  const body = kind === 'PAIN_OWE'
    ? [
        '💸 *Let\'s make sure you never forget who owes you.*',
        'Tell me who owes you. Type or send a voice note:',
        '_Femi owes me 14k, Kalu 28k, Mama Tunde 9k_',
        '',
        'Then say *ASK FOR MONEY*. I write a polite reminder for each person and you send it with one tap. When someone promises a day, say _Femi will pay Friday_ and I\'ll remind you that morning.',
      ]
    : kind === 'PAIN_STOCK'
    ? [
        '📦 *Let\'s make sure you never run out, and never sell too cheap.*',
        'Tell me what you have, what it cost you and what you sell it for:',
        '_I have 50 lace, cost 15k, selling 20k_',
        '',
        'When you buy more at a new price, say _bought 10 lace 17k each_. I\'ll warn you when an item is about to finish, and when a price rise means your selling price is now too low.',
      ]
    : kind === 'PAIN_FOLLOW'
    ? [
        '📞 *Let\'s make sure you never forget who to follow up.*',
        'Name the customer when you tell me a sale:',
        '_sold 2 lace 50k to Mama Tunde_',
        '',
        'Every morning I\'ll tell you which customers have gone quiet and who to call. Send *BRING BACK* any time and I\'ll write the messages for you. Sent someone an invoice? I\'ll remind you before it expires.',
      ]
    : kind === 'PAIN_PROFIT'
    ? [
        '📊 *Let\'s find what you really make.*',
        'Send your last sale, the way you\'d tell a friend:',
        '_sold 2 bags rice 30k cash_',
        '',
        'Then tell me what it cost you: _rice costs me 22k_. I\'ll show what you really made after cost, not just money in.',
      ]
    : [
        '🚀 *Easiest start:* tell me your last sale, the way you\'d tell a friend. Type or send a voice note:',
        '_sold 2 bags rice 30k cash_',
        '',
        'Or send 2–3 product photos with the name and price and I\'ll make a sales video, or one photo with *flyer Ankara gown 15k* for a ready poster.',
      ];
  return reply(actor.phone).text(
    ...body,
    '',
    dashLine(link),
    '⏰ Every morning at *7 AM* I\'ll remind you who owes you and who to call back. Reply *REMINDERS OFF* to pause.',
    'Type *START* to see your progress, or *REFER* to earn cash for every shop you bring.',
  );
}

// ═════════════════════════ STATEFUL REPLIES ═════════════════════════

const VideoDetailsSchema = z.object({
  product_name: z.string().optional(),
  price_ngn: z.number().int().nonnegative().optional(),
  delivery_info: z.string().optional(),
  pidgin: z.boolean(),
});

async function onState(actor: Actor, text: string, session: Session): Promise<Reply | null> {
  // A half-finished conversation is checked like a command: what is this person allowed to be in the middle of? (unlisted states are refused to staff)
  const stateNeeds = stateCapability(session.current_state);
  if (stateNeeds && !can(actor, stateNeeds)) { await setSession(actor.phone, 'IDLE', {}); return ownerOnlyReply(actor, stateNeeds); }
  const p = session.pending_payload;
  switch (session.current_state) {
    case 'ONBOARDING_NAME': case 'ONBOARDING_ABOUT': case 'ONBOARDING_KIND': case 'ONBOARDING_REFERRAL': {
      if (await leaveOnboarding(actor, text, session)) return null;
      return session.current_state === 'ONBOARDING_NAME' ? onboardingName(actor, text, session) : session.current_state === 'ONBOARDING_ABOUT' ? onboardingAbout(actor, text, session) : session.current_state === 'ONBOARDING_KIND' ? onboardingKind(actor, text, session) : referralAnswer(actor, text, session);
    }
    case 'AWAITING_FLYER_INFO': {
      if (/^(?:cancel|stop|no|nevermind|never mind)$/i.test(text.trim())) { await setSession(actor.phone, 'IDLE', {}); return reply(actor.phone).text('OK, cancelled. Send a photo with *flyer* any time.'); }
      const pick = parseFlyerOptions(text);
      if (!flyerCaption(pick.caption)) return reply(actor.phone).text('I need the *product name* and *price*, like _Oyin Ado 7k_. (Say *cancel* to stop.)');
      const { ok } = await dailyCount(redis, `flyer:${actor.phone}:${watDateKey()}`, FLYER_PER_DAY, currentOpScope() ?? undefined);
      await setSession(actor.phone, 'IDLE', {});
      if (!ok) return reply(actor.phone).text(`You've made ${FLYER_PER_DAY} pictures today. Try again tomorrow.`);
      const photo = await downloadFile('raw-images', String(p.path ?? ''));
      // "AI flyer Premium oil 4k" typed at this step means the AI poster (1 video credit), not the free template.
      if (wantsAiPoster(text)) { const ext = String(p.path ?? '').split('.').pop()?.toLowerCase(); return aiPosterReply(actor, { data: photo, mimeType: ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg' }, text); }
      return flyerReply(actor, photo, pick.caption, pick.palette !== 0 ? pick.palette : Number(p.palette ?? 0), pick.tag ?? (typeof p.tag === 'string' ? p.tag : undefined), !colourNamed(text) && Number(p.palette ?? 0) === 0);
    }
    case 'AWAITING_DATE': {
      // Waiting for a day. If what came is plainly a new sale or expense, drop the question and log it as usual.
      if (parseDateSpec(text).kind === 'invalid' && looksLikeLedgerEntry(text.slice(0, 300))) { await setSession(actor.phone, 'IDLE', {}); return null; }
      return changeDateFromText(actor, text, typeof p.batch_id === 'string' ? p.batch_id : null);
    }
    case 'AWAITING_TESTIMONIAL': {
      // Waiting for their words (or for Yes / Keep private). "cancel" leaves it; a sale typed meanwhile is a sale, never a testimonial.
      if (/^(?:cancel|skip|stop|no|nevermind|never mind)$/i.test(text.trim())) { await setSession(actor.phone, 'IDLE', {}); return reply(actor.phone).text('👍 No problem. Thank you!'); }
      if (looksLikeLedgerEntry(text)) { await setSession(actor.phone, 'IDLE', {}); return null; }
      if (p.stage === 'consent') return reply(actor.phone).text('Tap *Yes, you can* or *Keep it private* above. (Say *cancel* to skip.)');
      return testimonialWords(actor, text);
    }
    case 'AWAITING_FEEDBACK': {
      // Waiting for what they want to tell us. A plain "cancel" leaves it; a sale typed meanwhile is a sale, not feedback.
      if (/^(?:cancel|skip|stop|no|nevermind|never mind)$/i.test(text.trim())) { await setSession(actor.phone, 'IDLE', {}); return reply(actor.phone).text('👍 OK. Send *FEEDBACK* any time you want to tell us something.'); }
      if (looksLikeLedgerEntry(text)) { await setSession(actor.phone, 'IDLE', {}); return null; }
      return saveFeedbackText(actor, text, String(p.stage ?? 'free'));
    }
    case 'AWAITING_BUYER': {
      // Waiting for a buyer's name. If what came is not a name but plainly a new sale or expense, drop the question and log it as usual.
      if (parseBuyerSpec(text).kind === 'invalid' && looksLikeLedgerEntry(text) && !/^(?:cancel|stop|no|skip)$/i.test(text.trim())) { await setSession(actor.phone, 'IDLE', {}); return null; }
      return addBuyerFromText(actor, text, typeof p.batch_id === 'string' ? p.batch_id : null);
    }
    case 'AWAITING_VIDEO_DETAILS': {
      // Waiting for video details but they asked for something else ("can you make a flyer"): do not read that as a product name.
      if (wantsFlyerHelp(text)) { await setSession(actor.phone, 'IDLE', {}); return reply(actor.phone).text(...(flyersOn() ? FLYER_HELP : FLYERS_OFF)); }
      // Deterministic first: "Cord lace, 17,500 for 5 yards, Yoruba" needs no AI guess.
      // One product in sizes with their own prices ("Palm oil, 1L 2500, 2L 4800, 3L 7k"): every size and price goes on the video.
      const sized = parseSizePrices(detectVoice(text).rest);
      if (sized) {
        await setSession(actor.phone, 'IDLE', {});
        return startVideo(actor, { productName: sized.name, priceNgn: lowestPrice(sized.sizes), sizes: sized.sizes, deliveryInfo: sized.delivery, rawPaths: (p.image_paths as string[]) ?? [], voice: detectVoice(text).voice ?? undefined });
      }
      const quick = parseVideoCaption(text);
      if (quick) {
        await setSession(actor.phone, 'IDLE', {});
        return startVideo(actor, { productName: quick.name, priceNgn: quick.price, deliveryInfo: quick.delivery, rawPaths: (p.image_paths as string[]) ?? [], voice: quick.voice });
      }
      const wanted = detectVoice(text).voice;
      const d = await generateStructured({
        schema: VideoDetailsSchema,
        system: 'Extract product name, selling price in whole Naira ("15k"=15000) and delivery info from a Nigerian seller\'s message. pidgin=true if written in Pidgin.',
        parts: [{ text }],
      });
      if (!d.product_name || !d.price_ngn) {
        return reply(actor.phone).text('I need the *product name* and *price*. E.g. _"Ankara gown, 15k, delivery 2k"_');
      }
      await setSession(actor.phone, 'IDLE', {});
      return startVideo(actor, {
        productName: d.product_name, priceNgn: d.price_ngn, deliveryInfo: d.delivery_info ?? null,
        rawPaths: (p.image_paths as string[]) ?? [], voice: wanted ?? (d.pidgin ? 'pidgin' : 'english'),
      });
    }
    case 'AWAITING_PAYOUT_DETAILS': {
      // Don't let a forgotten WITHDRAW swallow tomorrow's "sold 2 lace…": the state expires.
      if (Date.now() - Number(p.at ?? 0) > PAYOUT_DETAILS_TTL_MS) { await setSession(actor.phone, 'IDLE', {}); return null; }
      if (/^(cancel|stop|no)$/i.test(text.trim())) { await setSession(actor.phone, 'IDLE', {}); return reply(actor.phone).text('Okay, cancelled. Your wallet is unchanged.'); }
      const res = await submitPayout(actor, text);
      const target = adminTarget();
      if (res.adminNotice && target) await sendReplySafely(res.adminNotice, target); // ADMIN_PHONE must have messaged the bot in the last 24h (Meta rule); PAYOUTS always lists pending ones
      return res.reply;
    }
    case 'AWAITING_SHEET_LINK': {
      const id = extractSheetId(text);
      if (!id) return reply(actor.phone).text('Paste the full Google Sheet link (starts with https://docs.google.com/spreadsheets/…).');
      await setSession(actor.phone, 'IDLE', {});
      if (!(await connectSheet(id))) {
        return reply(actor.phone).text(`I can't write to that sheet yet. Share it with *${SHEETS_SERVICE_EMAIL}* as Editor, then paste the link again.`);
      }
      await updateBusiness(actor.business.id, { google_sheet_id: id });
      return reply(actor.phone).text('✅ Google Sheet connected. Every confirmed record now appears there live.');
    }
    default:
      return null;
  }
}

// ═════════════════════════ COMMANDS (deterministic, no LLM cost) ═════════════════════════

/** One-tap sign-in link to the web app (also behind the 📲 Open my app button on the morning note). */
async function dashboardReply(actor: Actor): Promise<Reply> {
  if (actor.isStaff) {
    const mine = await createUserMagicLink(actor.business.id, actor.user.id);
    if (!mine) return reply(actor.phone).text('You asked for several links just now. Please wait a few minutes and try again.');
    return reply(actor.phone).text('📲 *Your Unbarmore page:*', mine, '', 'One tap, no password. The link works once and expires in 15 minutes. Add it to your Home Screen to open it like an app. You can record a sale or a payment there, and see what you recorded today.');
  }
  const link = await createOwnerMagicLink(actor.business.id);
  if (!link) return reply(actor.phone).text('You asked for several links just now. Please wait a few minutes and try again.');
  return reply(actor.phone).text(
    '📊 *Your dashboard and business advisor:*', link, '',
    'One tap, no password. Link works once and expires in 15 minutes. Add it to your Home Screen to open it like an app.',
  );
}

/**
 * TYPED COMMANDS: a table, not a chain of ifs. Each route says what it matches and what it needs (`capability`), and `dispatchCommand`
 * (src/lib/permissions.ts) checks the permission BEFORE the route's `run` is called. So a command added here without a classification is refused
 * to staff, and the type will not compile without one. Order matters: the first matching route wins, exactly as the old chain did.
 *
 * Rules for a new command: give it an `id`, a `match` that only reads the text, a `capability` from ALL_CAPABILITIES (add one in permissions.ts,
 * and list it in STAFF_ALLOWED only if staff should have it), and put ALL its work (reads and writes) inside `run`.
 * Then add an example to ROUTE_EXAMPLES in src/tests/staffPermissions.test.ts, which fails for any route without one.
 *
 * `match` runs BEFORE the permission check, so it may only read the text: no await, no database, no network, no state. The test "every route's match
 * function only reads the message text" fails if a match calls anything but a reviewed pure parser (PURE_HELPERS in that test), and a Promise returned from
 * `match` is never treated as a match. Put every read and write inside `run`.
 */
interface CommandContext { actor: Actor; t: string; upper: string; session: Session }

export const COMMAND_ROUTES: CommandRoute<CommandContext>[] = [
  defineRoute({ id: 'undo', match: (c) => c.upper === 'UNDO', capability: 'undo_own_entry',
    run: async (c) => undoAndRespond(c.actor, await latestUndoableBatch(c.actor.business.id, c.actor.user.id)) }),
  // Name the buyer of a sale that is already recorded: "BUYER Segun Obanla", "BUYER 3 Segun, 2 Mrs Olanrewaju", "that was for Segun". A bare "BUYER" asks who.
  defineRoute({ id: 'add-buyer', match: (c) => c.t.match(/^(?:buyers?\b[:\s-]*(?:(?:is|are|was|were)\s+)?(.*)|(?:that|it|this)(?:\s+(?:sale|one))?\s+was\s+(?:for|to)\s+(.+))$/i), capability: 'record_sale',
    run: async (c, m) => { const arg = (m?.[1] ?? m?.[2] ?? '').trim(); return arg ? addBuyerFromText(c.actor, arg, null) : startAddBuyer(c.actor, null); } }),
  // Put entries that are still waiting for Confirm on the day they really happened: "DATE yesterday", "DATE Monday", "DATE 28 Nov". A bare "DATE" asks which day.
  defineRoute({ id: 'change-date', match: (c) => c.t.match(/^(?:change\s+)?date(?:\s*(?:to|is|was|:|-)?\s+(.{2,30}))?$/i), capability: 'backdate_entries',
    run: async (c, m) => { const arg = (m?.[1] ?? '').trim(); return arg ? changeDateFromText(c.actor, arg, null) : startChangeDate(c.actor, null); } }),
  // Take my records out: "EXPORT", "export month", "download my records", "send me my data".
  defineRoute({ id: 'export', match: (c) => c.t.match(/^(?:export|backup|download|send me|give me|get)(?:\s+(?:all\s+)?(?:of\s+)?(?:my|the))?(?:\s+(?:data|records?|sales|ledger|books|csv|excel|spreadsheet|backup|file))*(?:\s+(?:for\s+)?(?:this\s+|the\s+)?(?:last\s+)?(week|month|all|everything))?$/i), capability: 'export_records',
    run: (c, m) => { const w = (m?.[1] ?? 'all').toLowerCase(); return exportReply(c.actor, w === 'week' ? 'week' : w === 'month' ? 'month' : 'all'); } }),
  defineRoute({ id: 'stop_renewing', match: (c) => /^(?:STOP|CANCEL|END)\s+(?:MY\s+)?(?:RENEW(?:AL|ING)?|AUTO[\s-]?RENEW(?:AL|ING)?|PLAN|SUBSCRIPTION)$/.test(c.upper), capability: 'change_plan', run: (c) => stopRenewingAsk(c.actor) }),
  defineRoute({ id: 'plans', match: (c) => ['PLANS', 'UPGRADE', 'PAY', 'SUBSCRIBE'].includes(c.upper), capability: 'view_subscription', run: (c) => plansMenu(c.actor) }),
  // The owner gets the dashboard; a staff member gets their OWN page (record a sale, see their own entries): the permission is decided by who asks.
  defineRoute({ id: 'dashboard', match: (c) => ['DASHBOARD', 'WEB', 'CHAT', 'LOGIN', 'APP'].includes(c.upper), capability: (_m, c) => (c.actor.isStaff ? 'open_staff_app' : 'open_dashboard'), run: (c) => dashboardReply(c.actor) }),
  defineRoute({ id: 'starter', match: (c) => c.upper === 'STARTER', capability: 'view_subscription', run: async (c) => {
    const { actor } = c;
    if (!paymentsLive()) return paymentsSoonReply(actor.phone);
    return payReply(actor, 'starter_5k', 'monthly');
  } }),
  defineRoute({ id: 'support', match: (c) => c.upper === 'SUPPORT', capability: 'use_help', run: (c) => supportReply(c.actor.phone) }),
  defineRoute({ id: 'close', match: (c) => /^close( the)?( shop)?$|^closing$/i.test(c.t), capability: 'view_day_summary', run: (c) => closeShopReply(c.actor) }),
  defineRoute({ id: 'who-owes', match: (c) => /^who dey owe me\??$/i.test(c.t), capability: 'view_debtors',
    run: async (c) => reply(c.actor.phone).text(await answerQuery(c.actor, { kind: 'debtors' })) }),
  // "RECEIPT Ada" = Ada's receipt. "RECEIPTS" / "RECEIPT ALL" = one for every buyer of the latest entry (after a catch-up): it counts them and asks before sending.
  defineRoute({ id: 'receipt', match: (c) => c.t.match(/^(receipts?)(?:\s+(.{2,40}))?$/i), capability: 'make_receipt', run: async (c, m) => {
    const who = m[2]?.trim();
    if (!who && /^receipts$/i.test(m[1]!) || who && /^(?:all|everyone|everybody|each|every ?one|all buyers|all of them)$/i.test(who)) return customerReceiptReply(c.actor, await latestReceiptBatch(c.actor), undefined, 'all');
    return customerReceiptReply(c.actor, await latestReceiptBatch(c.actor, who), who);
  } }),
  defineRoute({ id: 'remake-video', match: (c) => c.t.match(/^(?:(yoruba|pidgin|english) video|video (?:in )?(yoruba|pidgin|english)|make (?:it|that|the video) (?:in )?(yoruba|pidgin|english))$/i),
    capability: 'remake_video', run: (c, m) => remakeLastVideo(c.actor, (m[1] ?? m[2] ?? m[3])!.toLowerCase() as Voice) }),
  defineRoute({ id: 'delete-data', match: (c) => /^delete (?:all )?my (?:data|account)$/i.test(c.t), capability: 'request_data_deletion',
    run: (c) => deleteDataRequest(c.actor.phone, { business: c.actor.business.name, role: c.actor.isStaff ? 'staff' : 'owner' }) }),
  defineRoute({ id: 'brand-colour', match: (c) => parseBrandCommand(c.t), capability: 'business_settings', run: (c, m) => brandColourReply(c.actor, m) }),
  defineRoute({ id: 'rename-business',
    // staff: only a clear rename command is a command; "my shop is closed" from staff is just a sentence for the AI
    // "my business is X" is only a rename while the shop still has no name (the first-day flow). Once it has one, "my shop is closed today" is just a sentence.
    match: (c) => {
      const explicit = c.t.match(/^(?:rename (?:my )?(?:business|shop)|(?:my )?(?:business|shop) name(?: is)?|change (?:my )?(?:business|shop) name(?: to)?)\s+(.{2,80})$/i);
      const loose = !explicit && isUnnamed(c.actor.business.name) ? c.t.match(/^(?:my )?(?:business|shop) is\s+(.{2,80})$/i) : null;
      const m = explicit ?? loose;
      return m && (!c.actor.isStaff || /^(rename|change)/i.test(c.t)) ? m : null;   // staff: only a clear rename command is a command
    },
    capability: 'business_settings', run: async (c, m) => {
      const newName = extractBusinessName(m[1]!) ?? '';
      if (!looksLikeBusinessName(newName)) return reply(c.actor.phone).text('That doesn\'t look like a business name. Try: _RENAME BUSINESS Ada Fabrics_');
      await updateBusiness(c.actor.business.id, { name: newName });
      await redis.del(UNNAMED_KEY(c.actor.phone));
      return reply(c.actor.phone).text(`✅ Done. Your business is now *${newName}*. It shows on new receipts and in your app.`);
    } }),
  defineRoute({ id: 'buy-videos', match: (c) => /^(?:buy|get|more|extra)\s+(?:extra\s+)?videos?$|^video credits?$|^extra videos?$/i.test(c.t), capability: 'buy_credits', run: (c) => videoLimitReply(c.actor, 'ask') }),
  defineRoute({ id: 'my-number', match: (c) => c.t.match(/^(?:my|sales|shop|video) (?:whatsapp )?number(?:\s+(.+))?$/i), capability: 'business_settings', run: (c, m) => setSalesNumber(c.actor, m[1]?.trim()) }),
  defineRoute({ id: 'import-photo', match: (c) => /^(?:import\s+(?:from\s+)?photo|photo\s+import|read\s+my\s+(?:notebook|book)|(?:import|add|load)\s+(?:my\s+)?(?:customers?|clients?|products?|list)\s+from\s+(?:a\s+|my\s+)?(?:photo|picture|pic|notebook|book))$/i.test(c.t), capability: 'record_clients', run: async (c) => {
    await redis.set(AWAIT_LIST_KEY(c.actor.phone), '1', 'EX', AWAIT_LIST_TTL_S);
    return listPhotoAskReply(c.actor.phone, c.actor.business.id);
  } }),
  // MY BILLS: the money an owner pays again and again (rent, salaries, fuel). Templates only: nothing here is an expense. Owner only.
  defineRoute({ id: 'my-bills', match: (c) => /^(?:my\s+)?bills?$/i.test(c.t), capability: 'manage_bills', run: (c) => myBillsReply(c.actor) }),
  defineRoute({ id: 'add-bill', match: (c) => c.t.match(/^(?:add|new|set\s*up|setup)\s+(?:a\s+|my\s+)?bill\b[\s:,-]*(.*)$/is), capability: 'manage_bills', run: (c, m) => (m?.[1] ?? '').trim() ? proposeBill(c.actor, redis, m![1]!) : billsHelpReply(c.actor.phone) }),
  defineRoute({ id: 'edit-bill', match: (c) => c.t.match(/^edit\s+bill\s+(.+)$/is), capability: 'manage_bills', run: (c, m) => editBill(c.actor, m![1]!) }),
  defineRoute({ id: 'pause-bill', match: (c) => c.t.match(/^pause\s+bill\s+(.+)$/is), capability: 'manage_bills', run: (c, m) => setBillPaused(c.actor, m![1]!, true) }),
  defineRoute({ id: 'resume-bill', match: (c) => c.t.match(/^(?:resume|restart|unpause)\s+bill\s+(.+)$/is), capability: 'manage_bills', run: (c, m) => setBillPaused(c.actor, m![1]!, false) }),
  defineRoute({ id: 'stop-bill', match: (c) => c.t.match(/^(?:stop|cancel|delete|remove)\s+bill\s+(.+)$/is), capability: 'manage_bills', run: (c, m) => proposeStopBill(c.actor, redis, m![1]!) }),
  defineRoute({ id: 'bill-paid', match: (c) => c.t.match(/^bill\s+paid\s+(.+)$/is), capability: 'record_expense', run: (c, m) => payBillByName(c.actor, m![1]!) }),
  defineRoute({ id: 'bill-done', match: (c) => c.t.match(/^bill\s+done\s+(.+)$/is), capability: 'manage_bills', run: (c, m) => doneBill(c.actor, m![1]!) }),
  defineRoute({ id: 'bill-skip', match: (c) => c.t.match(/^bill\s+skip\s+(.+)$/is), capability: 'manage_bills', run: (c, m) => skipBill(c.actor, { name: m![1]! }) }),
  // REMOVE ENTRY: take an OLDER saved entry out of the books (UNDO only works for 5 minutes). Owner only; shows what will change first.
  defineRoute({ id: 'remove-entry', match: (c) => c.t.match(/^(?:remove|delete|void)\s+(?:an?\s+|the\s+|that\s+|my\s+)?(?:old\s+|wrong\s+|duplicate\s+|earlier\s+|double\s+)?(?:entry|entries|record|records|sale|sales|transaction|transactions)(?:\s+(.+))?$/is), capability: 'void_entries', run: (c, m) => removeEntryReply(c.actor, m?.[1] ?? '') }),
  defineRoute({ id: 'fix-record', match: (c) => c.t.match(/^fix this record:\s*(.+)$/is), capability: 'void_entries', run: (c, m) => fixRecordReply(c.actor, m![1]!) }),
  defineRoute({ id: 'logo', match: (c) => c.upper === 'LOGO', capability: 'business_settings', run: async (c) => {
    await redis.set(AWAIT_LOGO_KEY(c.actor.phone), '-', 'EX', AWAIT_LOGO_TTL_S);
    return logoAskReply(c.actor.phone);
  } }),
  defineRoute({ id: 'logo-remove', match: (c) => ['LOGO REMOVE', 'NO LOGO', 'REMOVE LOGO'].includes(c.upper), capability: 'business_settings', run: async (c) => {
    await useNameAsLogo(c.actor);
    return reply(c.actor.phone).text('✅ Done. Your business name is now your logo on receipts.');
  } }),
  defineRoute({ id: 'my-clients', match: (c) => ['MY CLIENTS', 'MY CUSTOMERS', 'CLIENTS', 'CUSTOMERS'].includes(c.upper), capability: 'view_customers', run: (c) => myClientsReply(c.actor) }),
  defineRoute({ id: 'lost-customers', match: (c) => ['LOST CUSTOMERS', 'MY LOST CUSTOMERS', 'LOST CLIENTS', 'CUSTOMERS I LOST', 'LOSTCUSTOMERS'].includes(c.upper), capability: 'view_lapsed_customers', run: (c) => lapsedReply(c.actor) }),
  defineRoute({ id: 'win-back', match: (c) => ['WIN BACK', 'WINBACK', 'WIN-BACK', 'BRING BACK', 'BRING BACK CUSTOMERS', 'BRINGBACK'].includes(c.upper), capability: 'customer_outreach', run: (c) => customerMessagesReply(c.actor, 'winback') }),
  defineRoute({ id: 'thank', match: (c) => ['THANK', 'THANK CUSTOMERS', 'THANK BEST CUSTOMERS', 'VIP'].includes(c.upper), capability: 'customer_outreach', run: (c) => customerMessagesReply(c.actor, 'thank_top') }),
  defineRoute({ id: 'getting-started', match: (c) => ['START', 'GETTING STARTED', 'GUIDE', 'HOW IT WORKS', 'HOW DOES THIS WORK', 'HOW DOES IT WORK'].includes(c.upper), capability: 'view_setup_checklist', run: (c) => checklistReply(c.actor) }),
  defineRoute({ id: 'reminders-off', match: (c) => ['REMINDERS OFF', 'STOP', 'UNSUBSCRIBE', 'STOP REMINDERS', 'MORNING OFF'].includes(c.upper), capability: 'business_settings', run: async (c) => {
    await setReminders(c.actor.business.id, false);
    return reply(c.actor.phone).text('✅ Done. I\'ll stop the 7 AM and 9 PM notes. Everything else still works. Type *REMINDERS ON* any time to turn them back on.');
  } }),
  defineRoute({ id: 'reminders-on', match: (c) => ['REMINDERS ON', 'START REMINDERS', 'MORNING ON'].includes(c.upper), capability: 'business_settings', run: async (c) => {
    await setReminders(c.actor.business.id, true);
    return reply(c.actor.phone).text('✅ Back on. You\'ll hear from me at 7 AM (who to follow up) and 9 PM (how your day went).');
  } }),
  defineRoute({ id: 'invoice-action', match: (c) => parseQuoteCommand(c.t),
    capability: (q) => (q.action === 'paid' ? 'invoice_mark_paid' : q.action === 'extend' ? 'invoice_extend' : 'invoice_cancel'),
    run: (c, q) => {
      if (q.action === 'paid') return quotePaid(c.actor, { no: q.no }, q.method, q.amount);
      if (q.action === 'extend') return quoteExtend(c.actor, { no: q.no }, q.days);
      return quoteCancel(c.actor, { no: q.no });
    } }),
  defineRoute({ id: 'invoices', match: (c) => ['INVOICES', 'MY INVOICES', 'OPEN INVOICES', 'INVOICE', 'QUOTES', 'MY QUOTES', 'OPEN QUOTES'].includes(c.upper), capability: 'view_invoices', run: (c) => quotesListReply(c.actor) }),
  defineRoute({ id: 'invoice-address', match: (c) => parseAddressCommand(c.t), capability: 'business_settings', run: (c, m) => addressReply(c.actor, m) }),
  defineRoute({ id: 'invoice-bank-details', match: (c) => parsePayDetailsCommand(c.t), capability: 'business_settings', run: (c, m) => payDetailsReply(c.actor, m) }),
  defineRoute({ id: 'boost', match: (c) => ['BOOST', 'BOOST ME', 'MY BOOST', 'TOP UP', 'TOPUP', 'PAY AS YOU GO'].includes(c.upper), capability: 'view_subscription', run: (c) => boostMenu(c.actor) }),
  defineRoute({ id: 'calendar', match: (c) => parseCalendarCommand(c.upper), capability: 'use_help', run: (c, m) => calendarReply(c.actor, m) }),
  // "Make flyer with this" typed AFTER the photo was sent as its own message: use that photo (kept a few minutes). No photo kept → the how-to, as before.
  defineRoute({ id: 'flyer-help', match: (c) => ['FLYER', 'MAKE FLYER', 'FLYERS'].includes(c.upper) || wantsFlyerHelp(c.t) || (c.t.length <= 120 && isFlyerCaption(c.t)), capability: 'make_flyer',
    // While the bot is already waiting for the name and price of a photo it holds, words with "flyer" in them ("AI flyer Honey 4k") answer THAT question.
    run: async (c) => (c.session.current_state === 'AWAITING_FLYER_INFO' ? await onState(c.actor, c.t, c.session) : null) ?? flyerFromRememberedPhoto(c.actor, c.t, redis as never, currentOpScope() ?? undefined) }),
  defineRoute({ id: 'make-logo', match: (c) => ['MAKE LOGO', 'MAKE ME A LOGO', 'LOGO MAKER', 'NEW LOGO'].includes(c.upper), capability: 'business_settings', run: (c) => logoColourPicker(c.actor.phone, null) }),
  defineRoute({ id: 'cash-count', match: (c) => { const n = parseCount(c.t); return n === null ? null : { n }; }, capability: 'cash_count', run: (c, m) => cashCountReply(c.actor, m.n) }),
  defineRoute({ id: 'profit-split', match: (c) => parseSplitCommand(c.t) !== null, capability: 'cash_count', run: (c) => splitCommandReply(c.actor, c.t) }),
  // Room tabs (a shop an admin switched them on for): a room command is only a command there. For every other shop `match` is null and nothing changes.
  defineRoute({ id: 'tab', match: (c) => (tabsOn(c.actor) ? parseTabCommand(c.t) : null), capability: (m) => TAB_ACTION_CAPABILITY[m.kind === 'name' || m.kind === 'phone' ? 'open' : m.kind]!, run: (c, m) => runTabCommand(c.actor, m) }),
  // ROOMS ON / ROOMS OFF: the owner's own switch for room and table bills (a guest house, hotel, restaurant, bar).
  defineRoute({ id: 'rooms-setting', match: (c) => c.t.match(/^rooms?\s+bills?\s+(on|off)$|^(?:rooms?|tabs?|tables?)\s+(on|off)$/i), capability: 'business_settings', run: (c, m) => setRooms(c.actor, (m[1] ?? m[2])!.toLowerCase() === 'on') }),
  defineRoute({ id: 'sections', match: (c) => (tabsOn(c.actor) ? parseSectionsCommand(c.t) : null), capability: 'view_section_split', run: (c, m) => sectionsReply(c.actor, m) }),
  defineRoute({ id: 'chase', match: (c) => parseChaseCommand(c.t), capability: 'chase_debtors', run: (c, m) => chaseDebtsReply(c.actor, m.lang) }),
  defineRoute({ id: 'promise-date', match: (c) => parsePromise(c.t, watDateKey()), capability: 'set_promise_date', run: (c, m) => recordPromise(c.actor, m.name, m.date) }),
  defineRoute({ id: 'promo', match: (c) => c.upper === 'PROMO', capability: 'make_video', run: (c) => deadStockPromoReply(c.actor) }),
  // BALANCE: staff are allowed the route, and balanceReply gives them only a yes/no for ONE customer (never an amount or a statement).
  defineRoute({ id: 'statement-month', match: (c) => parseMonthStatement(c.t), capability: 'view_statement', run: (c, m) => statementReply(c.actor, m) }),
  defineRoute({ id: 'balance', match: (c) => parseBalanceCommand(c.t), capability: 'check_customer_has_balance', run: (c, m) => balanceReply(c.actor, m.name) }),
  // Words that mean more than one thing get a question, not a guess: "balance" (owed? cash? sales?) and "clients to follow" (who owes? who stopped buying?).
  defineRoute({ id: 'my-balance', match: (c) => BALANCE_ASK.test(c.t), capability: 'view_cash', run: (c) => balanceMenu(c.actor) }),
  defineRoute({ id: 'follow-up', match: (c) => FOLLOW_UP_ASK.test(c.t), capability: 'chase_debtors', run: (c) => followUpMenu(c.actor) }),
  defineRoute({ id: 'statement', match: (c) => c.upper === 'STATEMENT', capability: 'view_statement', run: (c) => statementReply(c.actor) }),
  // They tapped "Start free, then choose Starter/Growth" on the website, but they already have an account: take them to paying for THAT plan, not to a hello.
  defineRoute({ id: 'web-plan', match: (c) => c.t.match(/#[a-z0-9]+(?:-[a-z0-9]+)*-(lite|starter|growth)\b/i), capability: 'view_subscription', run: async (c, m) => {
    const picked = m[1]!.toLowerCase();
    if (picked === 'lite' && !liteOn()) return plansMenu(c.actor);   // the website link outlived the switch: offer what is on sale
    const tier = picked === 'growth' ? 'growth_15k' as const : picked === 'lite' ? 'lite' as const : 'starter_5k' as const;
    const b = c.actor.business, name = PLAN_NAME[tier];
    const rank = (t: string) => PLAN_RANK[t] ?? 0;
    if (rank(b.subscription_tier) >= rank(tier)) return reply(c.actor.phone).text(`✅ You are already on *${isPaidTierId(b.subscription_tier) ? PLAN_NAME[b.subscription_tier] : 'Starter'}*.`, '', ...planCard(b));
    const founding = tier === 'growth_15k' ? foundingPrice(b) : null;
    const monthly = founding ?? PRICES_NGN[tier].monthly, yearly = PRICES_NGN[tier].annual;
    return reply(c.actor.phone)
      .text(`🎯 You picked *${name}*: ${ngn(monthly)}/month or ${ngn(yearly)}/year (2 months free).`, 'How do you want to pay?')
      .button(`PAY:${tier}:monthly`, `Monthly ${ngn(monthly)}`.slice(0, 20)).button(`PAY:${tier}:annual`, `Yearly ${ngn(yearly)}`.slice(0, 20)).button('PLANS', 'See all plans');
  } }),
  defineRoute({ id: 'greeting', match: (c) => isGreeting(c.t), capability: 'use_help', run: (c) => welcomeReply(c.actor) }),
  defineRoute({ id: 'help-text', match: (c) => parseHelpCommand(c.t), capability: 'use_help', run: (c, m) => helpFromText(c.actor, m.text) }),
  defineRoute({ id: 'how-to-use', match: (c) => isHowToUse(c.t), capability: 'use_help', run: (c) => reply(c.actor.phone).text(...HOW_TO_USE) }),
  defineRoute({ id: 'menu', match: (c) => ['MENU', '?'].includes(c.upper), capability: 'use_help', run: (c) => helpMenu(c.actor) }),
  defineRoute({ id: 'i-have-paid', match: (c) => c.upper === 'I HAVE PAID', capability: 'view_subscription',
    run: async (c) => {
      const card = planCard((await getBusiness(c.actor.business.id)) ?? c.actor.business, true);
      return reply(c.actor.phone).text(...(card.length ? card : ['Thanks! If you just paid, your plan switches on within a minute. Send *MY PLAN* to check.']));
    } }),
  defineRoute({ id: 'inquiries', match: (c) => ['INQUIRIES', 'MY INQUIRIES', 'INQUIRY', 'LEADS', 'MY LEADS'].includes(c.upper), capability: 'record_inquiry', run: (c) => inquiriesReply(c.actor) }),
  // WON Chinedu / DROP Chinedu: only when an open inquiry has that name, so "won 5 dollars" still goes to the AI.
  defineRoute({ id: 'inquiry-won', match: (c) => c.t.match(/^won\s+(.{2,40})$/i), capability: 'record_inquiry', run: (c, m) => closeByName(c.actor, m[1]!, 'won') }),
  defineRoute({ id: 'inquiry-drop', match: (c) => c.t.match(/^drop\s+(.{2,40})$/i), capability: 'record_inquiry', run: (c, m) => closeByName(c.actor, m[1]!, 'lost') }),
  defineRoute({ id: 'feedback', match: (c) => c.t.match(/^feedback(?:\s+(.{3,800}))?$/i), capability: 'view_subscription', run: (c, m) => (m[1] ? saveFeedbackText(c.actor, m[1], 'free') : askFeedback(c.actor)) }),
  defineRoute({ id: 'staff-info', match: (c) => ['STAFF', 'MY STAFF'].includes(c.upper), capability: 'view_subscription', run: (c) => staffInfoReply(c.actor) }),
  defineRoute({ id: 'my-plan', match: (c) => ['MY PLAN', 'MYPLAN', 'PLAN'].includes(c.upper), capability: 'view_subscription',
    run: async (c) => {
      const card = planCard((await getBusiness(c.actor.business.id)) ?? c.actor.business);
      return card.length ? reply(c.actor.phone).text(...card) : plansMenu(c.actor);
    } }),
  defineRoute({ id: 'withdraw', match: (c) => ['WITHDRAW', 'CASH OUT', 'CASHOUT', 'PAYOUT'].includes(c.upper), capability: 'view_wallet', run: (c) => withdrawStart(c.actor) }),
  // The bare words CASH and CREDIT are also how a person answers "how did they pay?". For staff only the explicit commands are commands, so an ordinary
  // reply from a staff member goes to the AI instead of being refused as a wallet command.
  defineRoute({ id: 'use-credit', match: (c) => (c.actor.isStaff ? ['USE CREDIT', 'USE MY CREDIT'] : ['USE CREDIT', 'USE MY CREDIT', 'CREDIT']).includes(c.upper), capability: 'view_wallet', run: (c) => setRenewalCredit(c.actor, true) }),
  defineRoute({ id: 'keep-cash', match: (c) => (c.actor.isStaff ? ['KEEP CASH', 'KEEP MY CASH'] : ['KEEP CASH', 'CASH', 'KEEP MY CASH']).includes(c.upper), capability: 'view_wallet', run: (c) => setRenewalCredit(c.actor, false) }),
  // SHARE: the message to post on a WhatsApp status or forward to a friend, ready to send. SHARE PIDGIN / SHARE YORUBA / SHARE FRIEND for the others.
  defineRoute({ id: 'share', match: (c) => c.upper.match(/^SHARE(?:\s+(ENGLISH|PIDGIN|YORUBA|FRIEND))?$/), capability: 'view_wallet', run: (c, m) => shareReply(c.actor, parseShareKind(m?.[1]) ?? 'english') }),
  defineRoute({ id: 'refer-wallet', match: (c) => ['REFER', 'WALLET', 'REFERRAL'].includes(c.upper), capability: 'view_wallet', run: async (c) => {
    const { actor } = c; const b = actor.business;
    const sum = await referralSummary(b.id);              // releases anything whose hold has ended, then reads the live numbers
    const wallet = sum ? sum.available : Number(b.referral_wallet_ngn);
    const pend = await pendingPayout(b.id);
    const r = reply(actor.phone).text(
      ...(sum ? walletLines(sum) : [`🎁 Wallet: *${ngn(wallet)}*`]),
      '',
      `• When a shop you bring subscribes, you earn cash on their first payment: *30%* if they pay monthly (Starter ${ngn(rewardForTier('starter_5k'))}, Growth ${ngn(rewardForTier('growth_15k'))}) or *20%* if they pay yearly (Starter ${ngn(rewardForTier('starter_5k', 'annual'))}, Growth ${ngn(rewardForTier('growth_15k', 'annual'))}).`,
      `• They only need to say they were referred by *${b.name}* when they join (or use your code *${b.referral_code}*).`,
      `• A new reward stays *pending* for ${REFERRAL.HOLD_DAYS.monthly} days (${REFERRAL.HOLD_DAYS.annual} days if they pay yearly) in case the payment is refunded, then becomes available. Cash out from ${ngn(REFERRAL.WITHDRAW_MIN_NGN)}: type *WITHDRAW*. Or send *USE CREDIT* to take it off your own renewal instead.`,
      pend ? `\n⏳ Payout pending: ${ngn(pend.amountNgn)} → ${pend.bankName ?? 'bank'} ${maskAccount(pend.accountNumber)}${pend.ref ? ` (${pend.ref})` : ''}` : '',
      '', ...referredLines(await referredShops(b.id)),
      '', 'To bring a shop: send *SHARE* for a message ready to post on your status or forward to a friend.',
    );
    if (wallet >= REFERRAL.WITHDRAW_MIN_NGN && !pend) r.button('WITHDRAW', '💸 Withdraw cash');
    return r;
  } }),
  defineRoute({ id: 'theme', match: (c) => c.upper === 'THEME', capability: 'business_settings', run: (c) => {
    const b = c.actor.business;
    if (!PLANS[b.subscription_tier].themes) { void recordPrompt(b, 'locked_theme'); return reply(c.actor.phone).text('Studio themes are on paid plans.').button('PLANS', '⭐ See plans'); }
    return reply(c.actor.phone).text(`Current video studio: *${b.studio_theme.replace('_', ' ')}*. Pick one:`)
      .listMenu('Choose theme', [
        { id: 'THEME:clean_minimalist', title: 'Natural (default)', description: 'Your photo, tidied. Looks real' },
        { id: 'THEME:luxury_boutique', title: 'Shop shelf', description: 'Tidy shop counter, warm light' },
        { id: 'THEME:outdoor_lifestyle', title: 'Daylight', description: 'Simple natural daylight' },
      ]);
  } }),
  defineRoute({ id: 'rc-number', match: (c) => c.t.match(/^RC\s*[:#]?\s*(\d{4,8})$/i), capability: 'business_settings', run: async (c, m) => {
    await updateBusiness(c.actor.business.id, { rc_number: m[1]! });
    return reply(c.actor.phone).text(`✅ RC ${m[1]} will now appear on your receipts.`);
  } }),
  defineRoute({ id: 'staff-expenses-setting', match: (c) => c.t.match(/^STAFF EXPENSES(?:\s+(ON|OFF))?$/i), capability: 'staff_expense_setting',
    run: (c, m) => staffExpenseSettingReply(c.actor, m[1]?.toUpperCase() as 'ON' | 'OFF' | undefined) }),
  defineRoute({ id: 'staff-customers-setting', match: (c) => c.t.match(/^STAFF CUSTOMERS(?:\s+(ON|OFF))?$/i), capability: 'staff_customer_setting',
    run: (c, m) => staffCustomerSettingReply(c.actor, m[1]?.toUpperCase() as 'ON' | 'OFF' | undefined) }),
  defineRoute({ id: 'add-staff', match: (c) => c.t.match(/^ADD STAFF\s+\+?(\d{10,15})\s+(.{2,60})$/i), capability: 'manage_staff', run: async (c, m) => {
    const { actor } = c; const b = actor.business;
    if (!PLANS[b.subscription_tier].maxStaff) { void recordPrompt(b, 'locked_staff'); return reply(actor.phone).text(`Staff numbers are on Growth (${ngn(PRICES_NGN.growth_15k.monthly)}/mo): up to 10 staff, each sale audited to you.`).button('PLANS', '⭐ See plans'); }
    const res = await addStaff(b.id, normalisePhone(m[1]!), m[2]!.trim());
    return reply(actor.phone).text(
      res === 'ok' ? `✅ ${m[2]} can now log sales from ${m[1]}. You'll get an audit of everything they log.\n\nThey can also use their own page in the app: they send *APP* to this number and get a one-tap link.`
        : res === 'limit' ? 'You have reached 10 staff numbers.' : 'That number is already linked to a business.',
    );
  } }),
  defineRoute({ id: 'sheet', match: (c) => c.upper === 'SHEET', capability: 'business_settings', run: async (c) => {
    const { actor } = c; const b = actor.business;
    if (!PLANS[b.subscription_tier].sheetsSync) { void recordPrompt(b, 'locked_sheets'); return reply(actor.phone).text(`Live Google Sheets sync is on Growth (${ngn(PRICES_NGN.growth_15k.monthly)}/mo).`).button('PLANS', '⭐ See plans'); }
    await setSession(actor.phone, 'AWAITING_SHEET_LINK', {});
    return reply(actor.phone).text('1. Create a Google Sheet', `2. Share it with *${SHEETS_SERVICE_EMAIL ?? '(not configured)'}* as Editor`, '3. Paste the link here');
  } }),
  // Smart Order Code typed alone ("UNB-7K2") → show the product card (price and stock; never cost).
  defineRoute({ id: 'product-card', match: (c) => c.upper.match(/^UNB-[A-Z0-9]{3}$/)?.[0], capability: 'view_product_price_stock', run: async (c, sku) => {
    const p = await findProductBySku(c.actor.business.id, sku);
    if (!p) return null;
    return reply(c.actor.phone).text(`*${p.name}* (${p.sku_code})`, `Price: ${ngn(p.selling_price_ngn)} · Stock: ${Math.max(0, Number(p.stock_qty))}`, '', `To log a sale: _"sold 1 ${sku} cash"_`);
  } }),
];

/** Is this text one of the typed commands (CLOSE, DASHBOARD, INQUIRIES…)? Used so a one-word command is never mistaken for a business name. */
function looksLikeCommand(actor: Actor, raw: string, session: Session): boolean {
  const t = raw.trim(), ctx = { actor, t, upper: t.toUpperCase(), session };
  return COMMAND_ROUTES.some((r) => { try { const m = r.match(ctx as never); return m !== null && m !== undefined && m !== false && m !== ''; } catch { return false; } });
}

async function onCommand(actor: Actor, raw: string, session: Session): Promise<Reply | null> {
  const t = raw.trim();
  return dispatchCommand(COMMAND_ROUTES, { actor, t, upper: t.toUpperCase(), session });
}

const normalisePhone = (p: string) => (p.startsWith('0') ? `234${p.slice(1)}` : p);

/** Shown instead of a payment link while PAYSTACK_SECRET_KEY isn't live: honest, and gives a human route. */
function paymentsSoonReply(to: string): Reply {
  return reply(to).text(
    '💳 Online payment is being switched on — it opens very soon.',
    env.SUPPORT_WHATSAPP_URL ? `Want your plan today? Message us and we'll activate it by hand: ${env.SUPPORT_WHATSAPP_URL}` : 'Please check back shortly — nothing is charged.',
  );
}

function helpMenu(actor: Actor): Reply {
  const b = actor.business;
  return reply(actor.phone).text(
    `*${b.name}*${actor.isStaff ? '' : ` · plan: ${b.subscription_tier}`}`,     // the plan is subscription information: owner only
    '',
    '🎙️ Voice/text a sale, expense or restock',
    '📸 3–5 product photos → sales video',
    '🧾 Transfer screenshot → suspicious-screenshot check',
    '❓ Ask: "who owes me?", "profit this week"',
    '💬 Paste a customer\'s "too cost" → closing replies',
    '👥 MY CLIENTS · LOST CUSTOMERS (who has not bought for 30 days) · BRING BACK (messages to write to them) · LOGO (your receipt logo) · BUY VIDEOS (3 more videos, no watermark, ₦1,500) · MY NUMBER (the number shown on your videos) · RENAME BUSINESS (change your business name)',
    '🧠 Ask me about your business: pricing, customers, stock, cash flow',
    '',
    '📊 DASHBOARD — charts + an AI advisor on the web (unlimited on paid plans)',
    '📄 Say "invoice for Mama Tunde, 2 lace 50k each" for a branded invoice · INVOICES · INV-014 PAID · MY ACCOUNT (bank details) · MY ADDRESS (shown on receipts and invoices)',
    '🖼️ FLYER — send a photo with "flyer Ankara gown 15k" for a ready poster · MAKE LOGO — a free logo',
    '🧾 RECEIPT — receipt for your last sale · 🏪 CLOSE — end-of-day cash check · 💵 COUNT 85000 — tell me the cash you have in hand and I\'ll catch missing money · 💼 SET ASIDE — your evening profit split · 🆘 HELP (stuck? pick your problem)',
    'Commands: INQUIRIES (people who asked your price) · UNDO · ASK FOR MONEY (people who owe you) · BALANCE Mama Tunde · PROMO · STATEMENT (or STATEMENT MONTH / STATEMENT LAST MONTH) · STAFF EXPENSES ON/OFF (let staff record expenses) · THEME · BRAND COLOUR (Starter and Growth) · REFER · PLANS · RC 1234567',
  );
}

/** The reply to "hi" and to "what can you do": short, the same for everyone, free to produce. */
function welcomeReply(actor: Actor): Reply {
  const r = reply(actor.phone).text(...welcomeLines(actor.business.name)).button('LOGHOW', '📝 Log a sale');
  if (can(actor, 'view_profit')) r.button('MYMONEY', '📊 My money today');       // staff are not offered a button they cannot use; ASK FOR MONEY stays in the menu
  return r.button('HELP:more', '🆘 Help');
}

/** The share message, and nothing else, so the owner can post or forward it as it is. The buttons switch language. */
function shareReply(actor: Actor, kind: ShareKind): Reply {
  const b = actor.business;
  const r = reply(actor.phone).text(shareText(kind, referralLink(env.WHATSAPP_DISPLAY_NUMBER, b.referral_code)));
  SHARE_KINDS.filter((k) => k !== kind).slice(0, 3).forEach((k) => r.button(`SHARE:${k}`, SHARE_LABEL[k]));
  return r;
}

/**
 * Paying for a plan. A plan that renews itself can only be paid by CARD (Paystack hides banks, OPay, Moniepoint, transfer and USSD on it), and many shops have no
 * Naira card. So after the plan is picked the shop is asked how it wants to pay: card (renews itself) or transfer/bank (a one-off payment, reminded before it ends).
 * A shop whose wallet credit applies already pays by one-off charge, so it is not asked.
 */
async function payReply(actor: Actor, tier: 'lite' | 'starter_5k' | 'growth_15k', cycle: 'monthly' | 'annual', method?: PayMethod): Promise<Reply> {
  const b = actor.business;
  if (!method && paymentsLive() && canChoosePayMethod(b, tier, cycle)) {
    const period = cycle === 'annual' ? 'year' : 'month';
    return reply(actor.phone).text(
      `*${PLAN_NAME[tier]} ${cycle === 'annual' ? 'yearly' : 'monthly'}*: how do you want to pay?`,
      '',
      `💳 *Card*: renews itself every ${period}. Only cards are shown.`,
      `🏦 *Transfer or bank*: OPay, Moniepoint, any bank, or USSD. You pay again each ${period}, and I remind you before it ends.`,
    ).button(`PAY:${tier}:${cycle}:card`, '💳 Card').button(`PAY:${tier}:${cycle}:transfer`, '🏦 Transfer / bank');
  }
  const link = await createCheckoutLink(b, tier, cycle, method ?? 'card').catch((e) => { if (e instanceof PaymentsNotLiveError) return null; throw e; });
  if (!link) return paymentsSoonReply(actor.phone);
  await recordCheckoutAttempt({ business_id: b.id, tier, cycle, method: link.walletApplied > 0 ? 'transfer' : (method ?? 'card'), source: 'whatsapp', amount_ngn: link.amountNgn, reference: link.reference });   // for the admin's Revenue page; never blocks the payment
  const how = method === 'transfer' ? 'bank, transfer or USSD' : 'card, transfer or USSD';
  return reply(actor.phone).text(
    `Tap to pay *${ngn(link.amountNgn)}*${link.walletApplied ? ` (${ngn(link.walletApplied)} wallet applied)` : ''} — ${link.walletApplied ? 'card, transfer or USSD' : how}:`,
    link.url,
    '',
    method === 'transfer' || link.walletApplied ? `Your plan activates the moment payment lands, and runs for a ${cycle === 'annual' ? 'year' : 'month'}. I will remind you before it ends. ✅` : 'Your plan activates the moment payment lands. ✅',
  );
}

function plansMenu(actor: Actor): Reply {
  const b = actor.business;
  const paid = isPaidTier(b.subscription_tier);
  const free = b.subscription_tier === 'free_limited' || b.subscription_tier === 'boost';
  const trying = paid ? false : true;                       // anyone not on a paid plan can try a single video
  const growthMonthly = foundingPrice(b);
  // They told me they have staff: Growth is the plan that reports every staff sale to them, so it goes first.
  const staffFirst = b.has_staff === 'yes' && b.subscription_tier !== 'growth_15k';
  const starterRows = [
    { id: 'PAY:starter_5k:monthly', title: 'Starter monthly', description: `${ngn(PRICES_NGN.starter_5k.monthly)} / month` },
    { id: 'PAY:starter_5k:annual', title: 'Starter yearly', description: `${ngn(PRICES_NGN.starter_5k.annual)} / year — 2 months free` },
  ];
  const liteRows = liteOn() ? [
    { id: 'PAY:lite:monthly', title: 'Lite monthly', description: `${ngn(PRICES_NGN.lite.monthly)} / month` },
    { id: 'PAY:lite:annual', title: 'Lite yearly', description: `${ngn(PRICES_NGN.lite.annual)} / year — 2 months free` },
  ] : [];
  const growthRows = [
    { id: 'PAY:growth_15k:monthly', title: 'Growth monthly', description: growthMonthly ? `${ngn(growthMonthly)} / month (founding)` : `${ngn(PRICES_NGN.growth_15k.monthly)} / month` },
    { id: 'PAY:growth_15k:annual', title: 'Growth yearly', description: `${ngn(PRICES_NGN.growth_15k.annual)} / year — 2 months free` },
  ];
  const rows = [
    ...(staffFirst ? [...growthRows, ...liteRows, ...starterRows] : [...liteRows, ...starterRows, ...growthRows]),   // cheapest first (Growth first only for a shop with staff)
    ...(trying ? [
      { id: 'BUYV3', title: 'Test: 3 videos', description: `${VIDEO_CREDIT_PACKS.BUYV3.label}, no watermark, no plan` },
    ] : []),
    ...(free ? [
      { id: 'BOOST1', title: 'Boost 2 days', description: `${ngn(BOOST_PACKS.BOOST1.ngn)}: Starter-style features` },
      { id: 'BOOST2', title: 'Boost 5 days', description: `${ngn(BOOST_PACKS.BOOST2.ngn)}: Starter-style features` },
    ] : []),
  ];
  const starterBlock = [
    `⭐ *Starter*${starterTag()}: ${ngn(PRICES_NGN.starter_5k.monthly)}/mo or ${ngn(PRICES_NGN.starter_5k.annual)}/yr (2 months free)`,
    `• Unlimited logging, voice notes, debt reminders`,
    `• ${PLANS.starter_5k.videos_used_this_month} HD videos a month, no watermark`,
    `• Branded invoices with payment plans and expiry reminders`,
    `• Your own brand colour on receipts, invoices and flyers`,
  ];
  const growthBlock = [
    growthMonthly ? `🚀 *Growth*: *${ngn(growthMonthly)}/mo* founding price, locked until ${new Date(b.founding_until!).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })}` : `🚀 *Growth*: ${ngn(PRICES_NGN.growth_15k.monthly)}/mo or ${ngn(PRICES_NGN.growth_15k.annual)}/yr (2 months free)`,
    `• Everything in Starter`,
    `• ${PLANS.growth_15k.videos_used_this_month} videos a month · 10 staff numbers · Google Sheets`,
  ];
  return reply(actor.phone)
    .text(
      ...(paid ? [`✅ You are on *${isPaidTierId(b.subscription_tier) ? PLAN_NAME[b.subscription_tier] : 'Starter'} · ${b.billing_cycle === 'annual' ? 'Yearly' : 'Monthly'}*. Send *MY PLAN* for the details.`, ''] : []),
      '*Unbarmore plans*',
      '',
      ...(staffFirst ? ['👥 You told me you have staff: *Growth* reports every sale they record to you.', ''] : []),
      ...(staffFirst ? [...growthBlock, ...(liteOn() ? ['', ...liteBlock()] : []), '', ...starterBlock] : [...(liteOn() ? [...liteBlock(), ''] : []), ...starterBlock, '', ...growthBlock]),
      '',
      '💡 If one customer pays a ₦20,000 debt, that covers two months.',
      ...(trying ? [`🎟️ *Want to test it first?* Pick *Test: 3 videos* (${ngn(VIDEO_CREDIT_PACKS.BUYV3.ngn)}) in the list: no watermark, no plan.`] : []),
      Number(b.referral_wallet_ngn) > 0 ? `🎁 Your ${ngn(b.referral_wallet_ngn)} wallet is applied automatically.` : '',
      !paymentsLive() ? '\n_Online payment opens very soon — pick a plan and we\'ll sort it with you._' : '',
      '', '👇 Tap *Choose plan*',
    )
    .listMenu('Choose plan', rows);
}

// ═════════════════════════ BUTTONS ═════════════════════════

async function onButton(actor: Actor, id: string, session: Session): Promise<Reply | null> {
  const [kind, a, b2, c2] = id.split(':');
  // Every button is checked like the command it stands for. A button id that is not in the table is refused to staff (default-deny).
  const buttonNeeds = buttonCapability(id);
  if (!can(actor, buttonNeeds)) return ownerOnlyReply(actor, buttonNeeds);
  switch (kind) {
    case 'TXC': return confirmAndRespond(actor, a!, async (pid) => (await redis.set(`costask:${pid}`, '1', 'EX', 3 * 86_400, 'NX')) === 'OK', async () => (await redis.set(`nametip:${actor.business.id}`, '1', 'EX', 2 * 86_400, 'NX')) === 'OK');
    case 'TXE':
      // Editing undoes the old entry, so it must be this person's own entry (own business; a staff member: one they logged).
      if (!canTouchBatch(actor, await getBatchRows(a ?? ''))) return reply(actor.phone).text('That entry has expired. Send it again.');
      await setSession(actor.phone, 'AWAITING_TX_EDIT', { batch_id: a });
      return reply(actor.phone).text('✏️ Send the correct version (text or voice note) and I\'ll replace it.');
    case 'TXP': return eachNotTotal(actor, a ?? '');
    case 'TXF': return pendingPaidInFull(actor, a ?? '');
    case 'PRM': return promiseFrom(actor, a);
    case 'HAP': return happyFrom(actor, a);
    case 'BNAME': {
      const raw = await redis.get(NAME_CAND_KEY(actor.phone));
      await redis.del(NAME_CAND_KEY(actor.phone));
      if (!raw) return reply(actor.phone).text('That one has expired. Send it again like: _my business is Ada Fabrics_.');
      const { name, text } = JSON.parse(raw) as { name: string; text: string };
      if (a === 'yes') {
        await updateBusiness(actor.business.id, { name });
        await redis.del(UNNAMED_KEY(actor.phone), NAME_ASKED_KEY(actor.phone));
        return reply(actor.phone).text(`✅ Done. Your business is now *${name}*. It shows on new receipts and in your app.`);
      }
      await redis.del(NAME_ASKED_KEY(actor.phone));        // not the business name: handle it the usual way, and do not ask about plain names again today
      return runBrain(actor, { text }, await getSession(actor.phone));
    }
    case 'TXV': return customerPaidDelivery(actor, a ?? '');
    case 'TXD': return startChangeDate(actor, a ?? null);
    case 'TXB': return startAddBuyer(actor, a ?? null);
    case 'TXA': return useAsBuyers(actor, a ?? '');
    case 'TXX': return discardPending(actor, a!);
    case 'TXU': return undoAndRespond(actor, a!);
    case 'ACTOK': return confirmAction(actor, redis, a!);
    case 'ACTNO': return cancelAction(actor, redis, a!);
    case 'ACTUNDO': return undoAction(actor, redis, a!);
    case 'VOIDPICK': return proposeVoid(actor, a ?? '');
    case 'VOIDYES': return confirmVoid(actor, a ?? '');
    case 'VOIDNO': return keepEntryReply(actor);
    case 'BILLOK': return confirmBill(actor, redis, a!);
    case 'BILLNO': return cancelBill(actor, redis, a!);
    case 'BILLPAY': return payBill(actor, a ?? '', b2 ?? null, null);
    case 'BILLPART': return askPartAmount(actor, redis, a ?? '', b2 ?? '');
    case 'BILLSKIP': return skipBill(actor, { id: a ?? '', due: b2 ?? '' });
    case 'BILLLINK': return linkExpense(actor, a ?? '', b2 ?? '', c2 ?? '');
    case 'BILLUNLINK': return unlinkExpense(actor, a ?? '');
    case 'RCPT': return customerReceiptReply(actor, a!, undefined, b2, (r, key) => sendReplySafely(r, actor.phone, `bulk:${currentOpScope() ?? randomUUID()}:${a}:${key}`));
    case 'LOGO': {
      if (actor.isStaff) return reply(actor.phone).text('Only the owner can change the logo.');
      const batch = b2 && b2 !== '-' ? b2 : null;
      if (a === 'ask') { await redis.set(AWAIT_LOGO_KEY(actor.phone), batch ?? '-', 'EX', AWAIT_LOGO_TTL_S); return logoAskReply(actor.phone); }
      if (a === 'make') return logoColourPicker(actor.phone, batch);
      if (a === 'keep') return reply(actor.phone).text('👍 Done. This logo stays on your receipts and invoices. You can change it any time: send a photo with the word *logo*.');
      await useNameAsLogo(actor);
      return batch ? customerReceiptReply(actor, batch) : reply(actor.phone).text('✅ Done. Your business name is your logo on receipts.');
    }
    case 'LOGOC': {
      if (actor.isStaff) return reply(actor.phone).text('Only the owner can change the logo.');
      const batch = b2 && b2 !== '-' ? b2 : null;
      const made = await makeLogoReply(actor, Number(a) || 0);
      if (!batch) return made;
      await sendReplySafely(made, actor.phone);               // show the new logo, then carry on to the receipt they were waiting for
      return customerReceiptReply(actor, batch);
    }
    case 'TABPM': return checkoutById(actor, a!, b2);
    case 'QPAID': return quotePaid(actor, { id: a }, null);
    case 'QPM': return quotePaid(actor, { id: a }, (['cash', 'transfer', 'pos'] as const).find((m) => m === b2) ?? null, c2 && /^\d+$/.test(c2) ? Number(c2) : null);
    case 'QEXT': return quoteExtend(actor, { id: a }, 3);
    case 'QCAN': return quoteCancel(actor, { id: a });
    case 'HELP':
      if (a === 'ok') return reply(actor.phone).text('🙌 Glad that helped. Send *HELP* any time you are stuck.');
      if (a === 'more' || !a) return helpPicker(actor.phone);
      return helpTopicReply(actor, a);
    case 'VRES': return recordVideoResult(actor, a, b2);
    case 'STF': return answerStaffQuestion(actor, a);
    case 'PHOTO': {   // "Make a flyer" under a photo that was sent on its own: ask for the name and price, using that photo
      const photo = a === 'flyer' ? await recallPhoto(redis as never, actor.phone) : null;
      if (!photo) return reply(actor.phone).text('Send the product photo again, with the word *flyer* in the caption, and I will make it.');
      try {
        await markPhotoUsed(redis as never, photo.mediaId);
        const media = await downloadMedia(photo.mediaId);
        await forgetPhoto(redis as never, actor.phone);
        return await askNameAndPriceForPhoto(actor, media);
      } catch { return reply(actor.phone).text('😓 I could not open that photo again. Please send it once more, with the word *flyer* in the caption.'); }
    }
    case 'INQX': return removeInquiry(actor, a);
    case 'FWD': return forwardButton(actor, a, b2);
    case 'FBK': return feedbackButton(actor, a, b2);
    case 'TST': return testimonialButton(actor, a, ((await getSession(actor.phone))?.pending_payload ?? {}) as Record<string, unknown>);
    case 'VFIX': return askVideoFix(actor);
    case 'VREAL': return remakeWithRealPhotos(actor);
    case 'MSA': return acceptMarginShield(actor, a!, Number(b2));
    case 'MSK': return reply(actor.phone).text('👍 Price unchanged. I\'ll keep watching your costs.');
    case 'BOOST1': case 'BOOST2': return startBoostPurchase(actor, kind as BoostPackId);
    case 'BUYV1': case 'BUYV3': return actor.isStaff ? reply(actor.phone).text('Only the owner can buy video credits.') : startCreditPurchase(actor, 'BUYV3');
    case 'QRY': return clarifyAnswer(actor, a);
    case 'PLANS': return plansMenu(actor);
    case 'STOPREN': return a === 'yes' ? stopRenewingConfirm(actor) : reply(actor.phone).text('👍 Your plan stays as it is.');
    case 'SHARE': { const k = parseShareKind(a); return k ? shareReply(actor, k) : null; }
    case 'PAY': {
      const tier = a as 'lite' | 'starter_5k' | 'growth_15k';
      const cycle = b2 as 'monthly' | 'annual';
      if (!(tier in PRICES_NGN) || !['monthly', 'annual'].includes(cycle)) return null;
      if (c2 !== undefined && c2 !== 'card' && c2 !== 'transfer') return null;
      if (tier === 'lite' && !liteOn()) return plansMenu(actor);   // an old button from before Lite was switched off: show the plans that are on offer
      return payReply(actor, tier, cycle, c2 as PayMethod | undefined);
    }
    case 'PAYOUT':
    case 'WITHDRAW': return withdrawStart(actor);
    case 'THEME': {
      const theme = a as Actor['business']['studio_theme'];
      if (!['clean_minimalist', 'luxury_boutique', 'outdoor_lifestyle'].includes(theme)) return null;
      await updateBusiness(actor.business.id, { studio_theme: theme });
      return reply(actor.phone).text(`✅ New videos will use *${theme.replace('_', ' ')}*.`);
    }
    case 'ROOMS': return setRooms(actor, a === 'on');
    case 'ONB_NSKIP': return afterName(actor, null, session.pending_payload);
    case 'ONB_ASKIP': return afterAbout(actor, null, session.pending_payload);
    case 'ONB_KIND': return afterKind(actor, parseKind(a ?? ''), session.pending_payload);
    case 'ONB_SKIP': return finishOnboarding(actor, null, session.pending_payload);
    case 'ONB_SRC': {
      const heard = parseHeard(a ?? '');
      if (heard) await saveHeard(actor, heard);
      return finishOnboarding(actor, null, session.pending_payload);
    }
    case 'REFY': {
      const ref = a ? await linkReferrer(actor.business, a) : null;
      if (ref) await saveHeard(actor, 'referral');
      return finishOnboarding(actor, ref?.name ?? null, session.pending_payload);
    }
    case 'PAIN_OWE': case 'PAIN_STOCK': case 'PAIN_FOLLOW': case 'PAIN_PROFIT': case 'PAIN_START': return painReply(actor, kind as PainKind);
    case 'BTN_CHASE_DEBT': return chaseDebtsReply(actor);
    case 'MYMONEY': return reply(actor.phone).text(await answerQuery(actor, { kind: 'profit', period: 'today' }));   // the same answer as asking "how much did I make today?"
    case 'WINBACK': return customerMessagesReply(actor, 'winback');
    case 'DASHLINK': return dashboardReply(actor);
    case 'LOGHOW': return reply(actor.phone).text('📝 Send a voice note or type it, like: _sold 2 lace 50k cash_ or _paid rent 150k_. I\'ll show it back for you to confirm.');
    case 'BTN_DEADSTOCK_PROMO': return deadStockPromoReply(actor);
    case 'BTN_EXPORT_PDF': return statementReply(actor);
    default:
      void session;
      return reply(actor.phone).text('That button has expired. Type MENU to see options.');
  }
}

// ═════════════════════════ GEMINI ROUTING ═════════════════════════

async function runBrain(
  actor: Actor,
  input: { sentAt?: string | null; carried?: string | null; replacing?: string | null; forwarded?: boolean; text?: string; audio?: { data: Buffer; mimeType: string }; image?: { data: Buffer; mimeType: string; caption?: string } },
  session: Session,
): Promise<Reply> {
  // Resolve Smart Order Codes to product names so "sold 2 UNB-7K2" logs against the right product.
  let text = input.text;
  // A day the owner NAMED ("Yesterday: sold 2 honey 7k to Ada", "...on Monday"). Only when the rest is plainly entries to log: "what did I sell yesterday" is a question and stays one.
  let said: { iso: string | null } | null = null;
  const sp = text ? splitDate(text) : null;
  if (text && sp && looksLikeLedgerEntry(sp.rest.slice(0, 300))) {
    if (actor.isStaff) return ownerOnlyReply(actor, 'backdate_entries');         // a staff member cannot move a sale out of the day it happened
    if (sp.spec.kind === 'invalid') return reply(actor.phone).text(sp.spec.reason === 'future' ? FUTURE_TEXT : TOO_OLD_TEXT);
    if (sp.rest.split('\n').slice(1).some((l) => { const o = splitDate(l); return !!o && looksLikeLedgerEntry(o.rest); })) {
      return reply(actor.phone).text('I see more than one day in that message. Please send one day at a time, each starting with its day, like _Yesterday: sold 2 honey 7k to Ada_, so nothing lands on the wrong day. Nothing was recorded.');
    }
    text = sp.rest;
    said = { iso: sp.spec.today ? null : sp.spec.iso };
  }
  if (text && /UNB-[A-Z0-9]{3}/i.test(text)) {
    for (const m of text.match(/UNB-[A-Z0-9]{3}/gi) ?? []) {
      const p = await findProductBySku(actor.business.id, m);
      if (p) text = text.replace(m, p.name);
    }
  }

  const brain: BrainResult = await routeMessage({
    ...input, text, forwarded: input.forwarded,
    business: {
      name: actor.business.name, recentProducts: await recentProductNames(actor.business.id), todayWat: watDateKey(), ...(tabsOn(actor) ? { tabs: true } : {}),
      // The debtor list goes to the model for the owner only (it helps match a payment to a debtor). Staff: nothing, so nothing can be echoed back.
      owing: actor.isStaff ? [] : owingContext(await debtors(actor.business.id, 30).catch(() => [])),
      kind: shopKind(actor.business),
    },
  });
  // A voice note that just says a command word ("plans", "refer", "statement") does what typing it does.
  if (input.audio && brain.transcript) {
    const spoken = voiceCommand(brain.transcript);
    if (spoken) { const ran = await onCommand(actor, spoken, session); if (ran) return ran; }
  }
  // A photo that turned out to be a bank alert or a supplier receipt is never kept for "make a flyer with this".
  if (input.image && !shouldKeepPhoto(brain)) await forgetPhoto(redis as never, actor.phone).catch(() => undefined);
  const source = input.audio ? 'whatsapp_voice' : input.image ? 'whatsapp_image'
    : /\b(credit|cr|acct|amt|ngn)\b.*\d/i.test(text ?? '') ? 'sms_forward' : 'whatsapp_text';
  void session;

  // The model only chose an intent. Whether this person may do it is decided here, in code, per intent and per sub-type
  // (each ledger line type, each QUERY_BUSINESS kind), BEFORE any data is read or changed. An intent the table does not know is refused to staff.
  const deniedCap = firstDenied(actor, requiredCapabilities(brain));
  if (deniedCap) return ownerOnlyReply(actor, deniedCap);

  // The owner tapped Edit, then sent something that is NOT a corrected entry (a name, "ok", a question). The entry they were editing must not vanish:
  // it stays waiting. Messages that would only add a customer or chat get a reminder instead of running; real questions still run, the entry stays.
  const STAYS = new Set(['RECORD_CLIENTS', 'UPDATE_CUSTOMER', 'ACKNOWLEDGE', 'NOT_SUPPORTED', 'OFF_TOPIC', 'CORRECT_LAST', 'SET_PRODUCTS', 'RECORD_DEBTS']);
  if (input.replacing && STAYS.has(brain.intent)) {
    return reply(actor.phone).text('✏️ I could not use that as a corrected entry, so *your entry is still waiting*. Send the whole corrected entry, or tap ✅ Confirm to keep it as it is.')
      .button(BTN.confirm(input.replacing), '✅ Confirm').button(BTN.edit(input.replacing), '✏️ Edit');
  }

  // A forwarded message: inquiry if it clearly is one, otherwise ASK (never guess, never stay silent). A forwarded message is not the owner's own sale, debt or product update.
  if (input.forwarded) {
    const snippet = (input.text ?? brain.transcript ?? input.image?.caption ?? '').toString();
    const kind = input.audio ? 'voice' : input.image ? 'image' : 'text';
    if (brain.intent === 'RECORD_INQUIRY') return recordInquiry(actor, { ...(brain.inquiry ?? {}), customer_message: brain.inquiry?.customer_message ?? snippet }, input.audio ? 'voice' : 'text', { forwarded: true, snippet });
    const keepsNormal = ['VERIFY_BANK_ALERT', 'UNDO_LAST', 'CORRECT_LAST', 'QUERY_BUSINESS', 'CHASE_DEBTS', 'CREATE_QUOTE', 'CREATE_VIDEO_SCRIPT', 'SAVE_LOGO', 'CUSTOMER_OUTREACH', 'BUSINESS_ADVICE'];
    // A customer's answer to a follow-up ("I'll pay Friday", "I'm travelling, I go send am next week"): keep the day with THEIR debt, not as a price inquiry.
    if (!keepsNormal.includes(brain.intent) && kind !== 'image' && isPaymentPromise(snippet)) { const who = await askWhoPromised(actor, snippet); if (who) return who; }
    // A happy answer to an aftercare message (I love it, thank you): the moment to ask for a referral.
    if (!keepsNormal.includes(brain.intent) && kind !== 'image' && isHappyReply(snippet)) { const who = await askWhoIsHappy(actor); if (who) return who; }
    if (!keepsNormal.includes(brain.intent)) return askIsInquiry(actor, snippet, kind);
  }

  switch (brain.intent) {
    case 'LOG_TRANSACTION': {
      if (!brain.transactions?.length) return reply(actor.phone).text(brain.clarification_needed ?? 'I couldn\'t find an amount. Try: _"sold 2 lace 50k cash"_');
      if (brain.transactions.length > MAX_LINES_PER_MESSAGE) {
        return reply(actor.phone).text(`That's ${brain.transactions.length} items in one message — please send them in batches of ${MAX_LINES_PER_MESSAGE} or fewer so I can check each one.`);
      }
      if (input.replacing) await undoBatch(input.replacing).catch(() => undefined);   // a real replacement exists now: the old entry goes
      return proposeBatch(actor, source, linesToDrafts(paidByDefault(brain.transactions, `${text ?? ''} ${brain.transcript ?? ''}`)), {
        occurredAt: (said ? said.iso : input.carried ?? input.sentAt) ?? undefined,
        datedBy: said ? 'said' : input.carried ? 'kept' : 'sent',
        // The message talks about a day ("two days ago", "last week", "on Tuesday") that could not be read: never book today quietly, ask. (Staff cannot change the day, so they are not asked.)
        dateDoubt: !said && !input.carried && !actor.isStaff ? dateHint(`${text ?? ''} ${brain.transcript ?? ''}`) ?? undefined : undefined,
        clarification: brain.clarification_needed,
        prefix: brain.transcript ? `🎙️ _"${brain.transcript.slice(0, 200)}"_\n` : undefined,
        sourceText: `${text ?? ''}\n${brain.transcript ?? ''}`,                 // every amount the owner said must be in an entry or named on the card
        onCoverage: (warned) => { void trackGuard(redis, 'LOG_TRANSACTION', warned, actor.business.id); },
      });
    }
    case 'SAVE_LOGO': {
      if (!input.image) return reply(actor.phone).text('Send your logo as a photo with the word *logo* as the caption.');
      if (actor.isStaff) return reply(actor.phone).text('Only the owner can change the logo.');
      try { await saveLogo(actor, input.image.data); } catch { return reply(actor.phone).text('I couldn\'t read that picture. Please send your logo again as a normal photo.'); }
      return reply(actor.phone).text('✅ *That looks like your logo, so I saved it.* It now appears on your receipts, invoices and statements.', 'It was a product photo? Say *LOGO REMOVE*, then send the photo again with a caption like _Ankara gown 15k_.');
    }
    case 'TAB': return tabFromBrain(actor, brain.tab, brain.clarification_needed);
    case 'CREATE_QUOTE': return brain.quote ? createQuote(actor, brain.quote) : reply(actor.phone).text('Tell me the customer, the items and prices, like: _invoice for Mama Tunde: 2 lace 50k each and 1 gele 5k, valid 3 days_');
    case 'RECORD_INQUIRY': return recordInquiry(actor, brain.inquiry ?? {}, input.audio ? 'voice' : 'text', { snippet: brain.inquiry?.customer_message ?? null });
    case 'RECORD_DEBTS': return proposeDebts(actor, redis, brain.debts, { sourceText: `${text ?? ''}\n${brain.transcript ?? ''}` });
    case 'SET_PRODUCTS': return proposeProducts(actor, redis, brain.products, { sourceText: text ?? brain.transcript ?? '' });
    case 'UPDATE_CUSTOMER': return saveCustomerPhone(actor, brain.customer_update?.name ?? '', brain.customer_update?.phone ?? '');
    case 'RECORD_CLIENTS': return proposeClients(actor, redis, brain.clients, { sourceText: text ?? brain.transcript ?? '' });
    case 'CUSTOMER_OUTREACH': return customerMessagesReply(actor, brain.outreach ?? 'winback');
    case 'CHASE_DEBTS': return chaseDebtsReply(actor);
    case 'UNDO_LAST': return undoAndRespond(actor, await latestUndoableBatch(actor.business.id, actor.user.id));
    case 'CORRECT_LAST': return reply(actor.phone).text(CORRECT_LAST_REPLY);
    case 'NOT_SUPPORTED': return notSupportedReply(actor.phone, brain.not_supported);
    case 'ACKNOWLEDGE': return input.image && !input.image.caption ? photoNextStepReply(actor.phone) : reply(actor.phone).text(ACKNOWLEDGE_REPLY);
    case 'VERIFY_BANK_ALERT': {
      if (!input.image) return reply(actor.phone).text('Send the transfer screenshot and I\'ll check it.');
      if (!(await consumeQuota(actor.business, 'ocr_scans_used_this_month'))) return quotaReply(actor, 'ocr_scans_used_this_month');
      // INTERIM (replaced by the usage ledger): a scan whose result never reached the owner must not use up the allowance.
      try {
        const alert = brain.bank_alert?.is_bank_alert || brain.bank_alert?.is_supplier_receipt ? brain.bank_alert : await readBankAlert(input.image);
        if (alert.is_supplier_receipt && alert.supplier_lines?.length) {
          return proposeBatch(actor, 'whatsapp_image', linesToDrafts(alert.supplier_lines), { prefix: '🧾 Supplier receipt read:' });
        }
        if (!alert.is_bank_alert) return reply(actor.phone).text('That doesn\'t look like a transfer receipt. For a product video, send 2–5 photos together.');
        const path = await uploadFile('raw-images', `${actor.business.id}/alerts/${Date.now()}.jpg`, input.image.data, input.image.mimeType);
        return bankAlertReply(actor, alert, path);
      } catch (e) {
        await refundUnlessLedgered(() => refundQuota(actor.business.id, 'ocr_scans_used_this_month')).catch(() => undefined);
        throw e;
      }
    }
    case 'DRAFT_SALES_REPLY': {
      const s = brain.sales_reply;
      if (!s?.scripts?.length) return reply(actor.phone).text('Paste exactly what the customer said and I\'ll write replies that close.');
      return reply(actor.phone).text('💬 *Copy one and send:*', ...s.scripts.slice(0, 2).flatMap((x, i) => ['', `*Option ${i + 1}*`, x]));
    }
    case 'CREATE_VIDEO_SCRIPT': {
      const v = brain.video_request;
      if (input.image) {
        // Single photo with a caption like "make video, Ankara 15k" — treat as a 1-photo batch.
        return askOrStartVideo(actor, [input.image], v?.product_name, v?.price_ngn, v?.delivery_info);
      }
      return reply(actor.phone).text(
        `📸 Send 2–5 photos of ${v?.product_name ?? 'the product'} together (select them all, then send).`,
        'Clear daylight photos work best — I\'ll clean up the background.',
      );
    }
    case 'QUERY_BUSINESS': {
      const q = brain.query ?? { kind: 'profit' as const };
      if (q.kind === 'customers') return myClientsReply(actor);
      if (q.kind === 'lapsed_customers') return lapsedReply(actor);
      return reply(actor.phone).text(await answerQuery(actor, q));
    }
    case 'BUSINESS_ADVICE': {
      const advisor = `${env.WEB_APP_URL.replace(/\/$/, '')}/advisor`;
      const { ok, n } = await dailyCount(redis, `advice:${actor.phone}:${watDateKey()}`, ADVICE_PER_DAY, currentOpScope() ?? undefined);
      if (!ok) return reply(actor.phone).text(`💬 That's my ${ADVICE_PER_DAY} chat answers for today on WhatsApp. For deeper help any time, open your advisor: ${advisor}`);
      const r = reply(actor.phone).text(brain.reply_text ?? 'Tell me a little more about your business and what you want to improve.');
      // The link on the first answer of the day and every 5th: useful, never nagging.
      if (!actor.isStaff && (n === 1 || n % 5 === 0)) r.text('', `📲 Charts + a deeper advisor that knows your numbers: ${advisor}`);
      return r;
    }
    case 'HELP':
      return welcomeReply(actor);          // what Unbarmore does: a fixed answer, no model-written text (it used to invent places and promises)
    case 'OFF_TOPIC':
    default:
      if (input.image && !input.image.caption) return photoNextStepReply(actor.phone);   // a photo with no words that is not a sale, alert or receipt: say what can be done with it
      return reply(actor.phone).text(
        brain.reply_text ?? 'I only help with your business: getting customers, getting paid and closing sales. 🙏',
      );
  }
}

// ═════════════════════════ IMAGE BATCH (after 4s debounce) ═════════════════════════

async function askOrStartVideo(
  actor: Actor, images: { data: Buffer; mimeType: string }[], name?: string, price?: number, delivery?: string, voice?: Voice, sizes?: SizePrice[],
): Promise<Reply> {
  const paths: string[] = [];
  for (const [i, img] of images.entries()) {
    const ext = img.mimeType.split('/')[1] ?? 'jpg';
    paths.push(await uploadFile('raw-images', `${actor.business.id}/${Date.now()}-${i}.${ext}`, img.data, img.mimeType));
  }
  if (name && price) return startVideo(actor, { productName: name, priceNgn: price, deliveryInfo: delivery ?? null, rawPaths: paths, voice, ...(sizes ? { sizes } : {}) });

  // Late photos of the SAME set (a slow album arriving in pieces): add them to the pending photos instead of replacing them.
  const session = await getSession(actor.phone);
  const earlier = session.current_state === 'AWAITING_VIDEO_DETAILS' ? ((session.pending_payload.image_paths as string[] | undefined) ?? []) : [];
  if (earlier.length) {
    const all = [...earlier, ...paths].slice(0, MAX_VIDEO_PHOTOS);
    await setSession(actor.phone, 'AWAITING_VIDEO_DETAILS', { image_paths: all });
    return reply(actor.phone).text(
      `➕ Added — you now have ${all.length} photo${all.length > 1 ? 's' : ''}${earlier.length + paths.length > MAX_VIDEO_PHOTOS ? ` (${MAX_VIDEO_PHOTOS} is the most for one video)` : ''}.`,
      'Reply with the product name, price (₦) and delivery info (optional) to start your video.',
    );
  }
  await setSession(actor.phone, 'AWAITING_VIDEO_DETAILS', { image_paths: paths });
  return reply(actor.phone).text(
    `📸 Got ${paths.length} photo${paths.length > 1 ? 's' : ''}! For your sales video, reply in one message:`,
    '1️⃣ Product name',
    '2️⃣ Price (₦)',
    '3️⃣ Delivery info (optional)',
    '',
    '_e.g. "Ankara gown, 15k, delivery 2k"_',
    '_Want a Yoruba or Pidgin voice? Just add the word, like "…, Yoruba"._',
  );
}

/** MY NUMBER → show it · MY NUMBER 0803… → change it · MY NUMBER RESET → back to the number you chat with. Shown on videos made from now on. */
async function setSalesNumber(actor: Actor, arg?: string): Promise<Reply> {
  const r = reply(actor.phone);
  const current = displayPhone(actor.business.sales_phone ?? actor.business.owner_phone);
  if (!arg) return r.text(`📞 Customers see *${current ?? 'no number'}* on your videos.`, 'To change it: _MY NUMBER 0803 123 4567_', 'To go back to the number you chat with me from: _MY NUMBER RESET_');
  const reset = /^(reset|default|remove|same)$/i.test(arg);
  const phone = reset ? null : normaliseNgPhone(arg);
  if (!reset && !phone) return r.text(`That number doesn't look right (${arg.slice(0, 20)}). Send the 11 digits, like _MY NUMBER 08031234567_.`);
  try { await updateBusiness(actor.business.id, { sales_phone: phone }); }
  catch (e) {
    console.error('[sales_phone] update failed (migration 006 not applied?)', String((e as Error)?.message ?? e).slice(0, 200));
    return r.text('I couldn\'t save that just now. Please try again later.');
  }
  return r.text(`✅ Your next videos will show *${displayPhone(phone ?? actor.business.owner_phone)}*.`, '_Videos you already made keep the old number._');
}

/** Runs a few seconds after an "unsupported" message: silent if photos were arriving (an album), otherwise one helpful note per 10 minutes. */
async function unsupportedNote(phone: string): Promise<void> {
  if (await redis.exists(`img_seen:${phone}`)) return;
  if (!(await redis.set(`unsupp_note:${phone}`, '1', 'EX', 600, 'NX'))) return;
  await sendReplySafely(reply(phone).text('I couldn\'t open that. Please send product photos again (select them and send), a voice note, or type it.'), phone);
}

/** What a flush job tells its caller: run me again in this many ms (another job owns the slot, or newer photos are waiting), or nothing: finished. */
export interface FlushResult { rerunInMs?: number }
export interface FlushContext {
  /** This job's id: it names the owner of the in-flight batch, and is the same on every retry and after a crash (that is how a retry finds its batch). */
  jobId: string;
  /** False on every attempt except the last. Defaults to true (a caller that cannot retry gets the failure, not a silent wait). */
  final?: boolean;
  /** Is the job that owns the in-flight batch still alive (running, waiting or delayed)? Defaults to true: never take a batch from a live owner. */
  ownerAlive?: (ownerJobId: string) => Promise<boolean>;
  redis?: Redis; now?: () => number;
}

/**
 * Takes the waiting photos and processes them: ONE batch at a time per phone, and a batch is never lost.
 * The photos move atomically from the buffer into an in-flight slot owned by this job (lib/imageBuffer.ts), the work is done, and only then is the slot
 * cleared. A failure, or a process killed at any moment, leaves the slot in place and the retry (same job id) adopts the identical batch. Photos that
 * arrive meanwhile wait in the buffer and become the NEXT batch, started after the usual quiet moment: this job looks for them itself when it finishes, so
 * it never depends on a scheduled trigger that deduplication may have swallowed.
 * Last attempt failed: the batch is NOT kept (it would resurface hours later), the charges are given back, the slot is freed, and the failure is rethrown so
 * `onImageBatchFailed` tells the sender to resend. There is no dead-letter copy.
 */
export async function flushImageBatch(phone: string, ctx: FlushContext): Promise<FlushResult> {
  const r = ctx.redis ?? redis; const now = ctx.now ?? Date.now; const final = ctx.final !== false;
  let claim = await claimImageBatch(r, phone, ctx.jobId, randomUUID(), now());
  if (claim.kind === 'busy') {
    if (ctx.ownerAlive ? await ctx.ownerAlive(claim.owner) : true) return { rerunInMs: 1500 };            // a live job owns the slot: wait, never share
    const info = await inflightInfo(r, phone);                                                              // its owner is gone
    if (!info || info.owner !== claim.owner) return { rerunInMs: 200 };
    if (now() - claim.at > ORPHAN_MAX_AGE_MS) {                                                              // too old to surprise the owner with: give up on it
      // Look at the owner ONE MORE TIME first: a job that was only slow to answer (a delayed job, a busy or briefly unreachable Redis) must never lose its batch.
      if (ctx.ownerAlive && await ctx.ownerAlive(claim.owner)) return { rerunInMs: 1500 };
      if (await adoptOrphanBatch(r, phone, claim.owner, ctx.jobId)) {
        // Nobody can tell whether that batch was finished before its job disappeared, so its charges are NOT refunded: they stay and are marked for reconciliation.
        await flagScopeForReview(`batch:${info.batchId}`, 'photo batch abandoned: its job disappeared and nobody can tell whether it was finished').catch(() => undefined);
        await ackImageBatch(r, phone, ctx.jobId);
        void alertAdmin('worker', `Discarded a photo batch whose job was lost (…${phone.slice(-4)})`, `older than ${Math.round(ORPHAN_MAX_AGE_MS / 60000)} minutes. Its charges stay CHARGED and need reconciliation (scope batch:${info.batchId}).`, { key: info.batchId, cooldownS: 86_400 });
        await sendOnce(`apology:batch:${info.batchId}`, () => reply(phone).text('⚠️ I could not confirm that your photos were processed. If you did not get your result, please send them again.').send()).catch(() => undefined);
      }
      return { rerunInMs: 0 };
    }
    if (!(await adoptOrphanBatch(r, phone, claim.owner, ctx.jobId))) return { rerunInMs: 200 };            // somebody else adopted it first
    claim = await claimImageBatch(r, phone, ctx.jobId, randomUUID(), now());                               // now ours: returns it as 'adopted'
  }
  if (claim.kind === 'empty' || claim.kind === 'busy') return {};

  const scope = `batch:${claim.batchId}`;          // stable across retries and crashes: the same batch always has the same charge keys
  let processed = false;
  try {
    const { touched } = await runInScope(scope, () => processImageBatch(phone, claim.items, scope), { final: () => final });
    processed = true;
    // The work is delivered: settle exactly the charges THIS run used (queued, never refunded, if the database is unavailable). Releasing the batch comes only
    // after that, so a job that dies before it can settle leaves the batch for its retry.
    await settleScopeSafely(scope, touched);
    await ackImageBatch(r, phone, ctx.jobId);      // only now is the batch released. If THIS fails the job fails and the retry adopts the batch again:
  } catch (err) {                                  //   re-running it is safe (same charges, same video job, replies sent at most once).
    if (final) {
      if (!processed) await refundScopeSafely(scope).catch((e) => console.error('[ledger] could not refund or queue the refund of a failed photo batch:', String((e as Error)?.message ?? e).slice(0, 200)));
      await ackImageBatch(r, phone, ctx.jobId).catch(() => undefined);   // nothing will retry: free the slot so the owner's next photos are not stuck behind it
    }
    throw err;
  }
  // Photos that arrived while this batch was being processed: the next batch, after the same quiet moment as always.
  if ((await r.llen(imgBufferKey(phone))) > 0) {
    const last = Number(await r.get(`img_seen:${phone}`)) || 0;
    return { rerunInMs: Math.max(250, IMG_WINDOW_MS - (now() - last)) };
  }
  return {};
}

/** Is a flush job still going to run (or running)? A batch whose owner is not is an orphan. */
export async function flushJobAlive(jobId: string): Promise<boolean> {
  const j = await imageBatchQueue.getJob(jobId);
  if (!j) return false;
  return ['active', 'waiting', 'delayed', 'prioritized', 'waiting-children'].includes(await j.getState());
}

/** The BullMQ processor of the photo-batch queue (exported so a test can run it in a worker it controls, and in a process it can kill). */
export async function processImageJob(job: Job<{ phone: string }>, token?: string): Promise<void> {
  if (job.name === 'unsupported') return unsupportedNote(job.data.phone);
  const res = await flushImageBatch(job.data.phone, { jobId: String(job.id), final: job.attemptsMade + 1 >= (job.opts.attempts ?? 1), ownerAlive: flushJobAlive });
  if (res.rerunInMs !== undefined) { await job.moveToDelayed(Date.now() + res.rerunInMs, token); throw new DelayedError(); }
}

async function processImageBatch(phone: string, raw: string[], scope: string): Promise<void> {
  const items = raw.map((s) => JSON.parse(s) as { mediaId: string; caption: string; mime: string; forwarded?: boolean });

  const actor = await resolveActor(phone);
  if (!actor) return;
  bindUsageToBusiness(actor.business.id);
  const caption = items.map((i) => i.caption).filter(Boolean).join(' ');
  // A failed download throws (it is retried, and the owner is told on the last attempt) instead of being swallowed here.
  const images = await Promise.all(items.slice(0, 5).map((i) => downloadMedia(i.mediaId)));

  let r: Reply;
  // Photos + a caption with a name and a price = video details. Read deterministically: the AI router reads "Cord lace 17500" as
  // "update my product prices" (and, for a single photo, silently dropped the picture).
  if (isFlyerCaption(caption) && !flyersOn()) {
    await sendReplySafely(reply(phone).text(...FLYERS_OFF), phone, `reply:${scope}`);
    return;
  }
  if (isFlyerCaption(caption)) {
    const flyerKey = `flyer:${phone}:${watDateKey()}`;
    let counted = false;
    try {
      const { ok } = await dailyCount(redis, flyerKey, FLYER_PER_DAY, scope);
      counted = true;
      if (ok && wantsAiPoster(caption)) {
        // Fully designed AI poster: needs the name and price in the caption, and spends a video credit.
        r = await aiPosterReply(actor, images[0]!, caption);
        await sendReplySafely(r, phone, `reply:${scope}`);
        return;
      }
      const pick = parseFlyerOptions(caption);
      if (!ok) r = reply(phone).text(`You've made ${FLYER_PER_DAY} pictures today. Try again tomorrow.`);
      else if (flyerCaption(pick.caption)) r = await flyerReply(actor, images[0]!.data, pick.caption, pick.palette, pick.tag, !colourNamed(caption));
      else {
        // "Make flyer" with no name or price: keep the photo and ask, instead of failing or making a video.
        const path = await uploadFile('raw-images', `${actor.business.id}/flyers/pending-${Date.now()}.${images[0]!.mimeType.split('/')[1] ?? 'jpg'}`, images[0]!.data, images[0]!.mimeType);
        await setSession(phone, 'AWAITING_FLYER_INFO', { path, palette: pick.palette, tag: pick.tag ?? null });
        r = reply(phone).text('🖼️ Got your photo. *What is the product name and price?*', 'Like: _Oyin Ado 7k_', 'Add *SALE*, *NEW* or *RESTOCK* for a headline and *NAVY* or *WINE* for a colour.');
      }
      await sendReplySafely(r, phone, `reply:${scope}`);
      return;
    } catch (err) {
      // A failed drawing is no longer swallowed here (that is what hid it from the queue). It is retried like any other batch, so the attempt
      // must not use up one of the owner's daily pictures: give the count back before rethrowing.
      console.error('[flyer] failed:', String((err as Error)?.message ?? err).slice(0, 300));
      if (counted) await uncountOnce(redis, flyerKey, scope).catch(() => undefined);
      throw err;
    }
  }
  const sized = images.length >= 1 && caption ? parseSizePrices(detectVoice(caption).rest) : null;
  const quick = sized ? null : parseVideoCaption(caption);
  if (sized) {
    r = await askOrStartVideo(actor, images, sized.name, lowestPrice(sized.sizes), sized.delivery ?? undefined, detectVoice(caption).voice ?? undefined, sized.sizes);
  } else if (quick) {
    r = await askOrStartVideo(actor, images, quick.name, quick.price, quick.delivery ?? undefined, quick.voice);
  } else if (images.length === 1) {
    // One image is ambiguous: transfer screenshot, supplier receipt, or a single product photo. Let Gemini decide.
    // The photo was already kept on arrival (see above). If the owner has since asked for a flyer with it, that is answered: do not also ask "what should I do with it?".
    if (!caption && items[0] && (await redis.get(PHOTO_USED_KEY(items[0].mediaId)))) return;
    r = await runBrain(actor, { image: { ...images[0]!, caption }, forwarded: !!items[0]?.forwarded }, await getSession(phone));
  } else {
    // Several images at once = product photos for a video.
    const brain = caption
      ? await routeMessage({ text: caption, business: { name: actor.business.name, recentProducts: [], todayWat: watDateKey() } }).catch(() => null)
      : null;
    const v = brain?.video_request;
    r = await askOrStartVideo(actor, images, v?.product_name, v?.price_ngn, v?.delivery_info);
  }
  await sendReplySafely(r, phone, `reply:${scope}`);
}

/** A photo batch failed for good (all attempts used, or BullMQ gave up on it: its worker kept dying): one alert for the platform owner, one honest
 *  message to the sender (each at most once), and the batch's charges are given back and its slot freed, whichever way it failed. */
export async function onImageBatchFailed(job: Job<{ phone: string }> | undefined, err: Error): Promise<void> {
  if (err instanceof DelayedError) return;
  console.error('[images] failed', job?.data.phone, err);
  if (!job || !(await isPermanentFailure(job as never))) return;
  const kind = classifyFailure(err);
  // A job BullMQ gave up on never reached its own cleanup: if it still owns a batch, free the slot. The batch's charges are given back ONLY when the work is
  // known not to have completed; a worker that kept dying may have died after the customer was served, so those charges stay for reconciliation.
  const info = await inflightInfo(redis, job.data.phone).catch(() => null);
  if (info && info.owner === String(job.id)) {
    if (kind === 'not_completed') await refundScopeSafely(`batch:${info.batchId}`).catch((e) => console.error('[ledger] could not refund or queue the refund of a failed photo batch:', String((e as Error)?.message ?? e).slice(0, 200)));
    else await flagScopeForReview(`batch:${info.batchId}`, 'the photo-batch job was abandoned after its worker kept dying').catch(() => undefined);
    await ackImageBatch(redis, job.data.phone, String(job.id)).catch(() => undefined);
  }
  void alertAdmin('worker', `Photo batch failed (…${job.data.phone.slice(-4)})`, `${String((err as Error)?.message ?? err)}${kind === 'ambiguous' ? ' (its charge stays and needs reconciliation)' : ''}`, { key: String(job.id ?? job.data.phone), cooldownS: 86_400 });
  const text = kind === 'ambiguous' ? '⚠️ I could not confirm that your photos were processed. If you did not get your result, please send them again.' : '😓 I couldn\'t read those photos. Please send them again.';
  await sendOnce(`apology:image:${QUEUE.imageBatch}:${job.id ?? job.data.phone}`, () => reply(job.data.phone).text(text).send()).catch(() => undefined);
}

// ═════════════════════════ WORKERS ═════════════════════════

/**
 * A message job failed. Only a PERMANENT failure (all attempts used, or BullMQ gave up on it) is acted on: the message's charges are given back
 * (the retries reused one charge; this is where it is returned), the sender gets one honest message, and the owner of the platform gets one alert.
 * The notices are idempotent: they carry the message id, so a re-run or a second worker cannot send them twice.
 */
export async function onInboundFailed(job: Job<InboundJobData> | undefined, err: Error): Promise<void> {
  if (!job || err instanceof DelayedError) return;
  if (!(await isPermanentFailure(job as never))) return;
  console.error('[inbound] failed', job.data.msg.id, err);
  const id = job.data.msg.id, from = job.data.msg.from, scope = `msg:${id}`;
  const kind = classifyFailure(err);
  if (kind === 'not_completed') {
    // The work threw on its last attempt: it did not complete, so its charges are given back (queued if the database is unavailable).
    await refundScopeSafely(scope).catch((e) => console.error('[ledger] could not refund or queue the refund of a failed message:', String((e as Error)?.message ?? e).slice(0, 200)));
  } else {
    // 'ambiguous': BullMQ gave up on a job whose worker kept dying: nobody can tell whether the customer was served. 'settlement': they were served.
    // Either way NOTHING is refunded; the charge stays and an administrator reconciles it (an ambiguous one is marked for review).
    if (kind === 'ambiguous') await flagScopeForReview(scope, 'the job was abandoned after its worker kept dying').catch(() => undefined);
    void alertAdmin('system', kind === 'ambiguous' ? 'A message job was abandoned: its charge needs reconciliation' : 'Finished work could not be settled', `${scope.slice(0, 50)}: stays CHARGED, not refunded.`, { key: `review:${scope}`, cooldownS: 86_400 });
  }
  const cls = classifyGeminiError(err);
  if (kind === 'ambiguous') {
    await sendOnce(`apology:${id}`, () => reply(from).text('⚠️ I could not confirm that your message was processed. If you did not get a reply, please send it again.').send()).catch(() => undefined);
  } else if (kind === 'settlement') {
    return;                                                           // the customer was served: nothing to apologise for
  } else if (cls === '402' || cls === '401' || cls === '403') {
    // Our AI account is out of credit / the key is rejected: the owner already got ONE clear Gemini alert. Don't add a second, noisy one,
    // and tell the customer the truth instead of "try again in a minute" (a minute will not fix it). Once per 30 min per person.
    const fresh = await redis.set(`outage_note:${from}`, '1', 'EX', 1800, 'NX');
    if (fresh) await sendOnce(`apology:${id}`, () => reply(from).text('⚠️ Unbarmore is paused for a short while because of a technical problem on our side. Your information is safe. Please try again in a little while.').send()).catch(() => undefined);
  } else {
    void alertAdmin('worker', `Could not process a customer message (…${from.slice(-4)}, type ${job.data.msg.type})`, String((err as Error)?.message ?? err), { key: id, cooldownS: 86_400 });
    await sendOnce(`apology:${id}`, () => reply(from).text('😓 Sorry, I couldn\'t process that. Please try again in a minute.').send()).catch(() => undefined);
  }
}

export function startMessageWorkers() {
  // A route table with a missing id, a duplicate, or an invalid capability is a bug. Staff are protected anyway (an unclassified route is refused to them), but say so loudly.
  const routeProblems = routeTableProblems(COMMAND_ROUTES);
  if (routeProblems.length) console.error('[routes] COMMAND_ROUTES has problems:', routeProblems.join('; '));
  const inbound = new Worker<InboundJob>(QUEUE.inbound, processInbound, { connection: redisConnection, concurrency: 20 });
  const images = new Worker<{ phone: string }>(QUEUE.imageBatch, processImageJob, { connection: redisConnection, concurrency: 10 });
  // A job that failed for good must reach its failure handler (refund, one honest message, one alert): both queues are wired to theirs.
  inbound.on('failed', onInboundFailed);
  images.on('failed', onImageBatchFailed);

  return [inbound, images];
}
