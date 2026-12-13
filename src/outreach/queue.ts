import { sourceLink } from '../lib/source.js';
import { watDateKey } from '../lib/money.js';
import type { OutreachConfig } from './config.js';
import type { ConvertedLead, Funnel, OutreachRepo, SearchStat } from './repo.js';
import { chatLink, replyText } from './replies.js';
import { cleanArea, displayName, waMeUrl } from './scripts.js';
import type { Lead, Step } from './types.js';

/**
 * The daily drop: today's new leads (step 1) and the follow-ups that are due (step 2 two days after step 1, step 3 three days after step 2), as ONE message.
 * Each lead is a short link (/o/<code>) that opens WhatsApp with the right message typed; the long wa.me address is never in the drop, which is why 50 leads fit.
 * Asking again the same day gives the SAME drop (nobody is queued twice). Leads that were dropped and never sent go back to the queue the next day.
 */
const MAX_CHARS = 3_700;
const FOLLOWUP_CAP = 30;
const NUDGE_CAP = 10;

export const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '0%');
const nice = (n: number) => n.toLocaleString('en-NG');

export function funnelLines(f: Funnel, shops: number): string[] {
  return [
    `🏁 *Road to 1,000:* ${nice(shops)} shops on Unbarmore · ${nice(f.converted)} came from outreach (#outreach)`,
    `Queued ${nice(f.queued)} · Sent ${nice(f.sent)} · Opened ${nice(f.opened)} · Replied ${nice(f.replied)} · Converted ${nice(f.converted)} · Opted out ${nice(f.optedOut)} · No WhatsApp ${nice(f.noWhatsapp)}`,
  ];
}

/** A lead that answered but never asked for the link, now due its one check-in. */
export const isNudge = (l: Lead) => l.status === 'replied';
const linkFor = (l: Lead, step: Step, cfg: OutreachConfig) => (cfg.linkBase ? `${cfg.linkBase}/o/${l.code}` : isNudge(l) ? chatLink(l, replyText('nudge', l, cfg.botNumber)) : waMeUrl(l, step, cfg));
const labelFor = (l: Lead) => `${displayName(l.business_name).slice(0, 30)}${cleanArea(l.city_area) ? ` · ${cleanArea(l.city_area)}` : ''}`;

/** The step a lead is due for: what its drop asked for, else the next one. */
export const stepFor = (l: Lead): Step => (Math.min(3, Math.max(1, l.dropped_step ?? l.sequence_step + 1)) as Step);

export interface Drop { text: string; leads: Lead[]; fresh: number; followups: number; nudges?: number }

export async function buildDrop(repo: OutreachRepo, cfg: OutreachConfig, now: Date = new Date()): Promise<Drop> {
  const today = watDateKey(now);
  await repo.releaseOldDrops(today);
  let leads = await repo.todaysDrop(today);
  if (!leads.length) {
    const due = await repo.dueFollowups(now.toISOString(), FOLLOWUP_CAP);
    const fresh = await repo.freshQueue(cfg.batchSize);
    const nudges = await repo.dueReplyNudges(now.toISOString(), NUDGE_CAP);      // warm people first: they already answered
    const picked: { lead: Lead; step: Step }[] = [...nudges.map((l) => ({ lead: l, step: 1 as Step })), ...fresh.map((l) => ({ lead: l, step: 1 as Step })), ...due.map((l) => ({ lead: l, step: Math.min(3, l.sequence_step + 1) as Step }))];
    let used = 0; const take: typeof picked = [];
    for (const p of picked) { const len = labelFor(p.lead).length + (cfg.linkBase ? cfg.linkBase.length + 12 : 600) + 12; if (used + len > MAX_CHARS) break; used += len; take.push(p); }
    await repo.assignDrop(take.map((p, i) => ({ id: p.lead.id, step: p.step, no: i + 1 })), today);
    leads = await repo.todaysDrop(today);
  }
  const [f, shops] = await Promise.all([repo.funnel(), repo.shopCount()]);
  const nudge = leads.filter(isNudge), fresh = leads.filter((l) => !isNudge(l) && stepFor(l) === 1), follow = leads.filter((l) => !isNudge(l) && stepFor(l) > 1);
  const day = new Date(now.getTime() + 3_600_000).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const line = (l: Lead) => `${l.drop_no}. ${isNudge(l) ? '' : stepFor(l) > 1 ? `↩ Step ${stepFor(l)} · ` : ''}${labelFor(l)} ${linkFor(l, stepFor(l), cfg)}`;
  const body = [
    `📣 *Outreach drop · ${day}*`,
    ...(cfg.linkBaseProblem ? [`⚠️ ${cfg.linkBaseProblem}, so these links are long. Set it in Railway to this server's real address (Settings → Networking → Public Domain) for short links.`] : []),
    ...funnelLines(f, shops), '',
    ...(nudge.length ? [`*Answered but no link yet (${nudge.length}):* one gentle check-in each`, ...nudge.map(line), ''] : []),
    ...(fresh.length ? [`*New today (${fresh.length}):* tap, then send`, ...fresh.map(line), ''] : []),
    ...(follow.length ? [`*Follow-ups due (${follow.length}):*`, ...follow.map(line), ''] : []),
    ...(!leads.length ? ['Nothing to send today: no new leads are queued and no follow-up is due.', ''] : []),
    ...(cfg.botNumber ? ['When someone replies and wants to try it, send them this setup link:', sourceLink(cfg.botNumber, 'outreach'), ''] : []),
    'Then tell me: *SENT BATCH* (the ones you opened) · *REPLY 3 1* (they answered; I give you the next message) · *STOP 5* · *NOWA 7* · *OUTREACH STATS*',
  ].join('\n');
  return { text: body, leads, fresh: fresh.length, followups: follow.length, nudges: nudge.length };
}

