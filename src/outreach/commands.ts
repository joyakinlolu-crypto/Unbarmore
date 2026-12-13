import { watDateKey } from '../lib/money.js';
import type { OutreachConfig } from './config.js';
import { buildDrop, statsText, stepFor, summariseActivation } from './queue.js';
import { NUDGE_AFTER, NUDGE_DAYS, parseReplyKey, replyText, REPLY_MENU, tapLink, type ReplyKey } from './replies.js';
import type { OutreachRepo } from './repo.js';
import { cleanArea, displayName } from './scripts.js';
import type { Lead } from './types.js';

/**
 * What the founder can send from the outreach WhatsApp number. Only the configured operator number is ever listened to; every other message is ignored here
 * and goes to the normal product bot as usual. A target is a number from today's drop ("3") or a lead's 8-character code. Replying, opting out, or "no WhatsApp"
 * stops all further follow-ups for that lead.
 */
const DAY = 86_400_000;
const CODE = /^[a-z2-9]{8}$/;

/** Midnight at the start of the (Nigerian) day `days` days after `from`, as an instant: follow-ups are due on a DAY, in the morning drop, not at a clock time. */
export const dueMorning = (from: Date, days: number): string => { const w = new Date(from.getTime() + 3_600_000 + days * DAY); return new Date(Date.UTC(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate()) - 3_600_000).toISOString(); };

export type OperatorCommand =
  | { t: 'drop' } | { t: 'stats' } | { t: 'help' } | { t: 'run' }
  | { t: 'sent'; mode: 'batch' | 'all' | 'targets'; targets: string[] }
  | { t: 'replied'; targets: string[] } | { t: 'nowa'; targets: string[] } | { t: 'reply'; target: string; key: ReplyKey | null }
  | { t: 'stop'; targets: string[]; reason: string };

const isTarget = (w: string) => /^\d{1,3}$/.test(w) || CODE.test(w);

function strictCommand(textRaw: string): OperatorCommand | null {
  const words = textRaw.trim().replace(/[.!,]+$/, '').split(/[\s,]+/).filter(Boolean);
  const head = (words[0] ?? '').toLowerCase(), rest = words.slice(1).map((w) => w.toLowerCase());
  if (words.length === 1 && head === 'drop') return { t: 'drop' };
  if (head === 'outreach' && rest[0] === 'stats' && words.length === 2) return { t: 'stats' };
  if (head === 'outreach' && rest[0] === 'help' && words.length === 2) return { t: 'help' };
  if (head === 'outreach' && rest[0] === 'run' && words.length === 2) return { t: 'run' };
  if (head === 'sent') {
    if (rest.length === 1 && rest[0] === 'batch') return { t: 'sent', mode: 'batch', targets: [] };
    if (rest.length === 1 && rest[0] === 'all') return { t: 'sent', mode: 'all', targets: [] };
    if (rest.length && rest.every(isTarget)) return { t: 'sent', mode: 'targets', targets: rest };
    return null;
  }
  if ((head === 'replied' || head === 'nowa') && rest.length && rest.every(isTarget)) return head === 'replied' ? { t: 'replied', targets: rest } : { t: 'nowa', targets: rest };
  if (head === 'reply' && rest.length >= 1 && rest.length <= 2 && isTarget(rest[0]!)) return { t: 'reply', target: rest[0]!, key: parseReplyKey(rest[1]) };
  if (head === 'stop' && rest.length && isTarget(rest[0]!)) {
    const i = rest.findIndex((w) => !isTarget(w));
    return { t: 'stop', targets: i < 0 ? rest : rest.slice(0, i), reason: (i < 0 ? [] : words.slice(1 + i)).join(' ').slice(0, 120) };
  }
  return null;
}

const KEYWORDS = new Set(['replied', 'answered', 'responded', 'nowa', 'whatsapp', 'stop', 'stopped', 'unsubscribe', 'interested', 'sent']);
const FILLER = new Set(['no', 'not', 'on', 'without', 'dont', 'doesnt', 'does', 'do', 'have', 'has', 'had', 'is', 'are', 'was', 'were', 'been', 'they', 'them', 'i', 'me', 'my', 'the', 'and', 'also', 'please', 'pls', 'ok', 'okay', 'lead', 'leads', 'shop', 'shops', 'number', 'num', 'nr', 'don', 'done', 'already', 'just', 'now', 'to', 'a', 'with']);

