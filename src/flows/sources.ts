import { env } from '../config/env.js';
import { db } from '../db/supabase.js';
import { reply, type Reply } from '../services/whatsapp.js';
import { videoQueue } from '../lib/queues.js';
import { SOURCE_SUGGESTIONS, sourceLink, summariseSources } from '../lib/source.js';
import { isPromoterTag, promoterLink, promoterPaste, promoterTag } from '../lib/promoter.js';

const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '0%');

/** ADMIN: LINKS. One ready-made, tagged link per channel. */
export function linksReply(phone: string): Reply {
  const n = env.WHATSAPP_DISPLAY_NUMBER;
  return reply(phone).text(
    '🔗 *Your tagged links.* Use a different one in each place, then send *SOURCES* to see which brings shops:',
    '',
    ...SOURCE_SUGGESTIONS.map((s) => `*${s.label}*\n${sourceLink(n, s.tag, s.text)}`),
    '',
    'Any word works as a tag: change the end of the link to _Hi%20%23yourword_.',
  );
}

/** ADMIN: SOURCES [days]. For shops that signed up in the last N days (default 30): signups, shops that logged something, paying shops, by channel. */
export async function sourcesReply(phone: string, days = 30): Promise<Reply> {
  const d = Math.min(365, Math.max(1, Math.round(days)));
  const since = new Date(Date.now() - d * 86_400_000).toISOString();
  const { data, error } = await db.from('businesses').select('id, signup_source, subscription_tier, referred_by_business_id, owner_phone').gte('created_at', since).limit(20000);
  if (error) return reply(phone).text('Sources are not set up yet. Run migration 017 in Supabase first.');
  const shops = (data ?? []).filter((b) => !String(b.owner_phone).startsWith('2349000000'));   // not the fake test numbers
  if (!shops.length) return reply(phone).text(`🔗 No signups in the last ${d} days yet.`);
  const ids = shops.map((b) => b.id as string);
  const { data: tx } = await db.from('transactions').select('business_id').in('business_id', ids).eq('status', 'confirmed').limit(50000);
  const logged = new Set((tx ?? []).map((t) => t.business_id as string));
  const stats = summariseSources(shops.map((b) => ({
    source: (b.signup_source as string | null) ?? null,
    referred: !!b.referred_by_business_id,
    paid: ['starter_5k', 'growth_15k'].includes(b.subscription_tier as string),
    active: logged.has(b.id as string),
  })));
  const total = stats.reduce((a, s) => a + s.signups, 0);
  return reply(phone).text(
    `🔗 *Where shops came from (last ${d} days): ${total} signups*`,
    '',
    ...stats.map((s) => `*${s.source}*: ${s.signups} signed up · ${s.active} logged something (${pct(s.active, s.signups)}) · ${s.paid} paying`),
    '',
    '_"Logged something" means at least one confirmed sale or expense. Send *LINKS* for tagged links; *direct* = no tag._',
  );
}

const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  return m < 60 ? `${m}m ago` : m < 2880 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};

/** ADMIN: NEW SHOPS [n]. The last n signups (default 15): who they are, what they sell, how they heard, and whether they have started using it. */
export async function newShopsReply(phone: string, n = 15): Promise<Reply> {
  const limit = Math.min(40, Math.max(1, Math.round(n)));
  const cols = 'id, name, owner_phone, created_at, signup_source, about_business, heard_from, subscription_tier';
  type Row = Record<string, unknown>;
  let res: { data: Row[] | null; error: unknown } = await db.from('businesses').select(cols).order('created_at', { ascending: false }).limit(limit + 10);
  let profile = true;
  if (res.error) { profile = false; res = await db.from('businesses').select('id, name, owner_phone, created_at, signup_source, subscription_tier').order('created_at', { ascending: false }).limit(limit + 10); }
  if (res.error) return reply(phone).text('Could not read the shops list right now. Try again in a minute.');
  const shops = (res.data ?? []).filter((b) => !String(b.owner_phone).startsWith('2349000000')).slice(0, limit);   // not the fake test numbers
  if (!shops.length) return reply(phone).text('🆕 No signups yet.');
  const { data: tx } = await db.from('transactions').select('business_id').in('business_id', shops.map((b) => b.id as string)).eq('status', 'confirmed').limit(5000);
  const logged = new Set((tx ?? []).map((t) => t.business_id as string));
  const lines = shops.map((b) => {
    const row = b;
    const about = (row.about_business as string | null) ?? null;
    const via = (row.heard_from as string | null) ?? (row.signup_source as string | null) ?? 'not said';
    return `*${b.name}* · ${about ?? '_not told yet_'}\n   ${b.owner_phone} · via ${via} · ${ago(b.created_at as string)} · ${logged.has(b.id as string) ? '✅ has logged' : 'not logged yet'}`;
  });
  return reply(phone).text(
    `🆕 *Newest ${shops.length} shops*`, '', ...lines, '',
    profile ? '_Send *SOURCES* for the channel totals._' : '_What-they-sell and how-they-heard are not saved yet: run migration 030 in Supabase._',
  );
}

