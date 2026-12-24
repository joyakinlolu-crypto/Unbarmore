import { db, type Actor } from '../db/supabase.js';
import { alertAdmin } from '../lib/alerts.js';
import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { addDaysYmd, agoText, laterDayIn, customerKey, describeInquiry, firstFollowUpOn, isDue, isFinished, labelOf, matchesName, MAX_OPEN, nextAfterNudge, nudgeText, previewOf, safeSuggestedReply, sameCustomer, type OpenInquiry } from '../lib/inquiry.js';
import { ngn, watDateKey } from '../lib/money.js';
import { normalisePhone, waLink } from '../lib/waLink.js';
import { reply, type Reply } from '../services/whatsapp.js';

const NOT_READY = 'This part needs a quick update on my side. The team has been told. Please try again in a little while.';
const missingTable = (e: { code?: string; message?: string } | null | undefined) => !!e && (e.code === '42P01' || e.code === 'PGRST205' || /does not exist|Could not find the table/i.test(e.message ?? ''));

/** What the brain hands over for RECORD_INQUIRY. */
export interface InquiryInput { customer_name?: string; customer_phone?: string; item?: string; quoted_ngn?: number; note?: string; follow_up_on?: string; customer_message?: string; suggested_reply?: string }

let client: Redis | undefined;
const redis = () => (client ??= new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, commandTimeout: 3000 }));
/** The inquiry the bot just asked "who is this?" about: for 30 minutes a name, a number or a shared contact goes to it. */
export const NAMING_KEY = (phone: string) => `inqname:${phone}`;
const NAMING_TTL_S = 30 * 60;

const rowOf = (r: Record<string, unknown>): OpenInquiry => ({
  id: String(r.id), customer_name: (r.customer_name as string | null) ?? null, snippet: (r.snippet as string | null) ?? null, customer_phone: (r.customer_phone as string | null) ?? null, item: String(r.item),
  quoted_ngn: r.quoted_ngn === null || r.quoted_ngn === undefined ? null : Number(r.quoted_ngn), created_at: String(r.created_at),
  next_follow_up_on: (r.next_follow_up_on as string | null) ?? null, nudges_sent: Number(r.nudges_sent ?? 0),
});

/**
 * Someone asked and the owner told us (or forwarded what they wrote). Saved as open, with the first follow-up day. A NAME IS NEVER REQUIRED: if the owner does
 * not know who it is, the inquiry is kept as "Someone" with what they asked, and the bot asks once, gently, who it is. `forwarded` adds a reply the owner can send.
 */
