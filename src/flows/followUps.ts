import { randomInt } from 'node:crypto';
import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { db, type Actor } from '../db/supabase.js';
import { firstName, promiseLabel } from '../lib/debtReminders.js';
import { addDaysYmd, laterDayIn } from '../lib/inquiry.js';
import { ngn, watDateKey } from '../lib/money.js';
import { can, ownerOnlyReply } from '../lib/permissions.js';
import { waLink } from '../lib/waLink.js';
import { loadOutreachConfig } from '../outreach/config.js';
import { reply, type Reply } from '../services/whatsapp.js';

/**
 * Follow-ups the OWNER sends, from their own WhatsApp (V1). The bot picks who to ask and writes the message; each person gets a tap link in the morning note.
 * The link passes through our server once (/f/<token>) so the bot knows it was sent and does not suggest that person again for a while.
 * Unbarmore never messages a shop's customer itself: no template, no Meta charge, no risk to the bot's number, and the reply goes to the owner, who knows them.
 */
export const COOLDOWN_DAYS = { debt: 3, winback: 14, aftercare: 60, referral: 60 } as const;
export type FollowKind = keyof typeof COOLDOWN_DAYS;
/** Aftercare: a named customer with a number who bought 3 to 5 days ago (shown on up to three mornings until it is sent). */
export const AFTERCARE_FROM_DAYS = 3, AFTERCARE_TO_DAYS = 5;
export const QUIET_FROM_DAYS = 30, QUIET_TO_DAYS = 60;
const TOKEN_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';
const newToken = () => Array.from({ length: 10 }, () => TOKEN_CHARS[randomInt(TOKEN_CHARS.length)]).join('');
const DAY = 86_400_000;

/** A short, warm come-back message the owner sends from their own WhatsApp. Fixed words (no AI cost), the owner can change them before sending. */
export const winbackText = (customer: string, business: string): string =>
  `Hello ${firstName(customer)}, it's ${business}. We have not seen you in a while and we miss you. Is there anything you need this week? We would be happy to help.`;

/** Day 3 after a sale: thank them and check they are happy (one message, not three). Fixed words, the owner can change them before sending. */
export const aftercareText = (customer: string, item: string, business: string): string =>
  `Hello ${firstName(customer)}, it's ${business}. Thank you for buying the ${item} from us. We hope you are enjoying it! Is there anything we can do better?`;
/** Only after a happy reply: ask for a referral. */
export const referralText = (customer: string, item: string | null, business: string): string =>
  `So glad you love it, ${firstName(customer)}! If a friend needs ${item ? `${item.replace(/^(?:an?|the)\s+/i, '')}` : 'anything we sell'}, please send them to ${business}. Thank you!`;

/** Customers the owner already sent a follow-up to recently (tapped the link): not suggested again until the cool-down ends. Empty when migration 057 is not run. */
export async function recentlyFollowed(businessId: string, now = Date.now()): Promise<Record<FollowKind, Set<string>>> {
  const out: Record<FollowKind, Set<string>> = { debt: new Set(), winback: new Set(), aftercare: new Set(), referral: new Set() };
  try {
    const since = new Date(now - COOLDOWN_DAYS.aftercare * DAY).toISOString();
    const { data, error } = await db.from('follow_ups').select('customer_id, kind, tapped_at').eq('business_id', businessId).gte('tapped_at', since).limit(2000);
    if (error) return out;
    for (const r of (data ?? []) as { customer_id: string | null; kind: FollowKind; tapped_at: string }[]) {
      if (!(r.kind in COOLDOWN_DAYS)) continue;
      if (!r.customer_id) continue;
      if (now - Date.parse(r.tapped_at) < COOLDOWN_DAYS[r.kind] * DAY) out[r.kind].add(r.customer_id);
    }
  } catch { /* the note still goes out */ }
  return out;
}

/**
 * The link for one person: our short /f/<token> link when the bot's public address is set and migration 057 is run (so the send is remembered),
 * otherwise the plain WhatsApp link (still one tap, just not remembered). null when there is no phone number.
 */
