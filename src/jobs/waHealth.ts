/**
 * WhatsApp health watch (every 15 minutes).
 *
 * Why: on 27-28 Dec 2026 the WhatsApp account's billing broke. Meta kept taking messages in, accepted every reply, then dropped
 * them — no error reached our logs, and nobody knew for about 20 hours. This job looks at two things WhatsApp itself tells us:
 *   1. Meta's health status for our number (any part "BLOCKED" = replies cannot go out).
 *   2. Delivery reports from the webhook: replies failing and none delivered in the last window.
 * When either is bad it tells the platform owner by app notification and email (never only by WhatsApp, which is the broken thing),
 * and after two bad checks in a row it tells every owner with the app to keep recording there. When it clears, both hear it is back.
 * Never throws: a failed check is logged and treated as "unknown", never as an outage.
 */
import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { db } from '../db/supabase.js';
import { alertAdmin } from '../lib/alerts.js';
import { businessesWithPush, sendPushToBusiness } from '../services/push.js';

const GRAPH = env.WHATSAPP_GRAPH_BASE ?? `https://graph.facebook.com/${env.WHATSAPP_GRAPH_VERSION}`;

export const KEYS = {
  ok: 'wa:dlv:ok',          // replies delivered/read since the last check
  fail: 'wa:dlv:fail',      // replies Meta reported as failed since the last check
  lastErr: 'wa:dlv:lasterr',
  streak: 'wa:health:bad',  // bad checks in a row
  state: 'wa:health:state', // 'down' while owners have been told
};
/** Failed replies (with none delivered) in one 15-minute window that count as "replies are not getting through". */
export const FAIL_THRESHOLD = 3;
/** Bad checks in a row before every owner is told (one bad check alerts only the platform owner). */
export const OWNER_STREAK = 2;

let client: Redis | null = null;
const redis = () => (client ??= new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, commandTimeout: 4000 }));

export interface HealthReading { state: 'ok' | 'blocked' | 'unknown'; reasons: { code: number | null; text: string }[] }

/** Meta's health_status → blocked if any part (number, account, business, app) says BLOCKED. LIMITED is normal for us and ignored. */
export function readHealth(json: unknown): HealthReading {
  const h = (json as { health_status?: { entities?: { can_send_message?: string; errors?: { error_code?: number; error_description?: string }[] }[] } })?.health_status;
  if (!h?.entities) return { state: 'unknown', reasons: [] };
  const blocked = h.entities.filter((e) => e.can_send_message === 'BLOCKED');
  if (!blocked.length) return { state: 'ok', reasons: [] };
  const reasons = blocked.flatMap((e) => (e.errors ?? []).map((x) => ({ code: x.error_code ?? null, text: String(x.error_description ?? '').slice(0, 200) })));
  return { state: 'blocked', reasons: reasons.length ? reasons : [{ code: null, text: 'WhatsApp says the account cannot send messages.' }] };
}

/** One plain next step per known cause. */
export function fixFor(code: number | null): string {
  if (code === 141006 || code === 131042) return 'Fix: add a working card to the WhatsApp billing account (business.facebook.com/billing_hub, pick the WhatsApp account, then Payment methods). Pay any amount due.';
  if (code === 131031 || code === 368) return 'Fix: the account is restricted by Meta. Open WhatsApp Manager and read the notice, then request a review.';
  if (code === 190 || code === 10) return 'Fix: the bot\'s access to WhatsApp has expired or lost permission. Check the system user in Business settings.';
  return 'Open WhatsApp Manager (business.facebook.com/wa/manage/home) and look for a red or yellow notice.';
}