export async function recordInquiry(actor: Actor, input: InquiryInput, source: 'text' | 'voice', opts: { forwarded?: boolean; snippet?: string | null } = {}): Promise<Reply> {
  const name = (input.customer_name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || null;
  const snippet = previewOf(opts.snippet ?? input.customer_message ?? '', 300) || null;
  const item = ((input.item ?? '').replace(/\s+/g, ' ').trim() || previewOf(snippet, 80)).slice(0, 120);
  if (item.length < 2) {
    return reply(actor.phone).text('Tell me what they asked about, like: _Chinedu asked for 3 bags of rice, I told him 30k each_. (A name is optional.)');
  }
  const today = watDateKey();
  const { count, error: ce } = await db.from('inquiries').select('id', { count: 'exact', head: true }).eq('business_id', actor.business.id).eq('status', 'open');
  if (ce) { if (missingTable(ce)) { void alertAdmin('system', 'Inquiry notebook used but migration 036 is not applied', `${actor.business.name}`, { key: 'inq-036', cooldownS: 86_400 }); return reply(actor.phone).text(NOT_READY); } throw new Error(`[inquiry] ${ce.message}`); }
  if ((count ?? 0) >= MAX_OPEN) return reply(actor.phone).text(`You already have ${MAX_OPEN} people waiting on a price. Close some first: say *INQUIRIES* to see them, then *DROP name* or *WON name*.`);
  const quoted = typeof input.quoted_ngn === 'number' && input.quoted_ngn >= 0 && input.quoted_ngn < 1e9 ? Math.round(input.quoted_ngn) : null;
  const phone = input.customer_phone ? normalisePhone(input.customer_phone) : null;
  // A day named in the customer's own words ("we resume Jan 4") beats the usual two days: a reminder before they are back is wasted.
  const named = input.follow_up_on ? null : laterDayIn(snippet, today);
  const when = firstFollowUpOn(today, input.follow_up_on ?? named);
  const itemFromTheirWords = !!opts.forwarded && !(input.item ?? '').trim();
  const ins = await db.from('inquiries').insert({
    business_id: actor.business.id, customer_name: name, customer_key: name ? customerKey(name) : null, customer_phone: phone, item, quoted_ngn: quoted,
    note: (input.note ?? '').trim().slice(0, 160) || null, snippet, forwarded: !!opts.forwarded, source, next_follow_up_on: when,
  }).select('id').single();
  if (ins.error) { if (missingTable(ins.error)) return reply(actor.phone).text(NOT_READY); throw new Error(`[inquiry] ${ins.error.message}`); }
  const id = String(ins.data.id);
  const dayWord = new Date(`${when}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' });
  // A forwarded message is the customer's words, not always what they want ("Office has closed, we resume Jan 4"): show it as their message, not as the item.
  const lines = [
    itemFromTheirWords ? `📝 *Saved* their message: “${previewOf(snippet, 120)}”` : `📝 *Saved:* ${name ?? 'someone'} asked about ${describeInquiry({ item, quoted_ngn: quoted })}.`,
    named && when === named ? `I will remind you to follow up on *${dayWord}*, the day in their message.` : `I will remind you to follow up on *${dayWord}*.`,
  ];
  if (opts.forwarded) lines.push('', '💬 *You can reply with:*', `“${safeSuggestedReply(input.suggested_reply, snippet, quoted)}”`);
  if (!name) {
    await redis().set(NAMING_KEY(actor.phone), id, 'EX', NAMING_TTL_S).catch(() => undefined);
    lines.push('', itemFromTheirWords
      ? '👤 *Who is this, and what did they want?* Optional. Send their name or number, or tell me, like: _They asked about honey_.'
      : '👤 Who is this? *Optional.* Send their name or number, or share their contact. I will keep it with what they asked.');
  } else if (!opts.forwarded) lines.push('If they buy, just record the sale and I will close this for you.');
  return reply(actor.phone).text(...lines).button(`INQX:${id}`, '🗑️ Remove');
}

/** After the "All saved" summary: for 30 minutes, "he wants 3 rooms" is added to that enquiry as a note. */
export const MORE_KEY = (phone: string) => `inqmore:${phone}`;
export const waitingForMoreNow = async (phone: string): Promise<string | null> => redis().get(MORE_KEY(phone)).catch(() => null);
type InqFacts = { customer_name: string | null; customer_phone: string | null; item: string; snippet: string | null; forwarded: boolean | null; next_follow_up_on: string | null };
const dayWordOf = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' });
/** Do we know what they asked about? A forwarded message saved as its own words is not that yet. */
const knowsWhat = (r: InqFacts) => !(r.forwarded && r.snippet && r.item === previewOf(r.snippet, 80).slice(0, 120)) && !(r.forwarded && r.snippet && r.item === r.snippet);
/** Name AND what they asked are both in: the one closing summary (approved wording). Opens the 30-minute "anything else?" window. */
async function allSaved(actor: Actor, id: string, r: InqFacts): Promise<Reply> {
  await redis().set(MORE_KEY(actor.phone), id, 'EX', NAMING_TTL_S).catch(() => undefined);
  return reply(actor.phone).text(
    `✅ *All saved.* ${r.customer_name} asked about ${r.item}.`,
    ...(r.next_follow_up_on ? [`📅 I will remind you on *${dayWordOf(r.next_follow_up_on)}*${r.customer_phone ? ', with a tap-to-send link' : ''}.`] : []),
    'Anything else about them? Just send it. If not, you are done.',
  ).button(`INQX:${id}`, '🗑️ Remove');
}
const FACTS = 'customer_name, customer_phone, item, snippet, forwarded, next_follow_up_on';

/** A name and/or number now arrives for the inquiry the bot asked about (typed, or a shared contact). Only an inquiry with no name yet. */
export async function nameInquiry(actor: Actor, id: string, who: { name?: string | null; phone?: string | null }): Promise<Reply> {
  const name = (who.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || null;
  const phone = who.phone ? normalisePhone(who.phone) : null;
  if (!name && !phone) return reply(actor.phone).text('I could not read a name or a number there. Send the name, or share their contact.');
  const patch: Record<string, unknown> = {};
  if (name) { patch.customer_name = name; patch.customer_key = customerKey(name); }
  if (phone) patch.customer_phone = phone;
  const { data, error } = await db.from('inquiries').update(patch).eq('id', id).eq('business_id', actor.business.id).eq('status', 'open').select(FACTS).maybeSingle();
  if (error) return reply(actor.phone).text(missingTable(error) ? NOT_READY : 'I could not save that. Please try again.');
  if (!data) { await redis().del(NAMING_KEY(actor.phone)).catch(() => undefined); return reply(actor.phone).text('That one is already closed.'); }
  const facts = { ...(data as InqFacts), ...(name ? { customer_name: name } : {}), ...(phone ? { customer_phone: phone } : {}) };
  if (facts.customer_name && knowsWhat(facts)) { await redis().del(NAMING_KEY(actor.phone)).catch(() => undefined); return allSaved(actor, id, facts); }
  if (facts.customer_name && !knowsWhat(facts)) {
    // named, but what they want is still only their forwarded words: keep listening for "They asked about …"
    await redis().set(NAMING_KEY(actor.phone), id, 'EX', NAMING_TTL_S).catch(() => undefined);
    return reply(actor.phone).text(`👤 Got it: *${facts.customer_name}*${phone ? ` (…${phone.slice(-4)})` : ''}.`, 'What did they want? Tell me, like: _They asked about honey_. Optional.');
  }
  await redis().del(NAMING_KEY(actor.phone)).catch(() => undefined);
  const data2 = data as InqFacts;
  return reply(actor.phone).text(`👤 Got it${name ? `: *${name}*` : ''}${phone ? ` (…${phone.slice(-4)})` : ''}, kept with what they asked about: ${data2.item}.`, phone ? 'The follow-up will come with a tap-to-send link.' : 'If you get their number later, send it and I will add it.');
}

/** "They asked about …" right after an inquiry was saved: what they asked about (and a name, if one leads it) goes on THAT inquiry. */
export async function describeAwaitingInquiry(actor: Actor, id: string, said: { name: string | null; item: string }): Promise<Reply> {
  const patch: Record<string, unknown> = { item: said.item };
  if (said.name) { patch.customer_name = said.name.slice(0, 60); patch.customer_key = customerKey(said.name); }
  const { data, error } = await db.from('inquiries').update(patch).eq('id', id).eq('business_id', actor.business.id).eq('status', 'open').select(FACTS).maybeSingle();
  if (error) return reply(actor.phone).text(missingTable(error) ? NOT_READY : 'I could not save that. Please try again.');
  if (!data) { await redis().del(NAMING_KEY(actor.phone)).catch(() => undefined); return reply(actor.phone).text('That one is already closed.'); }
  const row = data as { customer_name: string | null; next_follow_up_on: string | null };
  const who = said.name ?? row.customer_name;
  const day = row.next_follow_up_on ? new Date(`${row.next_follow_up_on}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' }) : null;
  const lines = [`📝 Got it: ${who ?? 'they'} asked about *${said.item}*.`, ...(day ? [`I will remind you to follow up on *${day}*.`] : [])];
  if (who) { await redis().del(NAMING_KEY(actor.phone)).catch(() => undefined); return allSaved(actor, id, { ...(data as InqFacts), customer_name: who, item: said.item }); }
  else lines.push('', '👤 Who is this? *Optional.* Send their name or number, or share their contact.');
  return reply(actor.phone).text(...lines).button(`INQX:${id}`, '🗑️ Remove');
}

/** "Anything else about them?": what they sent is added to that enquiry's note (kept short). The window stays open for more. */
export async function addInquiryNote(actor: Actor, id: string, text: string): Promise<Reply> {
  const add = text.replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '');
  const { data: cur } = await db.from('inquiries').select('note, customer_name').eq('id', id).eq('business_id', actor.business.id).eq('status', 'open').maybeSingle();
  if (!cur) { await redis().del(MORE_KEY(actor.phone)).catch(() => undefined); return reply(actor.phone).text('That one is already closed.'); }
  const row = cur as { note: string | null; customer_name: string | null };
  const note = [row.note, add].filter(Boolean).join('; ').slice(-300);
  const { error } = await db.from('inquiries').update({ note }).eq('id', id).eq('business_id', actor.business.id).eq('status', 'open');
  if (error) return reply(actor.phone).text('I could not save that. Please try again.');
  return reply(actor.phone).text(`📝 Added to ${row.customer_name ?? 'their'} enquiry: _${add}_.`, 'Anything else? Just send it. If not, you are done.');
}

/** The inquiry the bot is waiting to hear a name for (set a moment ago), or the newest open one without a name from the last 24 hours. */
export async function inquiryAwaitingName(actor: Actor): Promise<string | null> {
  try {
    const keyed = await redis().get(NAMING_KEY(actor.phone));
    if (keyed) return keyed;
    const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
    const { data } = await db.from('inquiries').select('id').eq('business_id', actor.business.id).eq('status', 'open').is('customer_name', null).gte('created_at', since).order('created_at', { ascending: false }).limit(1);
    return ((data ?? [])[0] as { id?: string } | undefined)?.id ?? null;
  } catch { return null; }
}

/** The only word it is allowed to be waiting for a name is the 30 minutes after the question (the 24-hour fallback is for a shared contact only). */
export const waitingForNameNow = async (phone: string): Promise<string | null> => redis().get(NAMING_KEY(phone)).catch(() => null);

/** The owner removed one by button. Only their own. */
export async function removeInquiry(actor: Actor, id: string | undefined): Promise<Reply> {
  if (!id) return reply(actor.phone).text('Thanks! I could not match that.');
  const { data, error } = await db.from('inquiries').update({ status: 'lost', closed_at: new Date().toISOString() }).eq('id', id).eq('business_id', actor.business.id).eq('status', 'open').select('customer_name').maybeSingle();
  if (error) return reply(actor.phone).text(missingTable(error) ? NOT_READY : 'I could not remove that. Please try again.');
  return reply(actor.phone).text(data ? `🗑️ Removed: ${data.customer_name ?? 'that person'}.` : 'That one is already closed.');
}

export async function openInquiries(businessId: string, limit = 12): Promise<OpenInquiry[]> {
  const { data, error } = await db.from('inquiries').select('id, customer_name, customer_phone, item, quoted_ngn, created_at, next_follow_up_on, nudges_sent')
    .eq('business_id', businessId).eq('status', 'open').order('created_at', { ascending: false }).limit(limit);
  if (error) return [];
  return ((data ?? []) as Record<string, unknown>[]).map(rowOf);
}

/** INQUIRIES: everything still open, newest first, each with its tap-to-send link, and what inquiries have been worth lately. */
export async function inquiriesReply(actor: Actor, business: string = actor.business.name): Promise<Reply> {
  const list = await openInquiries(actor.business.id, 10);
  const today = watDateKey();
  const stats = await inquiryWeek(actor.business.id, addDaysYmd(today, -7), today).catch(() => null);
  const head = stats && stats.opened > 0 ? [`📈 *Last 7 days:* ${stats.opened} ${stats.opened === 1 ? 'person' : 'people'} asked your price, ${stats.won} bought${stats.wonNgn ? ` (${ngn(stats.wonNgn)})` : ''}${stats.lost ? `, ${stats.lost} got no answer${stats.lostQuotedNgn ? ` (about ${ngn(stats.lostQuotedNgn)})` : ''}` : ''}.`, ''] : [];
  if (!list.length) return reply(actor.phone).text(...head, '🙋 *Nobody is waiting on a price from you.*', 'When someone asks your price and does not buy, tell me: _Chinedu asked for 3 bags of rice, I told him 30k each_. I will remind you to follow up.');
  const lines = list.map((i) => {
    const link = waLink(i.customer_phone, nudgeText({ customer: i.customer_name, item: i.item, quotedNgn: i.quoted_ngn, nudge: i.nudges_sent >= 1 ? 2 : 1, business }));
    return `• *${labelOf(i)}*: ${describeInquiry(i)}, ${agoText(i.created_at, today)}${link ? `\n   👉 ${link}` : i.customer_name ? '' : `\n   _No name or number yet. Open that chat and send:_ "${nudgeText({ customer: null, item: i.item, quotedNgn: i.quoted_ngn, nudge: i.nudges_sent >= 1 ? 2 : 1, business })}"`}`;
  });
  return reply(actor.phone).text(...head, `🙋 *People who asked but have not bought (${list.length})*`, ...lines, '', 'When they buy, record the sale and I close it. Not interested? Say *DROP name*. Bought? Say *WON name*.');
}

/** WON name / DROP name. null when nobody open matches, so the message carries on as before. */
export async function closeByName(actor: Actor, typed: string, outcome: 'won' | 'lost'): Promise<Reply | null> {
  const list = await openInquiries(actor.business.id, 100);
  const hit = list.filter((i) => matchesName(i.customer_name, typed));
  if (!hit.length) return null;
  const { error } = await db.from('inquiries').update({ status: outcome, closed_at: new Date().toISOString() }).in('id', hit.map((i) => i.id)).eq('business_id', actor.business.id).eq('status', 'open');
  if (error) return reply(actor.phone).text('I could not update that. Please try again.');
  return reply(actor.phone).text(outcome === 'won' ? `🎯 ${hit.map((i) => labelOf(i)).join(', ')}: marked as a sale. Well done!` : `👍 ${hit.map((i) => labelOf(i)).join(', ')}: closed.`);
}

/** A sale was confirmed: any open inquiry from the same person becomes won. Returns the names closed (for one line in the confirmation). Never throws. */
export async function winInquiriesFor(businessId: string, sales: { name: string; amount: number }[]): Promise<string[]> {
  try {
    const named = sales.filter((s) => s.name && s.name.trim());
    if (!named.length) return [];
    const list = await openInquiries(businessId, 100);
    const won: string[] = [];
    for (const i of list) {
      const s = i.customer_name ? named.find((x) => sameCustomer(i.customer_name!, x.name)) : undefined;      // an inquiry with no name is never closed by a guess
      if (!s) continue;
      const { error } = await db.from('inquiries').update({ status: 'won', closed_at: new Date().toISOString(), won_ngn: Math.round(s.amount) }).eq('id', i.id).eq('business_id', businessId).eq('status', 'open');
      if (!error) won.push(i.customer_name!);
    }
    return won;
  } catch { return []; }
}

export interface InquiryDue extends OpenInquiry { nudge: 1 | 2; link: string | null; text: string }

/** For the morning note: the inquiries due today (at most 3, oldest first). Inquiries that have had both nudges and gone silent are closed here as "no answer". Read-mostly; never throws. */
export async function dueInquiries(biz: { id: string; name: string }, today = watDateKey()): Promise<InquiryDue[]> {
  try {
    const { data, error } = await db.from('inquiries').select('id, customer_name, customer_phone, item, quoted_ngn, created_at, next_follow_up_on, nudges_sent')
      .eq('business_id', biz.id).eq('status', 'open').lte('next_follow_up_on', today).order('created_at', { ascending: true }).limit(20);
    if (error) return [];
    const rows = ((data ?? []) as Record<string, unknown>[]).map(rowOf).filter((i) => isDue(i, today));
    const finished = rows.filter(isFinished);
    if (finished.length) await db.from('inquiries').update({ status: 'lost', closed_at: new Date().toISOString() }).in('id', finished.map((i) => i.id)).eq('business_id', biz.id).eq('status', 'open');
    return rows.filter((i) => !isFinished(i)).slice(0, 3).map((i): InquiryDue => {
      const nudge = i.nudges_sent >= 1 ? 2 : 1;
      const text = nudgeText({ customer: i.customer_name, item: i.item, quotedNgn: i.quoted_ngn, nudge, business: biz.name });
      return { ...i, nudge, text, link: waLink(i.customer_phone, text) };
    });
  } catch { return []; }
}

/** After the morning note went out: count the nudge and schedule the next step. */
export async function markInquiriesNudged(ids: string[], today = watDateKey()): Promise<void> {
  for (const id of ids) {
    try {
      const { data } = await db.from('inquiries').select('nudges_sent').eq('id', id).maybeSingle();
      const n = Number(data?.nudges_sent ?? 0) + 1;
      await db.from('inquiries').update({ nudges_sent: n, next_follow_up_on: nextAfterNudge(today, n) }).eq('id', id).eq('status', 'open');
    } catch { /* the next morning simply shows it again */ }
  }
}

export interface InquiryWeek { opened: number; won: number; wonNgn: number; lost: number; lostQuotedNgn: number }
/** Inquiries opened in [fromYmd, toYmd) and how they ended so far. For the Monday line and INQUIRIES. */
export async function inquiryWeek(businessId: string, fromYmd: string, toYmd: string): Promise<InquiryWeek> {
  const { data } = await db.from('inquiries').select('status, quoted_ngn, won_ngn').eq('business_id', businessId).gte('created_at', `${fromYmd}T00:00:00Z`).lt('created_at', `${toYmd}T00:00:00Z`).limit(500);
  const rows = (data ?? []) as { status: string; quoted_ngn: string | null; won_ngn: string | null }[];
  const won = rows.filter((r) => r.status === 'won'), lost = rows.filter((r) => r.status === 'lost');
  return { opened: rows.length, won: won.length, wonNgn: won.reduce((t, r) => t + Number(r.won_ngn ?? 0), 0), lost: lost.length, lostQuotedNgn: lost.reduce((t, r) => t + Number(r.quoted_ngn ?? 0), 0) };
}
