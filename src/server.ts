import { internalRecord } from './flows/appRecord.js';
import { internalReceipt } from './flows/appReceipt.js';
import { internalImport } from './flows/appImport.js';
import { internalTabs } from './flows/appTabs.js';
import { internalInvoices } from './flows/appInvoices.js';
import { internalHandoff } from './flows/appHandoff.js';
import { internalReward } from './flows/appReward.js';
import { tapFollowUp } from './flows/followUps.js';
import { looksHuman } from './outreach/routes.js';
import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { env } from './config/env.js';
import { db, isInServiceWindow, touchInbound } from './db/supabase.js';
import { inboundQueue } from './lib/queues.js';
import { deliveryJob } from './lib/delivery.js';
import { extractMessages, verifyMetaSignature, reply, type WaWebhookBody } from './services/whatsapp.js';
import { handlePaystackEvent, paymentsLive, verifyPaystackSignature, type BoostOutcome, type CreditOutcome, type PaymentOutcome, type ReversalOutcome } from './services/paystack.js';
import { ngn } from './lib/money.js';
import { planCard } from './lib/planCard.js';
import { rewardHeldMessage, rewardReversedMessage } from './lib/referralHold.js';
import { startMessageWorkers } from './workers/messageWorker.js';
import { startVideoWorker } from './workers/videoWorker.js';
import { registerSchedules, startCronWorker } from './jobs/cronJobs.js';
import { alertAdmin, noteGeminiError } from './lib/alerts.js';
import { recordDeliveryStatuses } from './jobs/waHealth.js';
import { checkRedisSafety } from './lib/redisSafety.js';
import { Redis } from 'ioredis';
import { timingSafeEqual } from 'node:crypto';
import { videoQueue } from './lib/queues.js';
import { registerOutreachRoutes } from './outreach/routes.js';

const app = Fastify({
  logger: { level: env.NODE_ENV === 'production' ? 'info' : 'debug', redact: ['req.headers.authorization', 'req.headers["x-hub-signature-256"]'] },
  bodyLimit: 2 * 1024 * 1024,
  trustProxy: true,
});

// Signature checks need the EXACT bytes Meta/Paystack signed → keep the raw buffer, parse JSON ourselves.
app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => {
  try {
    const raw = body as Buffer;
    (_req as unknown as { rawBody: Buffer }).rawBody = raw;
    done(null, raw.length ? JSON.parse(raw.toString('utf8')) : {});
  } catch (e) {
    done(e as Error, undefined);
  }
});
const rawOf = (req: unknown) => (req as { rawBody?: Buffer }).rawBody ?? Buffer.alloc(0);

await app.register(rateLimit, { global: false });

// Liveness only (Railway restarts the container if this stops answering). Deliberately does NOT touch the database:
// a database outage can't be fixed by restarting the bot, and restart loops would only make it worse.
app.get('/healthz', async () => ({ ok: true }));
registerOutreachRoutes(app);
// GET /f/<token>: a follow-up link from the morning note. Remembers that the OWNER sent it (a real tap, not a link preview), then opens their WhatsApp on that customer.
app.get('/f/:token', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, res) => {
  res.header('Cache-Control', 'no-store').header('X-Robots-Tag', 'noindex, nofollow');
  const to = await tapFollowUp(String((req.params as { token?: string }).token ?? ''), looksHuman(req.headers['user-agent'])).catch(() => null);
  return to ? res.redirect(to, 302) : res.code(404).type('text/plain').send('This link has expired. Open your Unbarmore morning note for a fresh one.');
});   // GET /o/:code, the short tap-to-send links of the internal outreach drop (404 unless OUTREACH_ENABLED=true)

const within = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

// Deep check for the uptime monitor: can we reach Redis and the database, and are videos piling up or failing?
app.get('/healthz/deep', async (_req, res) => {
  const checks: Record<string, string | number> = {};
  let ok = true;
  try { await within(videoQueue.getJobCounts('waiting'), 3000); checks.redis = 'ok'; } catch (e) { ok = false; checks.redis = `FAIL ${String((e as Error).message).slice(0, 60)}`; }
  try { const { error } = await within(Promise.resolve(db.from('businesses').select('id', { head: true, count: 'exact' }).limit(1)), 3000); if (error) throw new Error(error.message); checks.database = 'ok'; } catch (e) { ok = false; checks.database = `FAIL ${String((e as Error).message).slice(0, 60)}`; }
  try { const c = await within(videoQueue.getJobCounts('waiting', 'active', 'failed'), 3000); checks.videosWaiting = c.waiting ?? 0; checks.videosFailed7d = c.failed ?? 0; if ((c.waiting ?? 0) > 20) { ok = false; checks.videoQueue = 'BACKLOG'; } } catch { /* redis check already reports it */ }
  return res.code(ok ? 200 : 503).send({ ok, uptimeS: Math.round(process.uptime()), checks });
});

