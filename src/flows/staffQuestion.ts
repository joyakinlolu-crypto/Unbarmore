import { claimOutbound, db, type Actor, type Business } from '../db/supabase.js';
import { recordPrompt } from '../lib/limitHits.js';
import { reply, type Reply } from '../services/whatsapp.js';
import { isStaffAnswer, staffAnswerLines, staffInfoLines, staffQuestionDue, staffQuestionLines, STAFF_REASK_DAYS, type StaffAnswer } from '../lib/staffQuestion.js';
import { PRICES_NGN } from '../config/plans.js';
import { ngn } from '../lib/money.js';

const DAY = 86_400_000;

/** The one question for an owner who is due it, or null. Claims it (outbound_log) so it is sent once per 30 days at most. Never throws. */
export async function claimStaffQuestion(biz: Business, now = Date.now()): Promise<Reply | null> {
  try {
    if (biz.subscription_tier === 'growth_15k' || isStaffAnswer((biz as { has_staff?: string | null }).has_staff)) return null;
    const { count } = await db.from('transactions').select('id', { count: 'exact', head: true })
      .eq('business_id', biz.id).eq('tx_type', 'sale').eq('status', 'confirmed');
    if (!staffQuestionDue({ tier: biz.subscription_tier, hasStaff: (biz as { has_staff?: string | null }).has_staff, confirmedSales: count ?? 0 })) return null;
    if (!(await claimOutbound(biz.id, 'staff_question', String(Math.floor(now / (STAFF_REASK_DAYS * DAY)))))) return null;
    return reply(biz.owner_phone).text(...staffQuestionLines(biz.name)).button('STF:yes', '👥 Yes, I have staff').button('STF:solo', '🙋 Just me');
  } catch { return null; }
}

/** The owner tapped an answer. Saved when the column exists (migration 034); the reply is the same either way. */
export async function answerStaffQuestion(actor: Actor, answer: string | undefined): Promise<Reply> {
  if (!isStaffAnswer(answer)) return reply(actor.phone).text('Thanks! I could not match that answer.');
  const a: StaffAnswer = answer;
  try { await db.from('businesses').update({ has_staff: a }).eq('id', actor.business.id); } catch { /* migration 034 not run yet: still answer */ }
  const growth = actor.business.subscription_tier === 'growth_15k';
  const r = reply(actor.phone).text(...staffAnswerLines(a, growth));
  if (a === 'yes' && !growth) void recordPrompt(actor.business, 'staff_question');
  if (a === 'yes' && !growth) r.button('PAY:growth_15k:monthly', `Growth ${ngn(PRICES_NGN.growth_15k.monthly)}`.slice(0, 20)).button('PLANS', '⭐ See plans');
  return r;
}

/** Typing STAFF: the same explanation, for anyone, any time. */
export function staffInfoReply(actor: Actor): Reply {
  const growth = actor.business.subscription_tier === 'growth_15k';
  const r = reply(actor.phone).text(...staffInfoLines(growth));
  if (!growth) r.button('PAY:growth_15k:monthly', `Growth ${ngn(PRICES_NGN.growth_15k.monthly)}`.slice(0, 20)).button('PLANS', '⭐ See plans');
  return r;
}