/** ADMIN: PROMOTER <name>. That person's own tagged link and a ready-to-paste message. */
export function promoterPackReply(phone: string, name: string): Reply {
  const tag = promoterTag(name);
  if (!tag) return reply(phone).text('I need a name with at least 2 letters, e.g. _PROMOTER Ada_.');
  const link = promoterLink(env.WHATSAPP_DISPLAY_NUMBER, tag);
  return reply(phone).text(
    `📣 *Promoter pack for ${name.trim().slice(0, 40)}* (tag *${tag}*)`,
    '',
    '*1. Their link* (every shop that starts from it is counted for them):',
    link,
    '',
    '*2. Message to paste on WhatsApp Status, in groups, or to a friend:*',
    '',
    promoterPaste(link),
    '',
    `_See results any time: send *PROMOTERS*. Same name again = same link._`,
  );
}

/** ADMIN: PROMOTERS [days]. Who brought how many shops, and how many of those started using it or pay. Best first. */
export async function promotersReply(phone: string, days = 30): Promise<Reply> {
  const d = Math.min(365, Math.max(1, Math.round(days)));
  const since = new Date(Date.now() - d * 86_400_000).toISOString();
  const { data, error } = await db.from('businesses').select('id, signup_source, subscription_tier, referred_by_business_id, owner_phone').gte('created_at', since).like('signup_source', 'p-%').limit(20000);
  if (error) return reply(phone).text('Sources are not set up yet. Run migration 017 in Supabase first.');
  const shops = (data ?? []).filter((b) => isPromoterTag(b.signup_source as string) && !String(b.owner_phone).startsWith('2349000000'));
  if (!shops.length) return reply(phone).text(`📣 No shop has come from a promoter link in the last ${d} days yet. Send *PROMOTER Ada* to make a link.`);
  const { data: tx } = await db.from('transactions').select('business_id').in('business_id', shops.map((b) => b.id as string)).eq('status', 'confirmed').limit(50000);
  const logged = new Set((tx ?? []).map((t) => t.business_id as string));
  const stats = summariseSources(shops.map((b) => ({
    source: b.signup_source as string, referred: false,
    paid: ['starter_5k', 'growth_15k'].includes(b.subscription_tier as string), active: logged.has(b.id as string),
  })));
  return reply(phone).text(
    `📣 *Promoters (last ${d} days)*`, '',
    ...stats.map((s) => `*${s.source}*: ${s.signups} signed up · ${s.active} started using it · ${s.paid} paying`),
    '', '_"Started using it" = at least one confirmed sale or expense. Paying shops are what to reward._',
  );
}

/** ADMIN: EVENT [tag] (default lcci). Live event results: how many signed up through that tag, how many started using it, who they are, and the video line right now. */
export async function eventReply(phone: string, tagIn?: string | null): Promise<Reply> {
  const tag = (tagIn ?? 'lcci').trim().toLowerCase().replace(/^#/, '') || 'lcci';
  const res = await db.from('businesses').select('id, name, owner_phone, created_at, about_business, subscription_tier, business_kind').eq('signup_source', tag).order('created_at', { ascending: false }).limit(200);
  let rows = res.data as Record<string, unknown>[] | null;
  if (res.error) {   // migrations 030/031 not run: still show who signed up
    const plain = await db.from('businesses').select('id, name, owner_phone, created_at, subscription_tier').eq('signup_source', tag).order('created_at', { ascending: false }).limit(200);
    if (plain.error) return reply(phone).text('Could not read the event results right now. Try again in a minute.');
    rows = plain.data as Record<string, unknown>[] | null;
  }
  const shops = (rows ?? []).filter((b) => !String(b.owner_phone).startsWith('2349000000'));
  if (!shops.length) return reply(phone).text(`🎪 *Event: #${tag}*`, 'No signups yet through this tag.', `People get in by typing *${tag.toUpperCase()}* to the bot number, or by scanning the QR code.`);
  const { data: tx } = await db.from('transactions').select('business_id').in('business_id', shops.map((b) => b.id as string)).eq('status', 'confirmed').limit(5000);
  const used = new Set((tx ?? []).map((t) => t.business_id as string));
  const paid = shops.filter((b) => b.subscription_tier === 'starter_5k' || b.subscription_tier === 'growth_15k').length;
  const dayAgo = Date.now() - 86_400_000;
  const today = shops.filter((b) => Date.parse(String(b.created_at)) > dayAgo).length;
  const c = await videoQueue.getJobCounts('active', 'waiting', 'prioritized').catch(() => ({} as Record<string, number>));
  const lines = shops.slice(0, 15).map((b) => `• *${b.name}*${b.about_business ? ` · ${b.about_business}` : ''}\n   ${b.owner_phone} · ${ago(b.created_at as string)} · ${used.has(b.id as string) ? '✅ has logged' : 'not logged yet'}`);
  return reply(phone).text(
    `🎪 *Event: #${tag}*`,
    `*${shops.length}* signed up (${today} in the last 24h) · *${used.size}* started using it · *${paid}* paying`,
    `🎬 Videos right now: ${c.active ?? 0} being made, ${(c.waiting ?? 0) + (c.prioritized ?? 0)} waiting. Send *VIDEO SPEED* for render times.`,
    '', ...lines, ...(shops.length > 15 ? ['', `_…and ${shops.length - 15} more. Send *NEW SHOPS 40* for the newest._`] : []),
  );
}