export async function followUpLink(businessId: string, customerId: string | null, kind: FollowKind, phone: string | null, message: string): Promise<string | null> {
  const plain = waLink(phone, message);
  if (!plain || !phone) return null;
  const base = loadOutreachConfig().linkBase;
  if (!base || !customerId) return plain;
  try {
    const token = newToken();
    const { error } = await db.from('follow_ups').insert({ business_id: businessId, customer_id: customerId, kind, token, phone, message });
    return error ? plain : `${base.replace(/\/$/, '')}/f/${token}`;
  } catch { return plain; }
}

/** Named customers with a number who bought 3 to 5 days ago, owe nothing, and had no aftercare message in 60 days. Their latest purchase. */
export async function aftercareDue(businessId: string, skip: Set<string>, now = Date.now()): Promise<{ id: string; name: string; phone: string; item: string; days: number }[]> {
  try {
    const from = new Date(now - AFTERCARE_TO_DAYS * DAY).toISOString(), to = new Date(now - AFTERCARE_FROM_DAYS * DAY).toISOString();
    const { data, error } = await db.from('transactions').select('customer_id, description, transaction_date, customers(name, phone_number, outstanding_debt_ngn)')
      .eq('business_id', businessId).eq('status', 'confirmed').eq('tx_type', 'sale').not('customer_id', 'is', null).gte('transaction_date', from).lte('transaction_date', to)
      .order('transaction_date', { ascending: false }).limit(200);
    if (error) return [];
    const seen = new Set<string>(), out: { id: string; name: string; phone: string; item: string; days: number }[] = [];
    for (const r of (data ?? []) as unknown as { customer_id: string; description: string; transaction_date: string; customers: { name: string; phone_number: string | null; outstanding_debt_ngn: number | string } | null }[]) {
      const c = r.customers;
      if (!c || seen.has(r.customer_id) || skip.has(r.customer_id) || !c.phone_number || Number(c.outstanding_debt_ngn) > 0) continue;
      seen.add(r.customer_id);
      const item = r.description.replace(/^\s*\d+(?:\.\d+)?\s*[×x]\s*/i, '').trim().slice(0, 40) || 'item';
      out.push({ id: r.customer_id, name: c.name, phone: c.phone_number, item, days: Math.floor((now - Date.parse(r.transaction_date)) / DAY) });
    }
    return out;
  } catch { return []; }
}

/** GET /f/<token>: remember the send (first real tap only), then open the owner's WhatsApp on that customer with the message typed. null = unknown or older than 7 days. */
export async function tapFollowUp(token: string, human: boolean, now = new Date()): Promise<string | null> {
  if (!/^[a-z2-9]{10}$/.test(token)) return null;
  const { data } = await db.from('follow_ups').select('id, business_id, customer_id, kind, phone, message, created_at, tapped_at').eq('token', token).maybeSingle();
  const row = data as { id: string; business_id: string; customer_id: string | null; kind: FollowKind; phone: string; message: string; created_at: string; tapped_at: string | null } | null;
  if (!row || now.getTime() - Date.parse(row.created_at) > 7 * DAY) return null;
  if (human && !row.tapped_at) {
    await db.from('follow_ups').update({ tapped_at: now.toISOString() }).eq('id', row.id).is('tapped_at', null);
    if (row.kind === 'debt' && row.customer_id) await db.from('customers').update({ last_reminder_sent_at: now.toISOString() }).eq('id', row.customer_id).eq('business_id', row.business_id);
  }
  return waLink(row.phone, row.message);
}

// ───────────── Their answer comes back, forwarded by the owner: "I'll pay Friday", or a happy "I love it!" ─────────────

const PAY_WORDS = /\b(?:pay|paying|send|sending|transfer|balance|settle|remit|money|go pay|go send|i go)\b/i;
const LATER_WORDS = /\b(?:travel(?:l?ing)?|not around|out of town|month end|end of (?:the )?month|salary|when i get paid|next week|soon|sorry|give me (?:some )?time|bear with me|small time)\b/i;
/** A customer's message about paying LATER ("I'll pay on Friday", "I go send am next week", "I'm travelling, I will transfer when I'm back"). Not "I have sent it". Pure. */
export function isPaymentPromise(text: string, today = watDateKey()): boolean {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length < 6 || !PAY_WORDS.test(t)) return false;
  if (/\b(?:have|has|just|already) (?:sent|paid|transferred)\b|\bi (?:sent|paid|transferred)\b/i.test(t) && !laterDayIn(t, today)) return false;
  return !!laterDayIn(t, today) || LATER_WORDS.test(t) || /\b(?:will|go|gonna|going to) (?:pay|send|transfer|settle)\b/i.test(t);
}

