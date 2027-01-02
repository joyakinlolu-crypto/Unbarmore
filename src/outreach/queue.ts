import { sourceLink } from '../lib/source.js';
import { watDateKey } from '../lib/money.js';
import type { OutreachConfig } from './config.js';
import type { ConvertedLead, Funnel, OutreachRepo, SearchStat } from './repo.js';
import { replyFor, waMeFor } from './messages.js';
import { dueMorning } from './time.js';
import { chatLink } from './replies.js';
import { cleanArea, displayName } from './scripts.js';
import { DAILY_SEND_CAP, LAST_STEP, type Lead, type Step } from './types.js';

/**
 * The daily drop: today's new leads (step 1) and the follow-ups that are due (step 2 two days after step 1, step 3 three days after step 2), as ONE message.
 * Each lead is a short link (/o/<code>) that opens WhatsApp with the right message typed; the long wa.me address is never in the drop, which is why 50 leads fit.
 * Asking again the same day gives the SAME drop (nobody is queued twice). Leads that were dropped and never sent go back to the queue the next day.
 */
const MAX_CHARS = 3_700;
const FOLLOWUP_CAP = 5;
const NUDGE_CAP = 10;

export const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '0%');
const nice = (n: number) => n.toLocaleString('en-NG');

export function funnelLines(f: Funnel, shops: number, campaign: string = 'unbarmore'): string[] {
  if (campaign === 'acenook') return [`Queued ${nice(f.queued)} · Sent ${nice(f.sent)} · Opened ${nice(f.opened)} · Replied ${nice(f.replied)} · Ordered ${nice(f.converted)} · Opted out ${nice(f.optedOut)} · No WhatsApp ${nice(f.noWhatsapp)}`];
  return [
    `🏁 *Road to 1,000:* ${nice(shops)} shops on Unbarmore · ${nice(f.converted)} came from outreach (#outreach)`,
    `Queued ${nice(f.queued)} · Sent ${nice(f.sent)} · Opened ${nice(f.opened)} · Replied ${nice(f.replied)} · Converted ${nice(f.converted)} · Opted out ${nice(f.optedOut)} · No WhatsApp ${nice(f.noWhatsapp)}`,
  ];
}

/** A lead that answered but has not signed up, now due its one check-in. */
export const isNudge = (l: Lead) => l.status === 'replied';
const linkFor = (l: Lead, step: Step, cfg: OutreachConfig) => (cfg.linkBase ? `${cfg.linkBase}/o/${l.code}` : isNudge(l) ? chatLink(l, replyFor(cfg, 'nudge', l)) : waMeFor(cfg, l, step));
const labelFor = (l: Lead, kind = false) => `${displayName(l.business_name).slice(0, 30)}${kind && l.category ? ` · ${String(l.category).slice(0, 24)}` : ''}${cleanArea(l.city_area) ? ` · ${cleanArea(l.city_area)}` : ''}`;      // Acenook shows the Maps category too, so a wrong kind of business is seen at a glance

/** The step a lead is due for: what its drop asked for, else the next one. */
export const stepFor = (l: Lead): Step => (Math.min(LAST_STEP, Math.max(1, l.dropped_step ?? l.sequence_step + 1)) as Step);

/**
 * Today's new leads, a fair share from each search instead of strictly oldest-first. Oldest-first meant one big search (100 fashion shops) used up every drop for a
 * week before a newer search (pharmacies) got a single message, so no kinds of shop could be compared. Within a search the oldest still go first. Pure.
 */
export function interleaveBySearch(pool: Lead[], take: number): Lead[] {
  const groups = new Map<string, Lead[]>();
  for (const l of pool) { const k = l.search_query ?? ''; groups.set(k, [...(groups.get(k) ?? []), l]); }
  const lists = [...groups.values()], out: Lead[] = [];
  for (let i = 0; out.length < take && lists.some((g) => i < g.length); i++) for (const g of lists) if (i < g.length && out.length < take) out.push(g[i]!);
  return out;
}

export interface Drop { text: string; leads: Lead[]; fresh: number; followups: number; nudges?: number; autoMarked?: Lead[]; part?: DropPart; total?: number }

/**
 * The day's list is sent in TWO parts, a morning half and an afternoon half, so the founder is never messaging dozens of new people in one stretch (WhatsApp restricts a
 * number that starts many new chats quickly). The list and its numbers (1, 2, 3 …) are still ONE list for the whole day: part 1 is the first half, part 2 the rest, and a
 * command like REPLY 14 means the same lead whichever part it was in. 'all' is the whole list at once (DROP ALL).
 */
