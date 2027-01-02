import { watDateKey } from '../lib/money.js';
import { LAST_STEP } from './types.js';
import type { OutreachConfig } from './config.js';
import { buildDrop, dropPartFor, statsText, stepFor, summariseActivation } from './queue.js';
import { replyFor } from './messages.js';
import { answerAtEnd, NUDGE_AFTER, NUDGE_DAYS, PAIN_LABEL, painsFor, parseReplyKey, REPLY_MENU, tapLink, type Content, type ReplyKey } from './replies.js';
import { fitGroup, isOrderBased } from './segments.js';
import { fitReply } from './fit.js';
import { journeyReply } from './journey.js';
import { matchByName, nameQueryOk } from './names.js';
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

export { dueMorning } from './time.js';
import { dueMorning } from './time.js';

export type OperatorCommand =
  | { t: 'drop'; part?: '1' | '2' | 'all' } | { t: 'stats' } | { t: 'help' } | { t: 'run' } | { t: 'journey' } | { t: 'fit' } | { t: 'pains' }
  | { t: 'sent'; mode: 'batch' | 'all' | 'targets'; targets: string[] }
  | { t: 'replied'; targets: string[] } | { t: 'nowa'; targets: string[] } | { t: 'reply'; target: string; key: ReplyKey | null; nameCheck?: string }
  | { t: 'stop'; targets: string[]; reason: string } | { t: 'bot'; targets: string[] } | { t: 'ordered'; targets: string[] } | { t: 'unsent'; targets: string[] };

const isTarget = (w: string) => /^\d{1,3}$/.test(w) || CODE.test(w);

function strictCommand(textRaw: string): OperatorCommand | null {
  const words = textRaw.trim().replace(/[.!,]+$/, '').split(/[\s,]+/).filter(Boolean);
  const head = (words[0] ?? '').toLowerCase(), rest = words.slice(1).map((w) => w.toLowerCase());
  if (words.length === 1 && head === 'drop') return { t: 'drop' };
  if (words.length === 2 && head === 'drop' && ['1', '2', 'all'].includes(rest[0]!)) return { t: 'drop', part: rest[0] as '1' | '2' | 'all' };
  if (words.length === 1 && head === 'journey') return { t: 'journey' };
  if (words.length === 1 && head === 'fit') return { t: 'fit' };
  if (words.length === 1 && (head === 'pains' || head === 'pain')) return { t: 'pains' };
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
  if (head === 'reply' && rest.length >= 2 && isTarget(rest[0]!)) {               // "REPLY 31 1 and 2", or the drop line copied whole: "REPLY 31 Woman Elegante 1 2" (the number decides)
    const end = answerAtEnd(rest.slice(1));
    const between = end ? rest.slice(1, rest.length - end.used) : [];
    if (end) return { t: 'reply', target: rest[0]!, key: end.key, ...(between.length ? { nameCheck: between.join(' ') } : {}) };
  }
  if (head === 'reply' && rest.length >= 1) {                                    // by name: "REPLY Jady 1", "REPLY Jady Cute price", "REPLY Jady 1 and 2", "REPLY Jady"
    const end = rest.length > 1 ? answerAtEnd(rest.slice(1)) : null;
    const key = end?.key ?? null;
    const nameWords = end ? rest.slice(0, rest.length - end.used) : rest;
    if (nameQueryOk(nameWords)) return { t: 'reply', target: `n:${nameWords.join(' ')}`, key };
    return null;
  }
  if (head === 'unsent' && rest.length) {
    if (rest.every(isTarget)) return { t: 'unsent', targets: rest };
    return nameQueryOk(rest) ? { t: 'unsent', targets: [`n:${rest.join(' ')}`] } : null;
  }
  if (head === 'bot' && rest.length) {
    if (rest.every(isTarget)) return { t: 'bot', targets: rest };
    if (nameQueryOk(rest)) return { t: 'bot', targets: [`n:${rest.join(' ')}`] };
    return null;
  }
  if (head === 'stop' && rest.length && isTarget(rest[0]!)) {
    const i = rest.findIndex((w) => !isTarget(w));
    return { t: 'stop', targets: i < 0 ? rest : rest.slice(0, i), reason: (i < 0 ? [] : words.slice(1 + i)).join(' ').slice(0, 120) };
  }
  return null;
}