const HAPPY = /\b(?:love|loved|loving|lovely|nice|beautiful|gorgeous|perfect|great|excellent|amazing|enjoy(?:ed|ing)?|fits? (?:well|perfectly)|it fit|sweet|weldone|well done|god bless|thank you|thanks|happy|satisfied|e (?:make|sweet)|e dey (?:sweet|fine))\b/i;
const NOT_HAPPY = /\b(?:not|no|but|problem|issue|bad|spoil(?:t|ed)?|broke|broken|tight|small|big|return|refund|change it|disappoint|complain|wrong|late|fake)\b|\?/i;
/** A customer's happy answer to the aftercare message ("I love it, thank you!", "E sweet well done"). Not a question, not a complaint, not about paying. Pure. */
export function isHappyReply(text: string): boolean {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length >= 4 && t.length <= 400 && HAPPY.test(t) && !NOT_HAPPY.test(t) && !PAY_WORDS.test(t);
}

let client: Redis | undefined;
const redis = () => (client ??= new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, commandTimeout: 3000 }));
const PROMISE_KEY = (phone: string) => `prm:${phone}`;
export const NO_DAY_REMIND_AFTER = 3;

/** A forwarded promise: ask who it is from (WhatsApp hides who wrote a forwarded message). The people the owner followed up most recently come first. */
export async function askWhoPromised(actor: Actor, said: string): Promise<Reply | null> {
  if (!can(actor, 'set_promise_date')) return null;
  const { data } = await db.from('customers').select('id, name, outstanding_debt_ngn, last_reminder_sent_at').eq('business_id', actor.business.id).gt('outstanding_debt_ngn', 0).limit(200);
  const owing = ((data ?? []) as { id: string; name: string; outstanding_debt_ngn: number | string; last_reminder_sent_at: string | null }[])
    .sort((a, b) => (b.last_reminder_sent_at ?? '').localeCompare(a.last_reminder_sent_at ?? '') || Number(b.outstanding_debt_ngn) - Number(a.outstanding_debt_ngn));
  if (!owing.length) return null;
  const day = laterDayIn(said, watDateKey());
  await redis().set(PROMISE_KEY(actor.phone), JSON.stringify({ day, said: said.slice(0, 300) }), 'EX', 2 * 3600).catch(() => undefined);
  const r = reply(actor.phone).text(
    `📅 *A customer's answer about paying.*${day ? ` They said *${promiseLabel(day)}*.` : ''}`,
    '', '*Who is it from?* Tap their name and I will keep the day with their debt.',
  );
  for (const c of owing.slice(0, 2)) r.button(`PRM:${c.id}`, `${firstName(c.name)} ${ngn(Number(c.outstanding_debt_ngn))}`.slice(0, 20));
  return r.button('PRM:other', 'Someone else');
}

/** They tapped who it is from. */
export async function promiseFrom(actor: Actor, pick: string | undefined): Promise<Reply> {
  if (!can(actor, 'set_promise_date')) return ownerOnlyReply(actor, 'set_promise_date');
  if (pick === 'other' || !pick) return reply(actor.phone).text('Tell me who, with the day, like: _Femi will pay Friday_. I will remind you that morning.');
  const raw = await redis().get(PROMISE_KEY(actor.phone)).catch(() => null);
  if (!raw) return reply(actor.phone).text('That one has expired. Forward their message again.');
  const { day } = JSON.parse(raw) as { day: string | null };
  const { data } = await db.from('customers').select('id, name, outstanding_debt_ngn').eq('id', pick).eq('business_id', actor.business.id).gt('outstanding_debt_ngn', 0).maybeSingle();
  const c = data as { id: string; name: string; outstanding_debt_ngn: number | string } | null;
  if (!c) return reply(actor.phone).text('That customer no longer owes anything, so there is nothing to change.');
  const when = day ?? addDaysYmd(watDateKey(), NO_DAY_REMIND_AFTER);
  await db.from('customers').update({ debt_due_date: when }).eq('id', c.id).eq('business_id', actor.business.id);
  await redis().del(PROMISE_KEY(actor.phone)).catch(() => undefined);
  return reply(actor.phone).text(day
    ? `✅ Noted: *${c.name}* (${ngn(Number(c.outstanding_debt_ngn))}) will pay on *${promiseLabel(when)}*. I'll remind you that morning at 7 AM.`
    : `✅ Noted for *${c.name}* (${ngn(Number(c.outstanding_debt_ngn))}). Their message has no day, so I'll remind you again on *${promiseLabel(when)}*.`);
}