// The website reports its own failures here (e.g. the advisor could not reach Gemini) so they reach the owner's WhatsApp too.
app.post('/internal/alert', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, res) => {
  const key = String(req.headers['x-internal-key'] ?? '');
  const want = env.INTERNAL_ALERT_KEY ?? '';
  if (!want || key.length !== want.length || !timingSafeEqual(Buffer.from(key), Buffer.from(want))) return res.code(401).send('no');
  const { source = 'website', message = '' } = (req.body ?? {}) as { source?: string; message?: string };
  const m = String(message).slice(0, 400);
  if (/gemini|generativelanguage|prepayment|RESOURCE_EXHAUSTED|UNAVAILABLE|\b(401|402|403|429|500|503)\b/i.test(m)) await noteGeminiError(String(source).slice(0, 30), new Error(m));
  else await alertAdmin('system', `Website problem (${String(source).slice(0, 30)})`, m, { key: m.slice(0, 50), cooldownS: 900 });
  return res.code(200).send('ok');
});

// Admin console: give an approved milestone reward and thank the owner (src/flows/appReward.ts). Same shared key.
app.post('/internal/reward', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, res) => {
  const out = await internalReward(req.headers['x-internal-key'], env.INTERNAL_ALERT_KEY, req.body);
  return res.code(out.status).send(out.body);
});

// Admin console: send a ready check-in message to the PROSPECTING line, so the chat opens from that line (src/flows/appHandoff.ts). Same shared key.
app.post('/internal/handoff', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, res) => {
  const out = await internalHandoff(req.headers['x-internal-key'], env.INTERNAL_ALERT_KEY, req.body);
  return res.code(out.status).send(out.body);
});

// The website records an entry through the same code WhatsApp uses (src/flows/appRecord.ts). Server to server only: the shared key is the same one the website uses for alerts.
app.post('/internal/record', { config: { rateLimit: { max: 90, timeWindow: '1 minute' } } }, async (req, res) => {
  const out = await internalRecord(req.headers['x-internal-key'], env.INTERNAL_ALERT_KEY, req.body);
  return res.code(out.status).send(out.body);
});

// The website asks for a customer receipt through the same maker WhatsApp uses (src/flows/appReceipt.ts). Same shared key as /internal/record.
app.post('/internal/receipt', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, res) => {
  const out = await internalReceipt(req.headers['x-internal-key'], env.INTERNAL_ALERT_KEY, req.body);
  return res.code(out.status).send(out.body);
});

// The website makes and manages invoices through the same functions WhatsApp uses (src/flows/appInvoices.ts). Owner only.
app.post('/internal/invoices', { config: { rateLimit: { max: 90, timeWindow: '1 minute' } } }, async (req, res) => {
  const out = await internalInvoices(req.headers['x-internal-key'], env.INTERNAL_ALERT_KEY, req.body);
  return res.code(out.status).send(out.body);
});

// The website runs room bills (open a room, add food, deposit, check out) through the same functions WhatsApp uses (src/flows/appTabs.ts).
app.post('/internal/tabs', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, res) => {
  const out = await internalTabs(req.headers['x-internal-key'], env.INTERNAL_ALERT_KEY, req.body);
  return res.code(out.status).send(out.body);
});

// The website adds customers and products (one, a typed list, or a CSV / Excel file) through the same readers and rules WhatsApp uses (src/flows/appImport.ts). A file is at most 2 MB, so this one route takes a bigger body.
let importKv: Redis | null = null;
app.post('/internal/import', { bodyLimit: 4 * 1024 * 1024, config: { rateLimit: { max: 40, timeWindow: '1 minute' } } }, async (req, res) => {
  importKv ??= new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2 });
  const out = await internalImport(req.headers['x-internal-key'], env.INTERNAL_ALERT_KEY, req.body, importKv);
  return res.code(out.status).send(out.body);
});