export type DropPart = 'all' | 'am' | 'pm';
export const AFTERNOON_DROP_AT = '2:30 PM';
/** Before 2 PM Lagos time the founder is asking for part 1; from 2 PM, part 2. */
export const dropPartFor = (now: Date): 'am' | 'pm' => (new Date(now.getTime() + 3_600_000).getUTCHours() < 14 ? 'am' : 'pm');
/** Part 1 is the first half (rounded up), part 2 the rest. Warm leads and new ones come first in the list, so they are in the morning; follow-ups mostly fall in the afternoon. Pure. */
export function splitDrop<T extends { drop_no: number | null }>(leads: T[], part: DropPart): T[] {
  if (part === 'all') return leads;
  const sorted = [...leads].sort((a, b) => (a.drop_no ?? 0) - (b.drop_no ?? 0)), half = Math.ceil(sorted.length / 2);
  return part === 'am' ? sorted.slice(0, half) : sorted.slice(half);
}

/**
 * The founder taps each link and sends the message in WhatsApp, but often forgets SENT BATCH. Without this, an earlier drop's opened leads went back into the queue and
 * were dropped AGAIN (the same shop messaged twice), "Sent" stayed 0, and no follow-up was ever scheduled. So before an old drop is released, every lead whose link
 * was opened on or after its drop day is counted as sent, dated to its drop day. A lead opened by mistake is put back with UNSENT.
 */
export async function autoMarkOpenedAsSent(repo: OutreachRepo, today: string): Promise<Lead[]> {
  const opened = (await repo.openedNotMarked(today)).filter((l) => l.last_opened_at && l.dropped_on && watDateKey(new Date(l.last_opened_at)) >= l.dropped_on);
  const groups = new Map<string, Lead[]>();
  for (const l of opened) { const k = `${stepFor(l)}|${l.dropped_on}`; groups.set(k, [...(groups.get(k) ?? []), l]); }
  for (const [k, ls] of groups) {
    const [step, day] = [Number(k.split('|')[0]) as Step, k.split('|')[1]!];
    const at = new Date(`${day}T12:00:00+01:00`);
    await repo.markSent(ls.map((l) => l.id), step, at.toISOString(), step < LAST_STEP ? dueMorning(at, 2) : null);
  }
  return opened;
}