/**
 * Typing on a phone: "No 4 replied", "4 replied", "3 and 5 replied", "7 no whatsapp", "2 not interested", "3 sent". Only for a message made of ONE kind of action plus
 * lead NUMBERS (never codes) and harmless filler words: any other word and we do not guess. Anything that is not exact (the strict forms above) lands here.
 */
function looseCommand(textRaw: string): OperatorCommand | null {
  const words = textRaw.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  const has = (...ws: string[]) => ws.some((w) => words.includes(w));
  const kinds: ('replied' | 'nowa' | 'stop' | 'sent')[] = [];
  if (has('replied', 'answered', 'responded')) kinds.push('replied');
  if (has('nowa') || (has('whatsapp') && has('no', 'not', 'without', 'dont', 'doesnt'))) kinds.push('nowa');
  if (has('stop', 'stopped', 'unsubscribe') || (has('interested') && has('not'))) kinds.push('stop');
  if (has('sent')) kinds.push('sent');
  if (kinds.length !== 1) return null;
  const targets: string[] = [];
  for (const w of words) {
    if (KEYWORDS.has(w) || FILLER.has(w)) continue;
    if (/^\d{1,3}$/.test(w)) { if (!targets.includes(w)) targets.push(w); continue; }
    return null;
  }
  if (!targets.length) return null;
  const kind = kinds[0]!;
  if (kind === 'replied') return { t: 'replied', targets };
  if (kind === 'nowa') return { t: 'nowa', targets };
  if (kind === 'stop') return { t: 'stop', targets, reason: has('interested') ? 'not interested' : '' };
  return { t: 'sent', mode: 'targets', targets };
}

export const parseOperatorCommand = (text: string): OperatorCommand | null => strictCommand(text) ?? looseCommand(text);

/** The message was meant as an outreach command but is not understood (mentions a lead number and a command word). Used to answer with a hint instead of the normal bot chatting back. */
export const looksLikeCommandAttempt = (text: string): boolean => /\b(replied|answered|responded|nowa|reply)\b/i.test(text) && /\b\d{1,3}\b/.test(text);

export const COMMAND_HINT = 'I did not understand that. Try: REPLIED 4 · REPLY 4 1 · STOP 4 · NOWA 4 · SENT BATCH. The number is the one next to the shop in today\'s drop.';

export const HELP_TEXT = [
  '*Outreach commands*',
  'DROP: today\'s batch (the same one if you ask twice)',
  'SENT BATCH: mark the ones you OPENED today as sent (the rest go back in the queue)',
  'SENT ALL · SENT 3 7 · SENT k7m2p9xa',
  'REPLY 3 1 · REPLY 3 2 · REPLY 3 yes · REPLY 3 who · REPLY 3 how · REPLY 3 price · REPLY 3 no: they answered; I give you the next message to send (and mark them replied). Send just REPLY 3 to see the choices',
  'REPLIED 3: they answered, stop follow-ups (use REPLY 3 1 instead when you want me to bring them back once if they never ask for the link)',
  'STOP 5 (and why, if you like): they asked not to be messaged, never again',
  'NOWA 7: not on WhatsApp',
  'OUTREACH RUN: search now (one search, a few cents, then your list is ready)',
  'OUTREACH STATS: the funnel, and which searches work best',
].join('\n');

async function resolve(repo: OutreachRepo, targets: string[]): Promise<{ leads: Lead[]; missing: string[] }> {
  const day = await repo.latestDropDay();
  const leads: Lead[] = [], missing: string[] = [];
  for (const t of targets) {
    const l = /^\d{1,3}$/.test(t) ? (day ? await repo.byDropNo(day, Number(t)) : null) : await repo.byCode(t);
    if (l && !leads.some((x) => x.id === l.id)) leads.push(l); else if (!l) missing.push(t);
  }
  return { leads, missing };
}
const nothing = (m: string[]) => (m.length ? ` I could not find: ${m.join(', ')}.` : '');