const KEYWORDS = new Set(['replied', 'answered', 'responded', 'nowa', 'whatsapp', 'stop', 'stopped', 'unsubscribe', 'interested', 'sent', 'bot', 'robot', 'autoreply', 'auto', 'reply', 'replies', 'automatic', 'automated', 'ordered', 'bought']);
const LABELS = new Set(['lead', 'leads', 'shop', 'shops', 'number', 'num', 'nr']);
const FILLER = new Set(['no', 'not', 'on', 'without', 'dont', 'doesnt', 'does', 'do', 'have', 'has', 'had', 'is', 'are', 'was', 'were', 'been', 'they', 'them', 'i', 'me', 'my', 'the', 'and', 'also', 'please', 'pls', 'ok', 'okay', 'don', 'done', 'already', 'just', 'now', 'to', 'a', 'an', 'it', 'its', 'their', 'with']);

/**
 * Typing on a phone: "No 4 replied", "4 replied", "3 and 5 replied", "7 no whatsapp", "2 not interested", "3 sent". Only for a message made of ONE kind of action plus
 * lead NUMBERS (never codes) and harmless filler words: any other word and we do not guess. Anything that is not exact (the strict forms above) lands here.
 */
function looseCommand(textRaw: string): OperatorCommand | null {
  const words = textRaw.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  const has = (...ws: string[]) => ws.some((w) => words.includes(w));
  const kinds: ('replied' | 'nowa' | 'stop' | 'sent' | 'bot' | 'ordered')[] = [];
  if (has('replied', 'answered', 'responded')) kinds.push('replied');
  if (has('nowa') || (has('whatsapp') && has('no', 'not', 'without', 'dont', 'doesnt'))) kinds.push('nowa');
  if (has('stop', 'stopped', 'unsubscribe') || (has('interested') && has('not'))) kinds.push('stop');
  if (has('sent')) kinds.push('sent');
  if (has('ordered', 'bought')) kinds.push('ordered');
  if (has('bot', 'robot', 'autoreply') || (has('auto', 'automatic', 'automated') && has('reply', 'replies'))) kinds.push('bot');
  if (kinds.length !== 1) return null;
  const kind = kinds[0]!;
  const targets: string[] = []; const nameWords: string[] = [];
  const hasNumber = words.some((w) => /^\d{1,3}$/.test(w));
  for (const w of words) {
    if (KEYWORDS.has(w) || FILLER.has(w)) continue;
    if (hasNumber && LABELS.has(w)) continue;               // "shop 4 replied", "lead 4", "number 4": a label before a drop number. Without a number these are just words of a shop name.
    if (/^\d{1,3}$/.test(w)) { if (!targets.includes(w)) targets.push(w); continue; }
    nameWords.push(w);                                     // a word that is not a number: part of a shop's name
  }
  if (nameWords.length) {
    if (targets.length || kind === 'sent' || !nameQueryOk(nameWords)) return null;       // never mix numbers with a name; "sent" needs numbers; odd words are not a name
    targets.push(`n:${nameWords.join(' ')}`);
  }
  if (!targets.length) return null;
  if (kind === 'replied') return { t: 'replied', targets };
  if (kind === 'nowa') return { t: 'nowa', targets };
  if (kind === 'stop') return { t: 'stop', targets, reason: has('interested') ? 'not interested' : '' };
  if (kind === 'bot') return { t: 'bot', targets };
  if (kind === 'ordered') return { t: 'ordered', targets };
  return { t: 'sent', mode: 'targets', targets };
}

/** The shop name FIRST, as people type it when they copy the name from the drop: "Jady's Cute Clothingline Reply 1", "Jady reply price". The word "reply" and an answer come last. */
function nameFirstReply(textRaw: string): OperatorCommand | null {
  const words = textRaw.trim().replace(/[.!,]+$/, '').split(/[\s,]+/).filter(Boolean);
  if (words.length < 3) return null;
  const end = answerAtEnd(words.slice(1));
  if (!end || (words[words.length - end.used - 1] ?? '').toLowerCase() !== 'reply') return null;
  const key = end.key;
  const nameWords = words.slice(0, -(end.used + 1));
  return nameQueryOk(nameWords) ? { t: 'reply', target: `n:${nameWords.join(' ').toLowerCase()}`, key } : null;
}

export const parseOperatorCommand = (text: string): OperatorCommand | null => strictCommand(text) ?? looseCommand(text) ?? nameFirstReply(text);

/**
 * "STOP reminders" is an ordinary product command too. A STOP that names a shop is ours only if some shop you have messaged has that name; otherwise it goes on to the normal bot.
 * (Every other command word is unusual enough to answer with a clear "could not find" instead.)
 */
