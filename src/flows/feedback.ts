import { isPaidTierId } from '../config/plans.js';
import { claimOutbound, db, setSession, type Actor, type Business } from '../db/supabase.js';
import { messageAdmin } from '../lib/alerts.js';
import {
  adminLine, askLines, GOOD_USE_AT_LEAST, isPay, isRating, isStuck, nextAsk, PAY, PAY_LABEL, payReply, RATING_LABEL, RATINGS, ratingReply, STUCK, STUCK_LABEL, stuckReply, THANKS, WHY_PROMPT,
  type Ask,
} from '../lib/feedback.js';
import { reply, type Reply } from '../services/whatsapp.js';

const DAY = 86_400_000;
const STAGE_FOR_ASK: Record<Ask, 'd7' | 'stuck' | 'd21'> = { d7: 'd7', stuck: 'stuck', d21: 'd21' };

const ageDays = (b: { created_at: string }, now = Date.now()) => Math.floor((now - Date.parse(b.created_at)) / DAY);
const phoneTail = (p: string) => p.replace(/\D/g, '').slice(-4);

/** Saves one answer (best effort: the table is migration 035) and tells the admin at once (always). */
export async function recordFeedback(biz: Pick<Business, 'id' | 'name' | 'owner_phone' | 'subscription_tier' | 'created_at'>,
  row: { stage: string; rating?: string; choice?: string; message?: string }, answerForAdmin: string): Promise<void> {
  try { await db.from('feedback').insert({ business_id: biz.id, stage: row.stage, rating: row.rating ?? null, choice: row.choice ?? null, message: row.message ?? null, tier: biz.subscription_tier }); }
  catch { /* migration 035 not run yet: the admin still hears it below */ }
  void messageAdmin(adminLine({ shop: biz.name, tier: biz.subscription_tier, ageDays: ageDays(biz), phoneTail: phoneTail(biz.owner_phone), stage: row.stage.replace('_', ' '), answer: answerForAdmin }));
}

/** The one question this owner is due this morning, or null. Claims it (once per question, ever). Never throws. */
export async function claimFeedbackQuestion(biz: Business, now = Date.now()): Promise<Reply | null> {
  try {
    const age = ageDays(biz, now);
    if (age < 7) return null;
    const { count } = await db.from('transactions').select('id', { count: 'exact', head: true }).eq('business_id', biz.id).eq('status', 'confirmed');
    const paid = isPaidTierId(biz.subscription_tier);
    const ask = nextAsk({ ageDays: age, paid, confirmedEntries: count ?? 0 });
    if (!ask) return null;
    if (!(await claimOutbound(biz.id, `feedback_${ask}`, 'v1'))) return null;
    const r = reply(biz.owner_phone).text(...askLines(ask, biz.name));
    if (ask === 'd7') for (const k of RATINGS) r.button(`FBK:r:${k}`, RATING_LABEL[k].slice(0, 20));
    else if (ask === 'stuck') for (const k of STUCK) r.button(`FBK:s:${k}`, STUCK_LABEL[k].slice(0, 20));
    else r.listMenu('Choose one', PAY.map((k) => ({ id: `FBK:p:${k}`, title: PAY_LABEL[k].replace(/^\S+\s/, '').slice(0, 24), description: PAY_LABEL[k].split(' ')[0]! })));
    return r;
  } catch { return null; }
}

/** The owner tapped an answer: FBK:r:<rating> | FBK:s:<reason> | FBK:p:<reason>. */
export async function feedbackButton(actor: Actor, kind: string | undefined, value: string | undefined): Promise<Reply | null> {
  const b = actor.business;
  let out: { lines: string[]; askWhy: boolean } | null = null, stage = '', row: Record<string, string> = {}, label = '';
  if (kind === 'r' && isRating(value)) { out = ratingReply(value); stage = 'd7'; row = { rating: value }; label = RATING_LABEL[value]; }
  else if (kind === 's' && isStuck(value)) { out = stuckReply(value); stage = 'stuck'; row = { choice: value }; label = STUCK_LABEL[value]; }
  else if (kind === 'p' && isPay(value)) { out = payReply(value); stage = 'd21'; row = { choice: value }; label = PAY_LABEL[value]; }
  if (!out) return reply(actor.phone).text('Thanks! I could not match that answer.');
  await recordFeedback(b, { stage, ...row }, label);
  if (out.askWhy) await setSession(actor.phone, 'AWAITING_FEEDBACK', { stage: `${stage}_why`, _at: Date.now() });
  return reply(actor.phone).text(...out.lines);
}

/** The owner's written or spoken answer (state AWAITING_FEEDBACK), or typed `FEEDBACK <text>`. Returns the reply. */
export async function saveFeedbackText(actor: Actor, text: string, stage: string, spoken = false): Promise<Reply> {
  const clean = text.replace(/\s+/g, ' ').trim().slice(0, 700);
  if (clean.length < 3) return reply(actor.phone).text('Tell me in a few words, or say *cancel* to skip.');
  const st = ['d7_why', 'stuck_why', 'd21_why', 'free'].includes(stage) ? stage : 'free';
  await recordFeedback(actor.business, { stage: st, message: clean }, `${spoken ? '🎙️ ' : ''}“${clean}”`);
  await setSession(actor.phone, 'IDLE', {});
  return reply(actor.phone).text(THANKS);
}

/** Typing FEEDBACK alone: ask, and wait for the answer. */
export async function askFeedback(actor: Actor): Promise<Reply> {
  await setSession(actor.phone, 'AWAITING_FEEDBACK', { stage: 'free', _at: Date.now() });
  return reply(actor.phone).text('📝 *We read everything you send.*', WHY_PROMPT);
}

export const FEEDBACK_STALE_MS = 24 * 3_600_000;

/** ADMIN: FEEDBACK LIST [n] - the latest answers. */
export async function feedbackList(phone: string, n = 15): Promise<Reply> {
  const { data, error } = await db.from('feedback').select('created_at, stage, rating, choice, message, tier, businesses(name)').order('created_at', { ascending: false }).limit(Math.min(40, Math.max(1, n)));
  if (error) return reply(phone).text('Feedback history needs migration 035 in Supabase. New answers still reach you here as they arrive.');
  const rows = (data ?? []) as unknown as { created_at: string; stage: string; rating: string | null; choice: string | null; message: string | null; tier: string | null; businesses: { name?: string } | { name?: string }[] | null }[];
  if (!rows.length) return reply(phone).text('📝 No feedback yet.');
  const nameOf = (r: (typeof rows)[number]) => (Array.isArray(r.businesses) ? r.businesses[0]?.name : r.businesses?.name) ?? '?';
  const when = (iso: string) => new Date(Date.parse(iso) + 3_600_000).toISOString().slice(5, 16).replace('T', ' ');
  return reply(phone).text(`📝 *Latest feedback (${rows.length})*`, ...rows.map((r) => `• ${when(r.created_at)} · ${nameOf(r)} (${r.tier ?? '?'}) · ${r.stage.replace('_', ' ')}: ${r.rating ? RATING_LABEL[r.rating as keyof typeof RATING_LABEL] ?? r.rating : ''}${r.choice ? (STUCK_LABEL[r.choice as keyof typeof STUCK_LABEL] ?? PAY_LABEL[r.choice as keyof typeof PAY_LABEL] ?? r.choice) : ''}${r.message ? ` “${r.message.slice(0, 160)}”` : ''}`));
}
export { GOOD_USE_AT_LEAST };