// Any unexpected server error (not the client's fault) reaches the owner.
app.setErrorHandler((error, req, res) => {
  const err = error as Error & { statusCode?: number };
  const status = err.statusCode ?? 500;
  if (status >= 500) {
    req.log.error({ err }, 'unhandled request error');
    void alertAdmin('webhook', `Server error on ${req.method} ${(req.routeOptions?.url ?? req.url).split('?')[0]}`, err.message, { key: `${req.method}${req.routeOptions?.url}${err.message.slice(0, 40)}`, cooldownS: 600 });
  }
  return res.code(status).send({ error: status >= 500 ? 'internal' : err.message });
});

// ═════════════════════════ META WHATSAPP ═════════════════════════

app.get('/webhooks/whatsapp', async (req, res) => {
  const q = req.query as Record<string, string>;
  if (q['hub.mode'] === 'subscribe' && q['hub.verify_token'] === env.WHATSAPP_VERIFY_TOKEN) return res.type('text/plain').send(q['hub.challenge'] ?? '');
  return res.code(403).send('forbidden');
});

app.post('/webhooks/whatsapp', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req, res) => {
  if (!verifyMetaSignature(rawOf(req), req.headers['x-hub-signature-256'] as string | undefined)) return res.code(401).send('bad signature');

  // Respond 200 first — Meta retries (and eventually disables) slow webhooks. All work happens after this line.
  res.code(200).send('ok');

  const body = req.body as WaWebhookBody;
  void recordDeliveryStatuses(body); // delivery reports feed the WhatsApp health watch (src/jobs/waHealth.ts)
  try {
    for (const { msg, profileName } of extractMessages(body)) {
      await touchInbound(msg.from); // last_inbound_at = NOW() → free 24h window
      await inboundQueue.add('msg', deliveryJob(msg, profileName), {   // carries this delivery's claim token (migration 024)
        jobId: `wa-${msg.id}`, // BullMQ-level dedupe of Meta retries (BullMQ forbids ":" in custom job ids)
        // Images may land out of order by ms; everything else is serialised per user in the worker.
      });
    }
  } catch (err) {
    req.log.error({ err }, 'webhook enqueue failed');
    void alertAdmin('webhook', 'WhatsApp webhook could not queue an incoming message (it may be LOST)', String((err as Error)?.message ?? err), { key: 'enqueue', cooldownS: 300 });
  }
});

// ═════════════════════════ PAYSTACK ═════════════════════════