export async function isForOutreach(cmd: OperatorCommand, repo: OutreachRepo): Promise<boolean> {
  if (cmd.t !== 'stop' || !cmd.targets.some((t) => t.startsWith('n:'))) return true;
  const r = await resolve(repo, cmd.targets);
  return r.leads.length > 0 || r.ambiguous.length > 0;
}

/** The message was meant as an outreach command but is not understood (mentions a lead number and a command word). Used to answer with a hint instead of the normal bot chatting back. */
export const looksLikeCommandAttempt = (text: string): boolean => /\b(replied|answered|responded|nowa|reply)\b/i.test(text) && /\b\d{1,3}\b/.test(text);

/** PAINS: what leads picked, counted by meaning (a lead who picked two counts for both), for shops and for order-based work, and the top pain per kind of business. Pure. */
export function painsText(rows: { pain_picked: string; search_query: string | null; category: string | null }[]): string {
  if (!rows.length) return '🎯 *Which pain leads picked:* none saved yet. Record answers with REPLY (for example REPLY 31 1) and they are counted here. (Needs migration 056.)';
  const tally = (rs: typeof rows) => { const m = new Map<Content, number>(); for (const r of rs) for (const p of r.pain_picked.split(',') as Content[]) if (p in PAIN_LABEL) m.set(p, (m.get(p) ?? 0) + 1); return [...m].sort((a, b) => b[1] - a[1]); };
  const pct = (n: number, of: number) => `${Math.round((n / of) * 100)}%`;
  const block = (title: string, rs: typeof rows) => rs.length ? [`*${title}* (${rs.length} answered)`, ...tally(rs).map(([p, n]) => `• ${PAIN_LABEL[p]}: ${n} (${pct(n, rs.length)})`)] : [];
  const orders = rows.filter((r) => isOrderBased(r.search_query, r.category)), shops = rows.filter((r) => !isOrderBased(r.search_query, r.category));
  const groups = new Map<string, typeof rows>();
  for (const r of rows) { const g = fitGroup(r.search_query, r.category); groups.set(g, [...(groups.get(g) ?? []), r]); }
  const byGroup = [...groups].filter(([, rs]) => rs.length >= 2).sort((a, b) => b[1].length - a[1].length).slice(0, 8)
    .map(([g, rs]) => { const [top] = tally(rs); return top ? `• ${g}: ${PAIN_LABEL[top[0]]} (${top[1]} of ${rs.length})` : ''; }).filter(Boolean);
  return [`🎯 *Which pain leads picked* (${rows.length} answered)`, '', ...block('Shops', shops), ...(shops.length && orders.length ? [''] : []), ...block('Order-based work', orders),
    ...(byGroup.length ? ['', '*Top pain by kind of business* (2+ answers)', ...byGroup] : []), '', '_A lead who picked two counts for both._'].join('\n');
}

export const COMMAND_HINT = 'I did not understand that. Try: REPLY 4 1 · REPLY Jady 1 · Jady replied · BOT Jady · STOP 4 · NOWA 4 · SENT BATCH. You can use the shop name or the number next to it in today\'s drop.';

export const ACENOOK_HELP_TEXT = [
  '*Acenook outreach commands*',
  'DROP: today\'s list in two parts, so you never message everyone at once: before 2 PM you get part 1, after 2 PM part 2 (the same list if you ask twice). DROP 1 · DROP 2 · DROP ALL for a part by hand',
  'SENT BATCH: mark the ones you OPENED today as sent (the rest go back in the queue) · SENT ALL · SENT 3 7',
  'REPLY 3 1 · REPLY 3 2 · REPLY 3 yes · REPLY 3 who · REPLY 3 how · REPLY 3 price · REPLY 3 no: they answered; I give you the message to send (the price, the delivery, how to order) and mark them replied',
  'ORDERED 3: they ordered (counted in the stats, no more follow-ups)',
  'BOT 3: an auto-reply bot answered · STOP 5: never message them again · NOWA 7: not on WhatsApp',
  'You can type the shop NAME instead of the number: REPLY Jady 1 · Jady ordered · BOT Jady',
  'OUTREACH RUN: search now · OUTREACH STATS: the funnel and which searches work · JOURNEY: your numbers so far',
].join('\n');

