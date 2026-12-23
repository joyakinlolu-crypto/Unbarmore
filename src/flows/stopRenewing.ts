import { isPaidTierId } from '../config/plans.js';
import { db, type Actor } from '../db/supabase.js';
import { alertAdmin } from '../lib/alerts.js';
import { PaymentsNotLiveError, stopRenewal } from '../services/paystack.js';
import { reply, type Reply } from '../services/whatsapp.js';

const NAME = { lite: 'Lite', starter_5k: 'Starter', growth_15k: 'Growth' } as const;
const endLabel = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Lagos' });

type Facts =
  | { kind: 'staff' }
  | { kind: 'free' }                                  // not on a paid plan: nothing renews
  | { kind: 'no_card'; plan: string; end: string }   // paid by transfer / one-off: it simply ends, nothing is ever charged by itself
  | { kind: 'card'; plan: string; end: string; code: string };

function factsOf(actor: Actor): Facts {
  const b = actor.business;
  if (actor.isStaff) return { kind: 'staff' };
  if (!isPaidTierId(b.subscription_tier)) return { kind: 'free' };
  const plan = NAME[b.subscription_tier as keyof typeof NAME], end = endLabel(b.subscription_expires_at);
  return b.paystack_subscription_code ? { kind: 'card', plan, end, code: b.paystack_subscription_code } : { kind: 'no_card', plan, end };
}

/** STOP RENEWING: explain what happens, then ask. Nothing is changed until the owner taps the button. */
export async function stopRenewingAsk(actor: Actor): Promise<Reply> {
  const r = reply(actor.phone), f = factsOf(actor);
  if (f.kind === 'staff') return r.text('Only the business owner can change the plan.');
  if (f.kind === 'free') return r.text('You are not on a paid plan, so nothing renews and nothing will be charged.', 'Send *PLANS* any time to see the plans.');
  if (f.kind === 'no_card') return r.text(`Your *${f.plan}* plan does not renew by itself. It simply ends on *${f.end}*, and nothing will be charged.`, 'I will remind you before it ends in case you want to continue.');
  return r
    .text(`Stop your *${f.plan}* plan from renewing?`, '', `✅ It stays active until *${f.end}*, because you already paid for it.`, '✅ After that you move to the free plan. Your records are kept.', '✅ You will not be charged again.', '', 'You can start again any time with *PLANS*.')
    .button('STOPREN:yes', '🛑 Stop renewing').button('STOPREN:no', 'Keep my plan');
}

/** The owner tapped "Stop renewing". Re-checks everything now: a button can be old, and a second tap must be harmless. */
export async function stopRenewingConfirm(actor: Actor): Promise<Reply> {
  const r = reply(actor.phone), f = factsOf(actor);
  if (f.kind !== 'card') return stopRenewingAsk(actor);          // staff, free, or already stopped: say the truth instead of doing anything
  try {
    await stopRenewal(f.code);
  } catch (e) {
    if (!(e instanceof PaymentsNotLiveError)) await alertAdmin('system', `Stop renewing failed for ${actor.business.name}`, (e as Error).message, { key: `stopren:${actor.business.id}`, cooldownS: 600 });
    return r.text('I could not stop it just now. Nothing has changed and you have not been charged.', 'Please try again in a few minutes, or send *HELP* and we will do it for you.');
  }
  // Remember it only after Paystack agreed. The plan itself is untouched: it runs to its end date and the usual "your plan ends" reminders will follow.
  const { error } = await db.from('businesses').update({ paystack_subscription_code: null }).eq('id', actor.business.id).eq('paystack_subscription_code', f.code);
  if (error) await alertAdmin('system', `Renewal stopped at Paystack but not saved for ${actor.business.name}`, error.message, { key: `stopren-save:${actor.business.id}`, cooldownS: 600 });
  return r.text(`🛑 Done. Your *${f.plan}* plan will not renew.`, '', `It stays active until *${f.end}*. After that you move to the free plan, and you will not be charged again.`, 'To keep going later, send *PLANS*.');
}