app.post('/webhooks/paystack', async (req, res) => {
  if (!paymentsLive()) return res.code(503).send('payments not configured'); // Paystack will simply retry once the key is set
  if (!verifyPaystackSignature(rawOf(req), req.headers['x-paystack-signature'] as string | undefined)) return res.code(401).send('bad signature');
  try {
    const outcome = await handlePaystackEvent(req.body as Parameters<typeof handlePaystackEvent>[0]);
    res.code(200).send('ok');
    if (!outcome) return;

    const rv = outcome as ReversalOutcome;
    if (rv.kind === 'reversal') {
      // A person must look at anything the system would not decide alone, or could not fully undo.
      if (['needs_review', 'partial_refund_review', 'needs_decision', 'frozen', 'reversed_available'].includes(rv.outcome)) {
        void alertAdmin('webhook', `Refund/dispute on payment ${rv.reference}: ${rv.outcome.replace(/_/g, ' ')}`,
          `${rv.event}${rv.amountNgn ? ` · ${ngn(rv.amountNgn)}` : ''}${rv.detail ? ` · ${rv.detail}` : ''}. ${rv.outcome === 'needs_review' ? 'The referrer already withdrew or spent the reward: see docs/CATCH_UP.md (referral hold) for recovery options. ' : ''}${['needs_decision', 'partial_refund_review'].includes(rv.outcome) ? `Decide with: REVERSAL ${rv.reference} REVERSE (take the reward back) or REVERSAL ${rv.reference} KEEP.` : ''}`,
          { key: `reversal-${rv.reference}`, cooldownS: 3600 });
      }
      if (rv.outcome.startsWith('reversed') && rv.referrerId) {
        const { data: ref } = await db.from('businesses').select('owner_phone').eq('id', rv.referrerId).single();
        if (ref && (await isInServiceWindow(ref.owner_phone as string))) {
          await reply(ref.owner_phone as string).text(rewardReversedMessage(rv.friendName ?? 'Your friend', rv.amountNgn)).send().catch(() => undefined);
        }
      }
      return;
    }

    const boost = outcome as BoostOutcome;
    if (boost.kind === 'boost') {
      const until = new Date(new Date(boost.until).getTime() + 3600_000).toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'UTC' });
      await reply(boost.business.owner_phone).text(
        `🎉 *Payment received: Boost on for ${boost.days} days!*`,
        `It lasts until *${until}*. You can use voice notes, your full debt list, more flyers and more. Send *BOOST* any time to see it or add days.`,
      ).send().catch(() => undefined);
      return;
    }
    const credit = outcome as CreditOutcome;
    if (credit.kind === 'video_credits') {
      await reply(credit.business.owner_phone).text(
        `🎉 *Payment received: ${credit.qty} video credit${credit.qty > 1 ? 's' : ''} added!*`,
        `You now have *${credit.balance}*. Send 2–3 product photos with the name and price and I'll make it.`,
      ).send().catch(() => undefined);
      return;
    }

    const { business: b, referrerId, referralCredited, referralRewardNgn, rewardAvailableAt } = outcome as PaymentOutcome;
    // One clear card that proves the plan changed: plan, monthly/yearly, end date, videos a month, what is unlocked. Failure is non-fatal.
    await reply(b.owner_phone).text(...planCard(b, true)).send().catch(() => undefined);

    if (referralCredited && referrerId) {
      const { data: ref } = await db.from('businesses').select('owner_phone, referral_wallet_ngn').eq('id', referrerId).single();
      // Free only inside their 24h window; otherwise they see it via REFER. The reward is PENDING until its hold ends: never say "added to your wallet".
      if (ref && rewardAvailableAt && (await isInServiceWindow(ref.owner_phone as string))) {
        await reply(ref.owner_phone as string)
          .text(rewardHeldMessage(b.name, referralRewardNgn, rewardAvailableAt, Number(ref.referral_wallet_ngn)))
          .send().catch(() => undefined);
      }
    }
  } catch (err) {
    req.log.error({ err }, 'paystack webhook failed');
    void alertAdmin('webhook', 'Paystack webhook failed (a payment may not have been applied)', String((err as Error)?.message ?? err), { key: 'paystack', cooldownS: 300 });
    // 5xx → Paystack retries; our billing_events idempotency makes replays safe.
    return res.code(500).send('error');
  }
});

// ═════════════════════════ BOOT ═════════════════════════

if (!paymentsLive()) app.log.warn('PAYSTACK_SECRET_KEY not set (or placeholder): the bot runs, but paid plans show "payments opening soon".');

const role = env.PROCESS_ROLE;
const closers: (() => Promise<unknown>)[] = [];

if (role === 'all' || role === 'workers') {
  for (const w of startMessageWorkers()) closers.push(() => w.close());
  const v = startVideoWorker();
  closers.push(() => v.close());
}
if (role === 'all' || role === 'cron') {
  await registerSchedules();
  const c = startCronWorker();
  closers.push(() => c.close());
}
if (role === 'all' || role === 'api') {
  await app.listen({ port: env.PORT, host: '0.0.0.0' });
  closers.push(() => app.close());
}

// Tell the owner on WhatsApp if the Redis behind the queues would lose or silently delete data (checked at every start, once a day per problem).
{
  const probe = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1, lazyConnect: true });
  void probe.connect().then(() => checkRedisSafety(probe, (title, detail, key) => alertAdmin('system', title, detail, { key, cooldownS: 86_400 }), (m) => app.log.info(m)))
    .catch((e) => app.log.warn(`[redis-safety] could not connect to check: ${String(e?.message ?? e).slice(0, 120)}`)).finally(() => probe.disconnect());
}

const shutdown = async (sig: string) => {
  app.log.info(`${sig}: draining`);
  await Promise.allSettled(closers.map((c) => c()));
  process.exit(0);
};
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason);
  void alertAdmin('system', 'Unhandled promise rejection', String((reason as Error)?.message ?? reason), { key: String((reason as Error)?.message ?? reason).slice(0, 60), cooldownS: 900 });
});
process.on('uncaughtException', async (err) => {
  console.error('[uncaughtException]', err);
  await Promise.race([alertAdmin('system', 'The bot crashed (uncaught exception) and is restarting', err.message, { key: err.message.slice(0, 60), cooldownS: 300 }), new Promise((r) => setTimeout(r, 3000))]);
  process.exit(1);
});
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