export const HELP_TEXT = [
  '*Outreach commands*',
  'DROP: today\'s list in two parts, so you never message everyone at once: before 2 PM you get part 1, after 2 PM part 2 (the same list if you ask twice). DROP 1 · DROP 2 · DROP ALL for a part by hand',
  'SENT BATCH: mark the ones you OPENED today as sent (the rest go back in the queue)',
  'SENT ALL · SENT 3 7 · SENT k7m2p9xa',
  'REPLY 3 1 · REPLY 3 2 · REPLY 3 yes · REPLY 3 who · REPLY 3 how · REPLY 3 price · REPLY 3 no: they answered; I give you the next message to send (and mark them replied). Send just REPLY 3 to see the choices',
  'BOT 3: their auto-reply bot answered, no person to reach: stop for good, and I count how many shops have one',
  'Instead of the number you can type the shop name: REPLY Jady 1 · Jady replied · BOT Jady · STOP Jady (the number only works on the day of the drop; a name works any time)',
  'UNSENT 3 (or the shop name): I counted a shop as sent because you opened its link, but you did not send it: put it back in the queue',
  'REPLIED 3: they answered, stop follow-ups (use REPLY 3 1 instead when you want me to bring them back once if they never ask for the link)',
  'STOP 5 (and why, if you like): they asked not to be messaged, never again',
  'NOWA 7: not on WhatsApp',
  'OUTREACH RUN: search now (one search, a few cents, then your list is ready)',
  'OUTREACH STATS: the funnel, and which searches work best',
  'PAINS: which trouble leads picked when they answered 1, 2 or 3, for shops and for order-based work',
  'FIT: which kinds of shop actually use it (logged, steady on 3+ days, paying), so you aim at the right shops',
  'JOURNEY: Road to 1,000 (day count, new shops, where they came from) with a draft daily post and weekly recap',
].join('\n');

export interface Ambiguous { query: string; options: Lead[] }
async function resolve(repo: OutreachRepo, targets: string[]): Promise<{ leads: Lead[]; missing: string[]; ambiguous: Ambiguous[] }> {
  const day = await repo.latestDropDay();
  const leads: Lead[] = [], missing: string[] = [], ambiguous: Ambiguous[] = [];
  let messaged: Lead[] | null = null;
  const add = (l: Lead) => { if (!leads.some((x) => x.id === l.id)) leads.push(l); };
  for (const t of targets) {
    if (/^\d{1,3}$/.test(t)) { const l = day ? await repo.byDropNo(day, Number(t)) : null; if (l) add(l); else missing.push(t); continue; }
    const q = t.startsWith('n:') ? t.slice(2) : t;
    if (CODE.test(q)) { const l = await repo.byCode(q); if (l) { add(l); continue; } }                    // a lead's own 8-character code
    messaged ??= await repo.messagedLeads();                                                            // otherwise it is a shop name
    const m = matchByName(messaged, q);
    if (m.one) add(m.one); else if (m.many.length) ambiguous.push({ query: q, options: m.many }); else missing.push(t.startsWith('n:') ? `the shop "${q}"` : t);
  }
  return { leads, missing, ambiguous };
}
const nothing = (m: string[]) => (m.length ? ` I could not find: ${m.join(', ')}.${m.some((x) => x.startsWith('the shop')) ? ' (I look among the shops you have been sent or messaged.)' : ''}` : '');
const which = (a: Ambiguous[]) => a.map((x) => `"${x.query}" matches ${x.options.length} shops, so I changed nothing for it:\n${x.options.slice(0, 5).map((l) => `• ${displayName(l.business_name)}${cleanArea(l.city_area) ? ` · ${cleanArea(l.city_area)}` : ''} · phone ends ${l.phone_e164.slice(-4)} · code ${l.code}`).join('\n')}\nUse the code instead, for example: REPLIED ${x.options[0]!.code}`).join('\n');

