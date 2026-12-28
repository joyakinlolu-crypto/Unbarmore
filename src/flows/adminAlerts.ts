import { isPaidTierId, PLAN_NAME } from '../config/plans.js';
import { grantBoost } from './boost.js';
import { cleanupStorage, RETENTION_DAYS } from '../jobs/storageCleanup.js';
import { videoSpeedReply } from './videoSpeed.js';
import { weeklyReply } from './weekly.js';
import { eventReply, linksReply, newShopsReply, promoterPackReply, promotersReply, sourcesReply } from './sources.js';
import { feedbackList } from './feedback.js';
import { alertAdmin, recentAlerts, takeMissedAlerts } from '../lib/alerts.js';
import { reply, type Reply } from '../services/whatsapp.js';
import { addStaff, addVideoCredits, db, isInServiceWindow } from '../db/supabase.js';
import { createHash, randomBytes } from 'node:crypto';
import { env } from '../config/env.js';
import { ngn } from '../lib/money.js';
import { scorecardReply } from './scorecard.js';
import { signedUrl, uploadFile } from '../db/supabase.js';
import { cloudVoiceStatus, synthesizeVoiceover } from '../services/ttsService.js';
import { PLANS, PRICES_NGN, type Tier } from '../config/plans.js';
import { usdNgn } from '../lib/aiCost.js';
import { parseAddStaffFor, parseGrantPlan, trialExpiry } from '../lib/grantPlan.js';
import { testOffWhatsAppChannels } from '../jobs/waHealth.js';
import { FOUNDING, foundingUntilFrom, marginTableText } from '../lib/pricing.js';

const wat = (t: number) => new Date(t + 3600_000).toISOString().slice(5, 16).replace('T', ' ');

