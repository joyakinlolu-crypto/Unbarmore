import { env } from '../config/env.js';
import { db } from '../db/supabase.js';
import { reply, type Reply } from '../services/whatsapp.js';
import { SOURCE_SUGGESTIONS, sourceLink, summariseSources } from '../lib/source.js';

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