/** Run one operator command. Returns the reply text. */
export async function runOperatorCommand(cmd: OperatorCommand, repo: OutreachRepo, cfg: OutreachConfig, now: Date = new Date(), ctx: { startSearch?: () => Promise<string>; env?: Record<string, string | undefined> } = {}): Promise<string> {
  if (cmd.t === 'drop') return (await buildDrop(repo, cfg, now, cmd.part === '1' ? 'am' : cmd.part === '2' ? 'pm' : cmd.part === 'all' ? 'all' : dropPartFor(now))).text;
  if (cmd.t === 'ordered' && cfg.campaign !== 'acenook') return 'ORDERED is for the Acenook number. For Unbarmore, a signup is counted automatically.';
  if (cmd.t === 'help') return cfg.campaign === 'acenook' ? ACENOOK_HELP_TEXT : HELP_TEXT;
  if (cmd.t === 'pains') return cfg.campaign === 'acenook' ? 'PAINS is about Unbarmore leads. Send it from the Unbarmore number.' : painsText((await repo.painRows?.()) ?? []);
  if (cmd.t === 'fit') return cfg.campaign === 'acenook' ? 'FIT is about Unbarmore shops. Send it from the Unbarmore number. For Acenook, send JOURNEY or OUTREACH STATS.' : fitReply();
  if (cmd.t === 'journey') return journeyReply(repo, cfg, now, ctx.env);
  if (cmd.t === 'run') return ctx.startSearch ? ctx.startSearch() : 'Searching is not available here.';
  if (cmd.t === 'stats') {
    const done = await repo.lastRunByQuery();
    const queries = [...done.keys()].slice(0, 12);
    const act = cfg.campaign === 'acenook' ? undefined : summariseActivation(await repo.convertedWithFirstEntry().catch(() => []), now);
    return statsText(await repo.funnel(), await repo.shopCount(), queries.length ? await repo.searchStats(queries) : [], { done: cfg.targets.filter((t) => done.has(t)).length, total: cfg.targets.length, cooldownDays: cfg.searchCooldownDays }, act, cfg.campaign);
  }

  if (cmd.t === 'sent') {
    let leads: Lead[]; let missing: string[] = []; let left = 0; let unclear = '';
    if (cmd.mode === 'targets') { const r = await resolve(repo, cmd.targets); leads = r.leads; missing = r.missing; unclear = which(r.ambiguous); }
    else {
      const day = await repo.latestDropDay();
      const dropped = day ? await repo.todaysDrop(day) : [];
      leads = cmd.mode === 'all' ? dropped : dropped.filter((l) => l.last_opened_at && watDateKey(new Date(l.last_opened_at)) >= (l.dropped_on ?? day!));
      left = dropped.length - leads.length;
    }
    let marked = await repo.clearNudge(leads.filter((l) => l.status === 'replied').map((l) => l.id));      // an answered lead's check-in was sent: it will not come back
    for (const step of [1, 2, 3] as const) {
      const ids = leads.filter((l) => l.status !== 'replied' && stepFor(l) === step).map((l) => l.id);
      marked += await repo.markSent(ids, step, now.toISOString(), step < LAST_STEP ? dueMorning(now, 2) : null);
    }
    return `✅ Marked ${marked} as sent.${left ? ` ${left} you did not open stay in the queue for tomorrow (use SENT ALL if you sent them without opening the link).` : ''}${nothing(missing)}${unclear ? `\n${unclear}` : ''}`;
  }

  if (cmd.t === 'reply') {
    let { leads: found, missing: gone, ambiguous } = await resolve(repo, [cmd.target]);
    // "REPLY 31 Woman Elegante 1 2": the number AND a name. If they are not the same shop (a shop name can start with a number), the name decides, never a guess.
    if (cmd.nameCheck && (!found[0] || !matchByName([found[0]], cmd.nameCheck).one)) {
      const byName = await resolve(repo, [`n:${[cmd.target, cmd.nameCheck].join(' ')}`]);
      const alone = byName.leads[0] ? byName : await resolve(repo, [`n:${cmd.nameCheck}`]);
      if (!alone.leads[0]) return alone.ambiguous.length ? which(alone.ambiguous) : `Number ${cmd.target} is ${found[0] ? `*${displayName(found[0].business_name)}*` : 'not in your latest drop'}, and I could not find a shop called "${cmd.nameCheck}". Nothing was changed. Send *REPLY ${cmd.target} ${cmd.key ?? ''}*, or the name alone: *REPLY ${cmd.nameCheck} ${cmd.key ?? ''}*.`;
      ({ leads: found, missing: gone, ambiguous } = alone);
    }
    const lead = found[0];
    if (!lead) return ambiguous.length ? which(ambiguous) : `I could not find ${cmd.target.startsWith('n:') ? `the shop "${cmd.target.slice(2)}"` : cmd.target}. (I look among the shops you have been sent or messaged.)`;
    const who = `${displayName(lead.business_name)}${cleanArea(lead.city_area) ? ` · ${cleanArea(lead.city_area)}` : ''}`;
    if (!cmd.key) return [`*${who}*: what did they say?`, ...REPLY_MENU.map((m) => m.replace('REPLY 3', `REPLY ${cmd.target}`))].join('\n');
    if (lead.status === 'opted_out') return `🛑 ${who} asked not to be messaged. Do not send them anything.`;
    if (lead.status === 'no_whatsapp') return `📵 ${who} is marked as not on WhatsApp.`;
    await repo.ensureSent([lead.id], now.toISOString());          // an answer means the first message was sent, even if SENT BATCH was forgotten
    await repo.setPain?.(lead.id, painsFor(cmd.key, lead), now.toISOString()).catch(() => undefined);   // what they picked, by meaning (PAINS)
    const text = replyFor(cfg, cmd.key, lead);
    const nudgeAt = cmd.key !== 'nudge' && NUDGE_AFTER.has(cmd.key) ? dueMorning(now, NUDGE_DAYS) : null;
    const note = cmd.key === 'no' ? (await repo.setStatus([lead.id], 'opted_out', { opt_out_reason: 'not interested' }), 'Marked as opted out: they will never be messaged again.')
      : lead.status === 'converted' ? (cfg.campaign === 'acenook' ? 'They already ordered.' : 'They are already a Unbarmore shop.')
      : cmd.key === 'nudge' ? (await repo.setStatus([lead.id], 'replied'), 'Check-in recorded: it will not come back.')
      : nudgeAt ? (await repo.setStatus([lead.id], 'replied', { next_followup_at: nudgeAt }), `Marked as replied. If they do not ask for the link, one gentle check-in comes back in your drop in ${NUDGE_DAYS} days.`)
      : (await repo.setStatus([lead.id], 'replied'), 'Marked as replied: no more follow-ups.');
    return [`*${who}*`, '', text, '', `Tap to open their chat with this typed:`, tapLink(lead, cmd.key, text, cfg.linkBase), '', note, nothing(gone)].filter((x, i, a) => x !== '' || a[i - 1] !== '').join('\n').trim();
  }

  const { leads, missing, ambiguous } = await resolve(repo, cmd.targets);
  const ids = leads.map((l) => l.id);
  const unclear = ambiguous.length ? `\n${which(ambiguous)}` : '';
  if (!ids.length) return `Nothing changed.${nothing(missing)}${unclear}`;
  const names = leads.slice(0, 3).map((l) => displayName(l.business_name)).join(', ');
  if (cmd.t === 'replied' || cmd.t === 'stop' || cmd.t === 'bot' || cmd.t === 'ordered') await repo.ensureSent(ids, now.toISOString());      // they answered, asked to stop or ordered: they were certainly messaged
  if (cmd.t === 'replied') { const n = await repo.setStatus(ids, 'replied'); return `💬 ${n} marked as replied (${names}). No more follow-ups for them.${nothing(missing)}${unclear}`; }
  if (cmd.t === 'nowa') { const n = await repo.setStatus(ids, 'no_whatsapp', { is_whatsapp_valid: false }); return `📵 ${n} marked as not on WhatsApp (${names}).${nothing(missing)}${unclear}`; }
  if (cmd.t === 'unsent') {
    const back = leads.filter((l) => ['queued', 'active'].includes(l.status) && l.sequence_step >= 1), stuck = leads.filter((l) => !back.includes(l));
    for (const l of back) await repo.restoreUnsent(l, now.toISOString());
    return `${back.length ? `↩️ ${back.length} put back (${back.slice(0, 3).map((l) => displayName(l.business_name)).join(', ')}): they will come in a later drop.` : 'Nothing was put back.'}${stuck.length ? ` ${stuck.map((l) => displayName(l.business_name)).join(', ')}: not counted as sent (or already answered), so nothing to undo.` : ''}${nothing(missing)}${unclear}`;
  }
  if (cmd.t === 'ordered') {
    const n = await repo.setStatus(ids, 'converted', { converted_at: now.toISOString() });
    return `🛒 ${n} marked as ordered (${names}). No more follow-ups for them.${nothing(missing)}${unclear}`;
  }
  if (cmd.t === 'bot') { const n = await repo.setStatus(ids, 'opted_out', { opt_out_reason: 'auto-reply bot' }); return `🤖 ${n} marked as auto-reply bot (${names}): no person to reach, so no more messages. They are counted in OUTREACH STATS.${nothing(missing)}${unclear}`; }
  const n = await repo.setStatus(ids, 'opted_out', { opt_out_reason: cmd.reason || 'asked to stop' });
  return `🛑 ${n} opted out (${names}). They will never be messaged again, even if the number is found again.${nothing(missing)}${unclear}`;
}