export async function buildDrop(repo: OutreachRepo, cfg: OutreachConfig, now: Date = new Date(), part: DropPart = 'all'): Promise<Drop> {
  const today = watDateKey(now);
  const autoMarked = await autoMarkOpenedAsSent(repo, today).catch(() => [] as Lead[]);
  await repo.releaseOldDrops(today);
  let leads = await repo.todaysDrop(today);
  if (!leads.length) {
    const due = await repo.dueFollowups(now.toISOString(), FOLLOWUP_CAP);
    const fresh = interleaveBySearch(await repo.freshQueue(Math.max(cfg.batchSize, 300)), cfg.batchSize);      // a fair share from each search, oldest first within it
    const nudges = await repo.dueReplyNudges(now.toISOString(), NUDGE_CAP);      // warm people first: they already answered
    const picked: { lead: Lead; step: Step }[] = [...nudges.map((l) => ({ lead: l, step: 1 as Step })), ...fresh.map((l) => ({ lead: l, step: 1 as Step })), ...due.filter((l) => l.sequence_step < LAST_STEP).map((l) => ({ lead: l, step: Math.min(LAST_STEP, l.sequence_step + 1) as Step }))].slice(0, DAILY_SEND_CAP);
    let used = 0; const take: typeof picked = [];
    for (const p of picked) { const len = labelFor(p.lead, cfg.campaign === 'acenook').length + (cfg.linkBase ? cfg.linkBase.length + 12 : 600) + 12; if (used + len > MAX_CHARS) break; used += len; take.push(p); }
    await repo.assignDrop(take.map((p, i) => ({ id: p.lead.id, step: p.step, no: i + 1 })), today);
    leads = await repo.todaysDrop(today);
  }
  const total = leads.length;
  leads = splitDrop(leads, part);                                    // the part asked for; the day's list and its numbers are the same
  const [f, shops] = await Promise.all([repo.funnel(), repo.shopCount()]);
  const acenook = cfg.campaign === 'acenook';
  const nudge = leads.filter(isNudge), fresh = leads.filter((l) => !isNudge(l) && stepFor(l) === 1), follow = leads.filter((l) => !isNudge(l) && stepFor(l) > 1);
  const day = new Date(now.getTime() + 3_600_000).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const line = (l: Lead) => `${l.drop_no}. ${isNudge(l) ? '' : stepFor(l) > 1 ? `↩ Step ${stepFor(l)} · ` : ''}${labelFor(l, cfg.campaign === 'acenook')} ${linkFor(l, stepFor(l), cfg)}`;
  const body = [
    `📣 *${acenook ? 'Acenook outreach drop' : 'Outreach drop'} · ${day}${part === 'am' ? ' · part 1 of 2 (morning)' : part === 'pm' ? ' · part 2 of 2 (afternoon)' : ''}*`,
    '🐢 *Send one at a time, about 2 minutes apart.* Sending many in one stretch is what WhatsApp flags as spam.',
    ...(part === 'all' ? [] : [part === 'am' ? `Send these a few minutes apart, not all at once. Part 2 (${total - leads.length} more) comes at ${AFTERNOON_DROP_AT}, so you never message everyone in one stretch.` : 'Send these a few minutes apart, not all at once. Same list as this morning, so the numbers carry on from part 1.']),
    ...(cfg.linkBaseProblem ? [`⚠️ ${cfg.linkBaseProblem}, so these links are long. Set it in Railway to this server's real address (Settings → Networking → Public Domain) for short links.`] : []),
    ...(part === 'pm' ? [] : funnelLines(f, shops, cfg.campaign)),
    ...(autoMarked.length ? [`✅ Counted ${autoMarked.length} as sent (you opened their links in an earlier drop): ${autoMarked.slice(0, 3).map((l) => displayName(l.business_name)).join(', ')}${autoMarked.length > 3 ? '…' : ''}. Opened one by mistake? Send UNSENT and the shop name.`] : []),
    '',
    ...(nudge.length ? [`*Answered, not signed up yet (${nudge.length}):* one gentle check-in each`, ...nudge.map(line), ''] : []),
    ...(fresh.length ? [`*New today (${fresh.length}):* tap, then send`, ...fresh.map(line), ''] : []),
    ...(follow.length ? [`*Follow-ups due (${follow.length}):*`, ...follow.map(line), ''] : []),
    ...(!leads.length ? [part === 'pm' && total > 0 ? 'Nothing more for this afternoon: this morning had everything.' : 'Nothing to send today: no new leads are queued and no follow-up is due.', ''] : []),
    ...(cfg.botNumber && !acenook ? ['When someone replies and wants to try it, send them this setup link:', sourceLink(cfg.botNumber, 'outreach'), ''] : []),
    acenook ? 'Then tell me: *SENT BATCH* (the ones you opened) · *REPLY 3 1* (they answered; I give you the price message) · *ORDERED 3* · *STOP 5* · *BOT 6* · *OUTREACH STATS*' : 'Then tell me: *SENT BATCH* (the ones you opened) · *REPLY 3 1* (they answered; I give you the next message) · *STOP 5* · *NOWA 7* · *OUTREACH STATS*',
  ].join('\n');
  return { text: body, leads, fresh: fresh.length, followups: follow.length, nudges: nudge.length, autoMarked, part, total };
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

export function statsText(f: Funnel, shops: number, bySearch: SearchStat[] = [], searches?: { done: number; total: number; cooldownDays: number }, activation?: Activation, campaign: string = 'unbarmore'): string {
  const sentPct = (n: number) => `${n} (${pct(n, f.sent)} of sent)`;
  const best = [...bySearch].filter((s) => s.leads > 0).sort((a, b) => b.converted - a.converted || b.replied - a.replied || b.leads - a.leads).slice(0, 10);
  return [
    campaign === 'acenook' ? '📊 *Acenook outreach stats*' : '📊 *Outreach stats*', ...funnelLines(f, shops, campaign), '',
    `Leads in the system: ${nice(f.total)}`,
    `Sent (step 1 or later): ${nice(f.sent)} · Opened: ${nice(f.opened)} · Sequence finished: ${nice(f.completed)}`,
    `Replied: ${sentPct(f.replied)} · ${campaign === 'acenook' ? 'Ordered' : 'Converted'}: ${sentPct(f.converted)} · Opted out: ${sentPct(f.optedOut)}`,
    ...(f.autoBots ? [`Shops with an auto-reply bot (no person to reach): ${f.autoBots} (${pct(f.autoBots, f.sent)} of sent)`] : []),
    ...(activation ? activationLines(activation) : []),
    ...(searches ? ['', `Searches run: ${searches.done} of ${searches.total} (each runs once, then rests ${searches.cooldownDays} days: the same search finds the same places)`] : []),
    ...(best.length ? ['', `*By search* (leads · sent · replied · ${campaign === 'acenook' ? 'ordered' : 'signed up'})`, ...best.map((s) => `• ${s.query}: ${s.leads} · ${s.sent} · ${s.replied}${s.sent ? ` (${pct(s.replied, s.sent)})` : ''} · ${s.converted}`)] : []),
  ].join('\n');
}