const HAPPY_KEY = (phone: string) => `happy:${phone}`;
/** A forwarded happy reply: ask who it is from (the people sent an aftercare message most recently first), then hand the owner the referral ask. */
export async function askWhoIsHappy(actor: Actor): Promise<Reply | null> {
  if (!can(actor, 'customer_outreach')) return null;
  const since = new Date(Date.now() - 14 * DAY).toISOString();
  const { data, error } = await db.from('follow_ups').select('customer_id, tapped_at, customers(name)').eq('business_id', actor.business.id).eq('kind', 'aftercare').gte('tapped_at', since).order('tapped_at', { ascending: false }).limit(10);
  if (error) return null;
  const seen = new Set<string>(), who: { id: string; name: string }[] = [];
  for (const r of (data ?? []) as unknown as { customer_id: string | null; customers: { name: string } | null }[]) if (r.customer_id && r.customers && !seen.has(r.customer_id)) { seen.add(r.customer_id); who.push({ id: r.customer_id, name: r.customers.name }); }
  if (!who.length) return null;                                    // nobody was sent an aftercare message lately: not ours to guess
  await redis().set(HAPPY_KEY(actor.phone), '1', 'EX', 2 * 3600).catch(() => undefined);
  const r = reply(actor.phone).text('😊 *A happy customer!* This is the best moment to ask for a referral.', '', '*Who is it from?* Tap their name and I will write the referral message for you to send.');
  for (const c of who.slice(0, 2)) r.button(`HAP:${c.id}`, firstName(c.name).slice(0, 20));
  return r.button('HAP:other', 'Someone else');
}

/** They tapped who the happy reply is from: the referral message, with its tap link (sent from the owner's WhatsApp). */
export async function happyFrom(actor: Actor, pick: string | undefined): Promise<Reply> {
  if (!can(actor, 'customer_outreach')) return ownerOnlyReply(actor, 'customer_outreach');
  if (pick === 'other' || !pick) return reply(actor.phone).text('No problem. When a customer says they love what they bought, that is a good time to ask: "If a friend needs one, please send them to us."');
  if (!(await redis().get(HAPPY_KEY(actor.phone)).catch(() => null))) return reply(actor.phone).text('That one has expired. Forward their message again.');
  const { data } = await db.from('customers').select('id, name, phone_number').eq('id', pick).eq('business_id', actor.business.id).maybeSingle();
  const c = data as { id: string; name: string; phone_number: string | null } | null;
  if (!c) return reply(actor.phone).text('I could not find that customer.');
  const { data: last } = await db.from('transactions').select('description').eq('business_id', actor.business.id).eq('customer_id', c.id).eq('status', 'confirmed').eq('tx_type', 'sale').order('transaction_date', { ascending: false }).limit(1);
  const item = ((last ?? [])[0] as { description?: string } | undefined)?.description?.replace(/^\s*\d+(?:\.\d+)?\s*[×x]\s*/i, '').trim().slice(0, 40) || null;
  const text = referralText(c.name, item, actor.business.name);
  const link = await followUpLink(actor.business.id, c.id, 'referral', c.phone_number, text).catch(() => null);
  await redis().del(HAPPY_KEY(actor.phone)).catch(() => undefined);
  return reply(actor.phone).text(`🙌 *Ask ${firstName(c.name)} for a referral.* This is ready:`, '', `“${text}”`, '', link ? `👉 Send: ${link}` : '_(no number saved: copy it and send it in their chat)_');
}