/** Run one operator command. Returns the reply text. */
export async function runOperatorCommand(cmd: OperatorCommand, repo: OutreachRepo, cfg: OutreachConfig, now: Date = new Date(), ctx: { startSearch?: () => Promise<string> } = {}): Promise<string> {
  if (cmd.t === 'drop') return (await buildDrop(repo, cfg, now)).text;
  if (cmd.t === 'help') return HELP_TEXT;
  if (cmd.t === 'run') return ctx.startSearch ? ctx.startSearch() : 'Searching is not available here.';
  if (cmd.t === 'stats') {
    const done = await repo.lastRunByQuery();
    const queries = [...done.keys()].slice(0, 12);
    const act = summariseActivation(await repo.convertedWithFirstEntry().catch(() => []), now);
    return statsText(await repo.funnel(), await repo.shopCount(), queries.length ? await repo.searchStats(queries) : [], { done: cfg.targets.filter((t) => done.has(t)).length, total: cfg.targets.length, cooldownDays: cfg.searchCooldownDays }, act);
  }

  if (cmd.t === 'sent') {
    let leads: Lead[]; let missing: string[] = []; let left = 0;
    if (cmd.mode === 'targets') ({ leads, missing } = await resolve(repo, cmd.targets));
    else {
      const day = await repo.latestDropDay();
      const dropped = day ? await repo.todaysDrop(day) : [];
      leads = cmd.mode === 'all' ? dropped : dropped.filter((l) => l.last_opened_at && watDateKey(new Date(l.last_opened_at)) >= (l.dropped_on ?? day!));
      left = dropped.length - leads.length;
    }
    let marked = await repo.clearNudge(leads.filter((l) => l.status === 'replied').map((l) => l.id));      // an answered lead's check-in was sent: it will not come back
    for (const step of [1, 2, 3] as const) {
      const ids = leads.filter((l) => l.status !== 'replied' && stepFor(l) === step).map((l) => l.id);
      marked += await repo.markSent(ids, step, now.toISOString(), step === 1 ? dueMorning(now, 2) : step === 2 ? dueMorning(now, 3) : null);
    }
    return `✅ Marked ${marked} as sent.${left ? ` ${left} you did not open stay in the queue for tomorrow (use SENT ALL if you sent them without opening the link).` : ''}${nothing(missing)}`;
  }

  if (cmd.t === 'reply') {
    const { leads: found, missing: gone } = await resolve(repo, [cmd.target]);
    const lead = found[0];
    if (!lead) return `I could not find ${cmd.target}.`;
    const who = `${displayName(lead.business_name)}${cleanArea(lead.city_area) ? ` · ${cleanArea(lead.city_area)}` : ''}`;
    if (!cmd.key) return [`*${who}*: what did they say?`, ...REPLY_MENU.map((m) => m.replace('REPLY 3', `REPLY ${cmd.target}`))].join('\n');
    if (lead.status === 'opted_out') return `🛑 ${who} asked not to be messaged. Do not send them anything.`;
    if (lead.status === 'no_whatsapp') return `📵 ${who} is marked as not on WhatsApp.`;
    const text = replyText(cmd.key, lead, cfg.botNumber);
    const nudgeAt = cmd.key !== 'nudge' && NUDGE_AFTER.has(cmd.key) ? dueMorning(now, NUDGE_DAYS) : null;
    const note = cmd.key === 'no' ? (await repo.setStatus([lead.id], 'opted_out', { opt_out_reason: 'not interested' }), 'Marked as opted out: they will never be messaged again.')
      : lead.status === 'converted' ? 'They are already a Unbarmore shop.'
      : cmd.key === 'nudge' ? (await repo.setStatus([lead.id], 'replied'), 'Check-in recorded: it will not come back.')
      : nudgeAt ? (await repo.setStatus([lead.id], 'replied', { next_followup_at: nudgeAt }), `Marked as replied. If they do not ask for the link, one gentle check-in comes back in your drop in ${NUDGE_DAYS} days.`)
      : (await repo.setStatus([lead.id], 'replied'), 'Marked as replied: no more follow-ups.');
    return [`*${who}*`, '', text, '', `Tap to open their chat with this typed:`, tapLink(lead, cmd.key, text, cfg.linkBase), '', note, nothing(gone)].filter((x, i, a) => x !== '' || a[i - 1] !== '').join('\n').trim();
  }

  const { leads, missing } = await resolve(repo, cmd.targets);
  const ids = leads.map((l) => l.id);
  if (!ids.length) return `Nothing changed.${nothing(missing)}`;
  if (cmd.t === 'replied') { const n = await repo.setStatus(ids, 'replied'); return `💬 ${n} marked as replied. No more follow-ups for them.${nothing(missing)}`; }
  if (cmd.t === 'nowa') { const n = await repo.setStatus(ids, 'no_whatsapp', { is_whatsapp_valid: false }); return `📵 ${n} marked as not on WhatsApp.${nothing(missing)}`; }
  const n = await repo.setStatus(ids, 'opted_out', { opt_out_reason: cmd.reason || 'asked to stop' });
  return `🛑 ${n} opted out. They will never be messaged again, even if the number is found again.${nothing(missing)}`;
}