/** Admin-only: ALERTS (what went wrong recently + anything missed) and TEST ALERT (proves alerts reach this phone). */
export async function adminAlertCommand(phone: string, text: string): Promise<Reply | null> {
  const t = text.trim();
  const fl = t.match(/^feedback\s+list(?:\s+(\d{1,2}))?$/i);
  if (fl) return feedbackList(phone, fl[1] ? Number(fl[1]) : 15);
  if (/^test alert$/i.test(t)) {
    const res = await alertAdmin('test', 'Test alert: if you can read this, failure alerts reach you', '', { key: String(Date.now()), cooldownS: 1 });
    const off = await testOffWhatsAppChannels();
    const wa = res === 'sent' ? '✅ WhatsApp: sent (its own message just above this one).' : `WhatsApp: ${res}.`;
    const app = off.app ? `✅ App notification: sent to ${off.app} device(s).` : '⚠️ App notification: no device. Open the Unbarmore app on this phone and allow notifications.';
    const mail = off.email === 'sent' ? '✅ Email: sent. Check your inbox (and spam).' : off.email === 'failed' ? '⚠️ Email: failed. Check RESEND_API_KEY and ALERT_EMAIL_TO in Railway.' : '⚠️ Email: not set up (RESEND_API_KEY and ALERT_EMAIL_TO in Railway).';
    return reply(phone).text(`🧪 *Test alert*\n${wa}\n${app}\n${mail}`);
  }
  // GRANT VIDEOS 08012345678 3: add video credits after a bank transfer (until card payments are live)
  const grant = t.match(/^grant videos?\s+(\+?\d[\d\s]{8,14}\d)\s+(\d{1,3})$/i);
  if (grant) {
    const digits = grant[1]!.replace(/\D/g, '');
    const phoneKey = digits.startsWith('234') ? digits : digits.startsWith('0') ? `234${digits.slice(1)}` : `234${digits}`;
    const { data: biz } = await db.from('businesses').select('id, name').eq('owner_phone', phoneKey).maybeSingle();
    if (!biz) return reply(phone).text(`No shop found for ${grant[1]}. Check the number (the owner's WhatsApp number).`);
    try {
      const qty = Number(grant[2]);
      const balance = await addVideoCredits(biz.id as string, qty);
      if (await isInServiceWindow(phoneKey)) await reply(phoneKey).text(`🎉 ${qty} video credit${qty > 1 ? 's' : ''} added! You now have *${balance}*. Send 2–3 product photos with the name and price to make one.`).send().catch(() => undefined);
      return reply(phone).text(`✅ Added ${qty} video credit${qty > 1 ? 's' : ''} to *${biz.name}*. Balance: ${balance}.`);
    } catch (e) {
      return reply(phone).text(`Could not add credits: ${String((e as Error)?.message ?? e).slice(0, 120)} (has migration 008 been run?)`);
    }
  }
  const gb = t.match(/^grant boost\s+(\+?\d[\d\s]{8,14}\d)\s+(\d{1,3})$/i);
  if (gb) {
    const digits = gb[1]!.replace(/\D/g, '');
    const phoneKey = digits.startsWith('234') ? digits : digits.startsWith('0') ? `234${digits.slice(1)}` : `234${digits}`;
    const { data: biz } = await db.from('businesses').select('id, name, subscription_tier').eq('owner_phone', phoneKey).maybeSingle();
    if (!biz) return reply(phone).text(`No shop found for ${gb[1]}. Check the number (the owner's WhatsApp number).`);
    if (biz.subscription_tier !== 'free_limited') return reply(phone).text(`${biz.name} is on ${biz.subscription_tier}. Boost is only for the free plan.`);
    try {
      const until = await grantBoost(biz.id as string, Number(gb[2]));
      if (await isInServiceWindow(phoneKey)) await reply(phoneKey).text(`🎉 Your Boost is on for ${gb[2]} more days. Send *BOOST* to see when it ends.`).send().catch(() => undefined);
      return reply(phone).text(`✅ Boost added to *${biz.name}*: ${gb[2]} days, until ${until.slice(0, 16).replace('T', ' ')} UTC.`);
    } catch (e) { return reply(phone).text(`Could not add the Boost: ${String((e as Error)?.message ?? e).slice(0, 120)} (has migration 019 been run?)`); }
  }
  // GRANT PLAN 08012345678 growth 7: a free trial of a paid plan for a pilot shop (pays nothing, drops back to free on its own)
  const gp = parseGrantPlan(t);
  if (gp) {
    const { data: biz } = await db.from('businesses').select('id, name, subscription_tier').eq('owner_phone', gp.phone).maybeSingle();
    if (!biz) return reply(phone).text(`No shop found for that number. They must say Hi to the bot first, then run this.`);
    if (isPaidTierId(biz.subscription_tier)) return reply(phone).text(`${biz.name} is already on ${biz.subscription_tier}. I did not change it.`);
    const { error } = await db.from('businesses').update({ subscription_tier: gp.tier, subscription_expires_at: trialExpiry(gp.days) }).eq('id', biz.id);
    if (error) return reply(phone).text(`Could not start the trial: ${String(error.message).slice(0, 120)}`);
    const label = PLAN_NAME[gp.tier];
    if (await isInServiceWindow(gp.phone)) await reply(gp.phone).text(`🎉 You now have *${label}* free for ${gp.days} days. Try it properly: tell me every sale and payment, add your staff (*ADD STAFF 0803… Name*), and send *BALANCE <customer name>* to get a statement for any customer.`).send().catch(() => undefined);
    return reply(phone).text(`✅ *${biz.name}* is on ${label} for ${gp.days} days, then drops back to the free plan on its own (nothing is deleted). Run *SCORECARD* after a week to see what they used.`);
  }
  const asf = parseAddStaffFor(t);
  if (asf) {
    const { data: biz } = await db.from('businesses').select('id, name, subscription_tier').eq('owner_phone', asf.owner).maybeSingle();
    if (!biz) return reply(phone).text('No shop found for the owner number. It must be the number she messages the bot from.');
    if (!PLANS[biz.subscription_tier as Tier]?.maxStaff) return reply(phone).text(`${biz.name} is on ${biz.subscription_tier}, which has no staff numbers. Run GRANT PLAN first.`);
    try {
      const res = await addStaff(biz.id as string, asf.staff, asf.name);
      return reply(phone).text(res === 'ok' ? `✅ ${asf.name} (${asf.staff}) added to *${biz.name}*. Tell them to message the bot to start logging sales.` : res === 'limit' ? `${biz.name} already has the maximum staff numbers.` : 'That number is already linked to a business.');
    } catch (e) { return reply(phone).text(`Could not add staff: ${String((e as Error)?.message ?? e).slice(0, 120)}`); }
  }
  // TABS ON 08012345678 / TABS OFF 08012345678: room tabs for ONE shop (a guest house). Off for every other shop.
  const tb = t.match(/^tabs\s+(on|off)\s+(\+?\d[\d\s]{8,14}\d)$/i);
  if (tb) {
    const d = tb[2]!.replace(/\D/g, ''), key = d.startsWith('234') ? d : d.startsWith('0') ? `234${d.slice(1)}` : `234${d}`, on = tb[1]!.toLowerCase() === 'on';
    const { data: biz } = await db.from('businesses').select('id, name').eq('owner_phone', key).maybeSingle();
    if (!biz) return reply(phone).text('No shop found for that number. It must be the number the owner messages the bot from.');
    const { error } = await db.from('businesses').update({ tabs_enabled: on }).eq('id', biz.id);
    if (error) return reply(phone).text(`Could not change room tabs: ${String(error.message).slice(0, 120)} (has migration 046 been run?)`);
    if (on && (await isInServiceWindow(key))) await reply(key).text('🛏️ *Room tabs are on for you.* One running bill per room, settled at checkout.', '', '• Open: _OPEN ROOM 4 Mr Okon 3 nights 30k a night deposit 50k transfer_', '• Add: _ROOM 4 ordered 2 jollof 6k_ (or send a voice note)', '• See the bill: _ROOM 4_ · all rooms: _TABS_', '• Check out: _ROOM 4 CHECKOUT_', '• Money by section: _SECTIONS_ (owner only)').send().catch(() => undefined);
    return reply(phone).text(`✅ Room tabs are ${on ? 'ON' : 'OFF'} for *${biz.name}*.${on ? ' Their staff can open tabs, add charges and check guests out; only the owner can cancel a tab or see SECTIONS.' : ' Open tabs stay in the database but cannot be used.'}`);
  }
  if (/^admin (?:link|web|login|console)$/i.test(t)) return adminLinkReply(phone);
  const tv = t.match(/^test voice(?:\s+(yoruba|pidgin|english))?$/i);
  if (tv) return testVoiceReply(phone, (tv[1] ?? 'english').toLowerCase());
  const sc = t.match(/^(?:score ?card|pilot)(?:\s+(\d{1,2}))?$/i);
  if (sc) return scorecardReply(phone, sc[1] ? Number(sc[1]) : 7);
  const cl = t.match(/^cleanup(?:\s+(dry|now))?$/i);
  if (cl) return cleanupReply(phone, cl[1]?.toLowerCase() !== 'now');
  if (/^links?$/i.test(t)) return linksReply(phone);
  if (/^video\s+(?:speed|times?)$/i.test(t)) return videoSpeedReply(phone);
  const wk = t.match(/^weekly(?:\s+(\d{1,2}))?$/i);
  if (wk) return weeklyReply(phone, wk[1] ? Number(wk[1]) : 4);
  const ev = t.match(/^event(?:\s+#?([a-z0-9][a-z0-9_-]{1,19}))?$/i);
  if (ev) return eventReply(phone, ev[1] ?? null);
  const pr = t.match(/^promoters?(?:\s+(.{1,40}))?$/i);
  if (pr) return pr[1] && !/^\d{1,3}$/.test(pr[1].trim()) ? promoterPackReply(phone, pr[1]) : promotersReply(phone, pr[1] ? Number(pr[1]) : 30);
  const fresh = t.match(/^(?:new|latest|recent)\s+(?:shops?|signups?|businesses)(?:\s+(\d{1,2}))?$/i);
  if (fresh) return newShopsReply(phone, fresh[1] ? Number(fresh[1]) : 15);
  const src = t.match(/^sources?(?:\s+(\d{1,3}))?$/i);
  if (src) return sourcesReply(phone, src[1] ? Number(src[1]) : 30);
  const fd = t.match(/^founding(?:\s+(remove\s+)?(\+?\d[\d\s]{8,14}\d))?$/i);
  if (fd) return foundingReply(phone, fd[2] ?? null, !!fd[1]);
  if (/^costs?$/i.test(t)) return costsReply(phone);
  if (/^alerts?$/i.test(t)) {
    const list = await recentAlerts(10);
    if (!list.length) return reply(phone).text('✅ No alerts in the last 7 days.');
    return reply(phone).text('*Recent alerts* (newest first)', '', ...list.map((a) => `${wat(a.t)} WAT  ${a.text}`));
  }
  return null;
}

/** Alerts that could not be delivered while the 24h window was closed: handed over the moment the admin messages the bot. */
export async function missedAlertsReply(phone: string): Promise<Reply | null> {
  const missed = await takeMissedAlerts();
  if (!missed.length) return null;
  return reply(phone).text(`📥 *${missed.length} alert${missed.length > 1 ? 's' : ''} while your WhatsApp window was closed*`, '', ...missed.map((m) => m.replace(/^🚨 \*Unbarmore alert\* /, '')));
}

/** Owner/staff asked to delete their data (NDPA right + Meta requirement). Acknowledge now; the platform owner is alerted to fulfil it within 30 days. */
export async function deleteDataRequest(phone: string, who: { business: string; role: string }): Promise<Reply> {
  void alertAdmin('system', `DATA DELETION REQUEST from ${who.business} (…${phone.slice(-4)}, ${who.role})`, 'Fulfil within 30 days: delete the business and its files, then confirm to them on WhatsApp. Keep payment records the law requires.', { key: phone, cooldownS: 86400 });
  return reply(phone).text(
    '🗑️ *Delete my data: request received.*',
    'We will delete your account, records, customers, photos and videos within 30 days and confirm here. Records the law requires us to keep (like payment records) are kept for the legal period.',
    '',
    'Changed your mind? Just keep using Unbarmore and tell us to cancel the request. To only stop messages, send *STOP*.',
  );
}

/** ADMIN: what the AI really cost over the last 7 days, per shop and per kind of work. ESTIMATES (see src/lib/aiCost.ts): compare with Google AI Studio's Spend page. */
async function costsReply(phone: string): Promise<Reply> {
  const since = new Date(Date.now() + 3600_000 - 6 * 86400_000).toISOString().slice(0, 10);
  const { data, error } = await db.from('ai_usage').select('business_id, kind, calls, images, est_cost_ngn').gte('day', since);
  if (error) return reply(phone).text('The usage log is not set up yet. Run migration 008 in Supabase first.');
  if (!data?.length) return reply(phone).text('📊 No AI usage logged yet. It fills as shops use the bot.');
  const byShop = new Map<string, { cost: number; photos: number; calls: number }>();
  const byKind = new Map<string, number>();
  let total = 0, photos = 0;
  for (const r of data) {
    const c = Number(r.est_cost_ngn), k = String(r.kind);
    total += c; photos += Number(r.images);
    byKind.set(k, (byKind.get(k) ?? 0) + c);
    const s = byShop.get(r.business_id as string) ?? { cost: 0, photos: 0, calls: 0 };
    s.cost += c; s.photos += Number(r.images); s.calls += Number(r.calls);
    byShop.set(r.business_id as string, s);
  }
  const ids = [...byShop.keys()];
  const { data: names } = await db.from('businesses').select('id, name').in('id', ids);
  const nameOf = new Map((names ?? []).map((n) => [n.id as string, n.name as string]));
  const top = [...byShop.entries()].sort((a, b) => b[1].cost - a[1].cost).slice(0, 10);
  return reply(phone).text(
    '📊 *AI cost, last 7 days* (estimates)',
    `Total: *${ngn(Math.round(total))}* · ${photos} photos cleaned · ${byShop.size} shop${byShop.size > 1 ? 's' : ''} · average ${ngn(Math.round(total / byShop.size))} per shop`,
    '',
    ...top.map(([id, s], i) => `${i + 1}. ${nameOf.get(id) ?? 'Shop'}: ${ngn(Math.round(s.cost))} (${s.photos} photos, ${s.calls} AI calls)`),
    '',
    `By kind: ${[...byKind.entries()].sort((a, b) => b[1] - a[1]).map(([k, c]) => `${k.replace('_', ' ')} ${ngn(Math.round(c))}`).join(' · ')}`,
    '_Estimates from token counts; check Google AI Studio → Spend for the real number._',
    '',
    ...marginTableText([1500, 1800, 2000, 2500], usdNgn()),
  );
}

/** ADMIN: FOUNDING (status) · FOUNDING 0801… (give a shop the locked Growth price) · FOUNDING REMOVE 0801… */
async function foundingReply(phone: string, target: string | null, remove: boolean): Promise<Reply> {
  const { data: list, error } = await db.from('businesses').select('id, name, owner_phone, founding_price_ngn, founding_until').not('founding_price_ngn', 'is', null);
  if (error) return reply(phone).text('Founding prices are not set up yet. Run migration 014 in Supabase first.');
  const used = list ?? [];
  if (!target) {
    return reply(phone).text(
      `🏅 *Founding shops: ${used.length} of ${FOUNDING.SLOTS}*`,
      `Growth at ${ngn(FOUNDING.GROWTH_NGN)}/month for ${FOUNDING.MONTHS} months, then ${ngn(PRICES_NGN.growth_15k.monthly)}.`,
      ...used.map((b) => `• ${b.name} (…${String(b.owner_phone).slice(-4)}) until ${String(b.founding_until).slice(0, 10)}`),
      '',
      'Give one: *FOUNDING 08012345678* · take one back: *FOUNDING REMOVE 08012345678*',
    );
  }
  const digits = target.replace(/\D/g, '');
  const key = digits.startsWith('234') ? digits : digits.startsWith('0') ? `234${digits.slice(1)}` : `234${digits}`;
  const { data: biz } = await db.from('businesses').select('id, name, founding_price_ngn').eq('owner_phone', key).maybeSingle();
  if (!biz) return reply(phone).text(`No shop found for ${target}. Use the owner's WhatsApp number.`);
  if (remove) {
    await db.from('businesses').update({ founding_price_ngn: null, founding_until: null }).eq('id', biz.id as string);
    return reply(phone).text(`✅ *${biz.name}* is back on list price.`);
  }
  if (!biz.founding_price_ngn && used.length >= FOUNDING.SLOTS) return reply(phone).text(`All ${FOUNDING.SLOTS} founding places are taken. Remove one first, or raise FOUNDING.SLOTS.`);
  await db.from('businesses').update({ founding_price_ngn: FOUNDING.GROWTH_NGN, founding_until: foundingUntilFrom() }).eq('id', biz.id as string);
  return reply(phone).text(`✅ *${biz.name}* is a founding shop: Growth at ${ngn(FOUNDING.GROWTH_NGN)}/month for ${FOUNDING.MONTHS} months. ${FOUNDING.SLOTS - used.length - (biz.founding_price_ngn ? 0 : 1)} place(s) left.`);
}

const VOICE_LINES: Record<string, string> = {
  english: 'Fresh Ankara gown, fifteen thousand naira. Message us on WhatsApp to order today.',
  pidgin: 'Oga, this Ankara gown sweet die! Na fifteen thousand naira only. Message us on WhatsApp make you order today.',
  yoruba: 'Aṣọ Ankara tuntun wà. Ẹ kọ̀wé sí wa lórí WhatsApp láti paṣẹ lónìí.',
};

/** Admin: TEST VOICE [yoruba|pidgin]. Makes a short voiceover through the real pipeline, says which service answered, and sends it so you can listen. */
export async function testVoiceReply(phone: string, lang: string): Promise<Reply> {
  const t0 = Date.now();
  try {
    const cloud = await cloudVoiceStatus(lang === 'yoruba');   // asked every time, so the reason Cloud is not being used is never a mystery
    const v = await synthesizeVoiceover(VOICE_LINES[lang] ?? VOICE_LINES.english!, { pidgin: lang === 'pidgin', yoruba: lang === 'yoruba' });
    const path = await uploadFile('videos', `admin-tests/voice-${Date.now()}.${v.ext}`, v.data, v.mime);
    const who = { cloud: 'Google Cloud Text-to-Speech', gemini: 'Gemini API speech (the capped one)', azure: 'Azure', google: 'Google TTS' }[v.provider ?? 'gemini'];
    return reply(phone).document(await signedUrl('videos', path), `voice-test-${lang}.${v.ext}`)
      .text(`🔊 *Voice test (${lang}) worked* via *${who}* in ${((Date.now() - t0) / 1000).toFixed(1)}s.`, `☁️ *Google Cloud voice:* ${cloud}`, 'Open the file and listen: does it sound right?');
  } catch (e) {
    return reply(phone).text(`☁️ *Google Cloud voice:* ${await cloudVoiceStatus(lang === 'yoruba').catch(() => 'unknown')}`, `🔇 *Voice test (${lang}) FAILED* after ${((Date.now() - t0) / 1000).toFixed(1)}s:`, String((e as Error)?.message ?? e).replace(/\s+/g, ' ').slice(0, 300), '', 'Videos made now will have music only. Check GOOGLE_TTS_CREDENTIALS_JSON / AZURE_SPEECH_KEY.');
  }
}

/** Admin: ADMIN LINK → a single-use link (10 minutes) that opens the admin console on the web. Only ever sent to ADMIN_PHONE. */
export async function adminLinkReply(phone: string): Promise<Reply> {
  const raw = randomBytes(32).toString('hex');
  const hash = createHash('sha256').update(raw).digest('hex');
  const { data, error } = await db.rpc('issue_admin_token', { p_token_hash: hash });
  if (error) return reply(phone).text('Admin links need a quick database update (migration 012). Run it in Supabase, then send ADMIN LINK again.');
  if (data !== true) return reply(phone).text('Too many admin links requested in the last 10 minutes. Wait a few minutes and try again.');
  return reply(phone).text(
    '🔐 *Admin console*',
    `${env.WEB_APP_URL.replace(/\/$/, '')}/admin/verify?token=${raw}`,
    '',
    'One tap, works once, expires in 10 minutes. Don\'t forward it: anyone with it can see every shop.',
  );
}

/** ADMIN: CLEANUP (dry run, only counts) · CLEANUP NOW (really deletes generated files older than the retention period). */
async function cleanupReply(phone: string, dry: boolean): Promise<Reply> {
  try {
    const r = await cleanupStorage({ dryRun: dry, budgetMs: 90_000 });
    const parts = Object.entries(r.byBucket).map(([b, n]) => `${b} ${n}`).join(' · ');
    return reply(phone).text(
      dry ? `🧹 *Cleanup check (nothing deleted):* ${r.deleted} generated file(s) older than ${RETENTION_DAYS} days out of ${r.checked} looked at.` : `🧹 *Cleanup done:* deleted ${r.deleted} generated file(s) older than ${RETENTION_DAYS} days (${r.checked} looked at).`,
      parts ? `By place: ${parts}` : '',
      'Logos and PDF receipts, invoices and statements are never touched.',
      dry ? 'Send *CLEANUP NOW* to really delete them. This also runs by itself every night at 3:30.' : '',
    );
  } catch (e) { return reply(phone).text(`Cleanup could not run: ${String((e as Error)?.message ?? e).slice(0, 140)}`); }
}