const WEEK = 7 * 86_400_000;
export interface Activation { signedUp: number; activated: number; waiting: number; quiet: ConvertedLead[] }

/** Of the shops that signed up from outreach: how many logged a first confirmed entry within 7 days (the habit), how many are still inside their first week, and who went quiet. Pure. */
export function summariseActivation(rows: ConvertedLead[], now: Date): Activation {
  const a: Activation = { signedUp: rows.length, activated: 0, waiting: 0, quiet: [] };
  for (const r of rows) {
    const end = new Date(r.convertedAt).getTime() + WEEK;
    if (r.firstEntryAt && new Date(r.firstEntryAt).getTime() <= end) a.activated++;
    else if (now.getTime() < end) a.waiting++;
    else a.quiet.push(r);
  }
  return a;
}

export function activationLines(a: Activation): string[] {
  if (!a.signedUp) return [];
  return [
    '', '*After signup* (a first confirmed entry within 7 days is the real win)',
    `Signed up ${a.signedUp} · Logged a first entry ${a.activated} (${pct(a.activated, a.signedUp)}) · Still in their first week ${a.waiting} · Quiet after a week ${a.quiet.length}`,
    ...(a.quiet.length ? ['Nudge these by hand:', ...a.quiet.slice(0, 5).map((q) => `• ${displayName(q.name)} (${q.phone})`)] : []),
  ];
}

export function statsText(f: Funnel, shops: number, bySearch: SearchStat[] = [], searches?: { done: number; total: number; cooldownDays: number }, activation?: Activation): string {
  const sentPct = (n: number) => `${n} (${pct(n, f.sent)} of sent)`;
  const best = [...bySearch].filter((s) => s.leads > 0).sort((a, b) => b.converted - a.converted || b.replied - a.replied || b.leads - a.leads).slice(0, 10);
  return [
    '📊 *Outreach stats*', ...funnelLines(f, shops), '',
    `Leads in the system: ${nice(f.total)}`,
    `Sent (step 1 or later): ${nice(f.sent)} · Opened: ${nice(f.opened)} · Sequence finished: ${nice(f.completed)}`,
    `Replied: ${sentPct(f.replied)} · Converted: ${sentPct(f.converted)} · Opted out: ${sentPct(f.optedOut)}`,
    ...(f.autoBots ? [`Shops with an auto-reply bot (no person to reach): ${f.autoBots} (${pct(f.autoBots, f.sent)} of sent)`] : []),
    ...(activation ? activationLines(activation) : []),
    ...(searches ? ['', `Searches run: ${searches.done} of ${searches.total} (each runs once, then rests ${searches.cooldownDays} days: the same search finds the same places)`] : []),
    ...(best.length ? ['', '*By search* (leads · sent · replied · signed up)', ...best.map((s) => `• ${s.query}: ${s.leads} · ${s.sent} · ${s.replied}${s.sent ? ` (${pct(s.replied, s.sent)})` : ''} · ${s.converted}`)] : []),
  ].join('\n');
}
