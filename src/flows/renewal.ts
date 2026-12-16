import { isPaidTierId, PAID_TIERS } from '../config/plans.js';
import { claimOutbound, db, debtors, isInServiceWindow, ledgerSummary, releaseOutbound, type Business } from '../db/supabase.js';
import { composeRenewal, stageFor, type RenewalFacts, type Stage } from '../lib/renewal.js';
import { isTestNumber } from '../lib/weekly.js';
import { remindersOff } from './reminders.js';
import { pendingSummary } from './pendingReminder.js';
import { reply } from '../services/whatsapp.js';

/**
 * Daily 10:00 job: tell owners their trial or plan is ending, or that a renewal did not go through. It sends ONLY inside the free 24-hour window (the same
 * rule as the 9 PM note) and at most once per stage per expiry date. It reads shops and sends a message; it does not touch the plan, the trial or any payment.
 */
const DAY = 86_400_000;
const BTN: Record<Stage, string> = { trial_3: '⭐ Pick a plan', trial_1: '⭐ Pick a plan', renew_3: '🔄 Renew / go yearly', grace: '🔄 Renew now' };

async function hasPaid(businessId: string): Promise<boolean> {
  const { data } = await db.from('billing_events').select('id').eq('business_id', businessId).eq('event_type', 'charge.success').eq('status', 'success').not('processed_at', 'is', null).limit(1);
  return (data ?? []).length > 0;
}

async function factsFor(b: Business, stage: Stage, end: string, days: number, now: number): Promise<RenewalFacts> {
  const [sum, owing, pend] = await Promise.all([
    ledgerSummary(b.id, new Date(b.created_at), new Date(now)).catch(() => null),
    debtors(b.id, 50).catch(() => []),
    pendingSummary(b.id).catch(() => ({ entries: 0 })),
  ]);
  return {
    name: b.name, tier: b.subscription_tier, end, days, byCard: !!b.paystack_subscription_code,
    entries: Number(sum?.tx_count ?? 0), sales: Number(sum?.revenue_ngn ?? 0),
    owed: owing.reduce((a, d) => a + d.outstanding_debt_ngn, 0), owedCount: owing.length, waiting: Number(pend.entries ?? 0),
  };
}

export async function runRenewalReminders(now = Date.now(), adminPhone?: string | null): Promise<{ checked: number; sent: number; skippedWindow: number }> {
  const horizon = new Date(now + 3 * DAY).toISOString(), floor = new Date(now - 3 * DAY).toISOString(), nowIso = new Date(now).toISOString();
  const [trials, paid] = await Promise.all([
    db.from('businesses').select('*').eq('subscription_tier', 'trial').gt('trial_ends_at', nowIso).lte('trial_ends_at', horizon),
    db.from('businesses').select('*').in('subscription_tier', [...PAID_TIERS]).gte('subscription_expires_at', floor).lte('subscription_expires_at', horizon),
  ]);
  const shops = [...((trials.data ?? []) as Business[]), ...((paid.data ?? []) as Business[])].filter((b) => !isTestNumber(b.owner_phone, adminPhone));
  const out = { checked: shops.length, sent: 0, skippedWindow: 0 };
  for (const b of shops) {
    try {
      const paidTier = isPaidTierId(b.subscription_tier);
      const due = stageFor({ tier: b.subscription_tier, trial_ends_at: b.trial_ends_at, subscription_expires_at: b.subscription_expires_at, hasPaid: paidTier ? await hasPaid(b.id) : false }, now);
      if (!due) continue;
      if (await remindersOff(b.id)) continue;                                   // the owner said stop
      if (!(await isInServiceWindow(b.owner_phone))) { out.skippedWindow++; continue; }   // outside the free window: no paid message; tomorrow may still catch them
      const key = due.end.slice(0, 10);
      if (!(await claimOutbound(b.id, `renewal_${due.stage}`, key))) continue;   // once per stage per expiry date
      const lines = composeRenewal(due.stage, await factsFor(b, due.stage, due.end, due.days, now));
      try { await reply(b.owner_phone).text(...lines).button('PLANS', BTN[due.stage]).send(); out.sent++; }
      catch (e) { await releaseOutbound(b.id, `renewal_${due.stage}`, key); throw e; }   // not sent: let tomorrow try again
    } catch (err) { console.error('[cron:renewal]', b.id, err); }
  }
  return out;
}