async function fetchHealth(): Promise<HealthReading> {
  try {
    const res = await fetch(`${GRAPH}/${env.WHATSAPP_PHONE_NUMBER_ID}?fields=health_status`, {
      headers: { Authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}` }, signal: AbortSignal.timeout(15_000),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      const err = (json as { error?: { code?: number; message?: string } })?.error;
      // Our own token being refused is itself an outage: no reply can go out either.
      if (err?.code === 190 || err?.code === 10 || res.status === 401) return { state: 'blocked', reasons: [{ code: err?.code ?? res.status, text: String(err?.message ?? 'access refused').slice(0, 200) }] };
      return { state: 'unknown', reasons: [] };
    }
    return readHealth(json);
  } catch (e) {
    console.error('[wa-health] health check failed', String((e as Error)?.message ?? e).slice(0, 160));
    return { state: 'unknown', reasons: [] };
  }
}

interface WaStatus { status?: string; errors?: { code?: number; title?: string; message?: string }[] }

/** Called from the webhook for every delivery report. Counts what got through and what failed. Never throws. */
export async function recordDeliveryStatuses(body: { entry?: { changes?: { field?: string; value?: { statuses?: unknown[] } }[] }[] }): Promise<void> {
  try {
    let ok = 0, fail = 0; let last: string | null = null;
    for (const e of body.entry ?? []) for (const c of e.changes ?? []) for (const s of (c.value?.statuses ?? []) as WaStatus[]) {
      if (s.status === 'delivered' || s.status === 'read') ok++;
      else if (s.status === 'failed') { fail++; const x = s.errors?.[0]; if (x) last = JSON.stringify({ code: x.code ?? null, text: String(x.title ?? x.message ?? '').slice(0, 200) }); }
    }
    if (!ok && !fail) return;
    const r = redis();
    if (ok) { await r.incrby(KEYS.ok, ok); await r.expire(KEYS.ok, 3600); }
    if (fail) { await r.incrby(KEYS.fail, fail); await r.expire(KEYS.fail, 3600); }
    if (last) await r.set(KEYS.lastErr, last, 'EX', 3600);
  } catch { /* a delivery report is never worth breaking the webhook for */ }
}

/** The platform owner's own shops, for an app notification that does not depend on WhatsApp. */
async function adminBusinessIds(): Promise<string[]> {
  const phone = env.ADMIN_PHONE ?? env.OPS_ALERT_PHONE;
  if (!phone) return [];
  const { data } = await db.from('businesses').select('id').eq('owner_phone', phone);
  return (data ?? []).map((b) => b.id as string);
}

/** Email through Resend, only when RESEND_API_KEY and ALERT_EMAIL_TO are set. */
async function email(subject: string, text: string): Promise<boolean> {
  if (!env.RESEND_API_KEY || !env.ALERT_EMAIL_TO) return false;
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST', signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: env.ALERT_EMAIL_FROM, to: env.ALERT_EMAIL_TO.split(',').map((s) => s.trim()).filter(Boolean), subject, text }),
    });
    return res.ok;
  } catch { return false; }
}

/** Tell the platform owner by every channel that does not need WhatsApp (and WhatsApp too, in case only part of it is down). */
async function tellAdmin(title: string, body: string): Promise<string[]> {
  const used: string[] = [];
  let pushed = 0;
  for (const id of await adminBusinessIds()) pushed += await sendPushToBusiness(id, { title, body, url: '/admin', tag: 'wa-health' });
  if (pushed) used.push('app');
  if (await email(`Unbarmore: ${title}`, body)) used.push('email');
  const wa = await alertAdmin('system', title, body, { key: 'wa-health', cooldownS: 3600 });
  if (wa === 'sent') used.push('whatsapp');
  if (!used.length) console.error('[wa-health] ALERT (no channel reached the owner):', title, body);
  return used;
}

/** TEST ALERT: prove the channels that work when WhatsApp is down. Says what each one did, so a missing setting is obvious. */
export async function testOffWhatsAppChannels(): Promise<{ app: number; email: 'sent' | 'failed' | 'not_set' }> {
  let app = 0;
  for (const id of await adminBusinessIds()) app += await sendPushToBusiness(id, { title: 'Unbarmore test alert', body: 'If you can see this, outage alerts reach this phone without WhatsApp.', url: '/admin', tag: 'wa-health-test' });
  const mail = !env.RESEND_API_KEY || !env.ALERT_EMAIL_TO ? 'not_set' : (await email('Unbarmore test alert', 'If you can read this, outage alerts reach your email.')) ? 'sent' : 'failed';
  return { app, email: mail };
}

async function tellOwners(title: string, body: string): Promise<number> {
  let n = 0;
  for (const id of await businessesWithPush()) n += (await sendPushToBusiness(id, { title, body, url: '/', tag: 'wa-health' })) ? 1 : 0;
  return n;
}

export interface HealthOutcome { bad: boolean; why: string; streak: number; told: 'none' | 'admin' | 'owners' | 'recovered' }

export async function runWhatsAppHealth(read: () => Promise<HealthReading> = fetchHealth): Promise<HealthOutcome> {
  const r = redis();
  const health = await read();
  const [okS, failS, lastS] = await Promise.all([r.getdel(KEYS.ok), r.getdel(KEYS.fail), r.getdel(KEYS.lastErr)]);
  const ok = Number(okS ?? 0), fail = Number(failS ?? 0);
  const lastErr = lastS ? (JSON.parse(lastS) as { code: number | null; text: string }) : null;

  let why = '';
  if (health.state === 'blocked') why = health.reasons.map((x) => `${x.code ?? ''} ${x.text}`.trim()).join('; ');
  else if (fail >= FAIL_THRESHOLD && ok === 0) why = `${fail} replies failed and none were delivered in the last 15 minutes${lastErr ? ` (${lastErr.code ?? ''} ${lastErr.text})` : ''}`;
  const bad = !!why;
  const code = health.reasons[0]?.code ?? lastErr?.code ?? null;

  if (!bad) {
    const wasDown = (await r.get(KEYS.state)) === 'down';
    const hadStreak = Number((await r.get(KEYS.streak)) ?? 0) > 0;
    await r.del(KEYS.streak, KEYS.state);
    if (wasDown) {
      await tellOwners('Unbarmore is back on WhatsApp', 'You can message the bot again. If you sent something and got no reply, please send it again.');
      await tellAdmin('WhatsApp is working again', 'Replies are going out again. Owners with the app were told.');
      return { bad, why, streak: 0, told: 'recovered' };
    }
    if (hadStreak) await tellAdmin('WhatsApp is working again', 'The problem cleared before owners were told.');
    return { bad, why, streak: 0, told: 'none' };
  }

  const streak = await r.incr(KEYS.streak);
  await r.expire(KEYS.streak, 6 * 3600);
  if (streak === 1) {
    await tellAdmin('WhatsApp replies are blocked', `Customers are not getting replies. Reason: ${why}\n${fixFor(code)}`);
    return { bad, why, streak, told: 'admin' };
  }
  if (streak >= OWNER_STREAK && (await r.set(KEYS.state, 'down', 'EX', 7 * 86400, 'NX'))) {
    const n = await tellOwners('WhatsApp is having a problem', 'Unbarmore may not reply on WhatsApp for a while. Keep recording your sales and expenses here in the app. Nothing is lost.');
    await tellAdmin('WhatsApp still blocked: owners told', `${n} shop(s) with the app were told to keep recording there. Reason: ${why}\n${fixFor(code)}`);
    return { bad, why, streak, told: 'owners' };
  }
  return { bad, why, streak, told: 'none' };
}
