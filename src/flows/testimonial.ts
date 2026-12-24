import { claimOutbound, db, setSession, type Actor, type Business } from '../db/supabase.js';
import { recordFeedback } from './feedback.js';
import { reply, type Reply } from '../services/whatsapp.js';

/**
 * Asking a real owner, once, whether they would share how Unbarmore has helped. Only after 14 days of use and at least one recorded debt payment (a real result),
 * only inside their 9 PM note (no extra message), only the owner. Their words are saved for the founder to read; nothing is ever published automatically,
 * and "keep it private" is always an answer that changes nothing.
 */
export const TESTIMONIAL_AFTER_DAYS = 14;
export const ASK_LINES = [
  '💬 *Has Unbarmore helped your business?* If yes, tap *Share experience* and send one or two sentences in your own words.',
  'With your OK, we may show it on our website with your first name and business name. You can say no, and nothing changes.',
];
export const ASK_BUTTON = { id: 'TST:yes', title: '💬 Share experience' } as const;
const DAY = 86_400_000;

/** Due for this shop tonight? Claims it (once, ever) only when it is due. Never throws. */
export async function claimTestimonialAsk(biz: Pick<Business, 'id' | 'created_at'>, now = Date.now()): Promise<boolean> {
  try {
    if (now - Date.parse(biz.created_at) < TESTIMONIAL_AFTER_DAYS * DAY) return false;
    const { count } = await db.from('transactions').select('id', { count: 'exact', head: true }).eq('business_id', biz.id).eq('status', 'confirmed').eq('tx_type', 'debt_repayment');
    if (!count) return false;
    return await claimOutbound(biz.id, 'testimonial_ask', 'v1');
  } catch { return false; }
}

/** TST:yes / TST:pub / TST:priv */
export async function testimonialButton(actor: Actor, choice: string | undefined, payload: Record<string, unknown>): Promise<Reply> {
  const r = reply(actor.phone);
  if (actor.isStaff) return r.text('Thank you! This question is for the business owner.');
  if (choice === 'yes') {
    await setSession(actor.phone, 'AWAITING_TESTIMONIAL', { stage: 'words', _at: Date.now() });
    return r.text('🙏 Thank you! Send one or two sentences, by text or voice note: what has changed for your business since you started?', '_Say *cancel* to skip._');
  }
  const words = typeof payload.words === 'string' ? payload.words : '';
  if ((choice === 'pub' || choice === 'priv') && words) {
    const pub = choice === 'pub';
    await recordFeedback(actor.business, { stage: 'testimonial', choice: pub ? 'public' : 'private', message: words }, `⭐ TESTIMONIAL (${pub ? 'may show with first name and business name' : 'keep private'}): “${words}”`);
    await setSession(actor.phone, 'IDLE', {});
    return r.text(pub ? '🙏 Thank you! We will only use it with your first name and business name, and we will check with you first.' : '🙏 Thank you! We will keep it to ourselves. It still helps us a lot.');
  }
  return r.text('Thank you! Tap *Share experience* in the evening note to start again.');
}

/** Their words arrived (text, or a voice note already written down): keep them, then ask whether we may show them. */
export async function testimonialWords(actor: Actor, text: string): Promise<Reply> {
  const words = text.replace(/\s+/g, ' ').trim().slice(0, 600);
  if (words.length < 8) return reply(actor.phone).text('Tell me in a sentence or two, or say *cancel* to skip.');
  await setSession(actor.phone, 'AWAITING_TESTIMONIAL', { stage: 'consent', words, _at: Date.now() });
  return reply(actor.phone).text('🙏 Thank you! This is what you said:', `“${words}”`, '', 'May we show it on our website with your first name and business name? You can say no, and nothing changes.')
    .button('TST:pub', '✅ Yes, you can').button('TST:priv', '🔒 Keep it private');
}
