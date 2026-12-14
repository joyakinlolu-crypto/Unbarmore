import { db } from '../db/supabase.js';

/**
 * FIT: which kinds of shop actually USE Unbarmore? Signups are grouped by what the shop sells (what it said, or for outreach shops the search that found it and the Google Maps
 * category), and for each group we count real behaviour: shops that logged a confirmed entry, how many entries in their first 7 days, and how many used it on 3 or more
 * different days. This answers "are we aiming at the right shops" with what people DO, not what they reply. It only reads. Pure parts first.
 */
const GROUPS: [string, RegExp][] = [
  ['fashion and tailoring', /tailor|fashion|designer|seamstress|sewing|ankara|lace|cloth|boutique|aso.?ebi|fabric|textile/i],
  ['pharmacy and health', /pharmac|chemist|drug|patent medicine|clinic|health store|herbal/i],
  ['provisions and supermarket', /provision|supermarket|mini.?mart|grocery|groceries/i],
  ['phones and electronics', /phone|gsm|electronic|laptop|gadget|accessor|computer/i],
  ['beauty and cosmetics', /cosmetic|beauty|makeup|make-up|hair|salon|barb|spa\b|perfume|skincare/i],
  ['building and hardware', /building|hardware|cement|plumb|electrical|tile|roof|paint|iron|steel|spare ?part|auto/i],
  ['food and catering', /cake|bake|food|cater|restaurant|chops|kitchen|snack|drink|juice|pastry|buka/i],
  ['water, gas and distribution', /pure water|water|gas|distribut|wholesale|egg|poultry|fish|farm|honey|palm|oil/i],
  ['printing and services', /print|photo|graphic|laundry|clean|repair|logistic|delivery|event/i],
];
export const fitGroup = (...texts: (string | null | undefined)[]): string => { const t = texts.filter(Boolean).join(' | '); for (const [g, re] of GROUPS) if (re.test(t)) return g; return t ? 'other' : 'not known'; };

export interface FitShop { group: string; paid: boolean; entriesWeek1: number; activeDaysWeek1: number; loggedEver: boolean }
export interface FitLine { group: string; shops: number; logged: number; avgEntries: number; steady: number; paying: number }

const WEEK = 7 * 86_400_000;
export interface FitRow { id: string; created_at: string; group: string; paid: boolean }
export interface FitTx { business_id: string; created_at: string }

/** Pure. Real behaviour per business from its confirmed entries: how many in its first 7 days, on how many different days. */
export function fitShops(rows: FitRow[], txs: FitTx[]): FitShop[] {
  const by = new Map<string, FitTx[]>();
  for (const t of txs) by.set(t.business_id, [...(by.get(t.business_id) ?? []), t]);
  return rows.map((r) => {
    const start = new Date(r.created_at).getTime(), mine = by.get(r.id) ?? [];
    const w1 = mine.filter((t) => { const x = new Date(t.created_at).getTime(); return x >= start && x < start + WEEK; });
    return { group: r.group, paid: r.paid, loggedEver: mine.length > 0, entriesWeek1: w1.length, activeDaysWeek1: new Set(w1.map((t) => t.created_at.slice(0, 10))).size };
  });
}

/** Pure. One line per kind of shop, the most engaged first. "Steady" = used on 3 or more different days in the first week. */
export function summariseFit(shops: FitShop[]): FitLine[] {
  const m = new Map<string, FitShop[]>();
  for (const s of shops) m.set(s.group, [...(m.get(s.group) ?? []), s]);
  return [...m.entries()].map(([group, xs]) => {
    const logged = xs.filter((x) => x.loggedEver), entries = logged.reduce((a, x) => a + x.entriesWeek1, 0);
    return { group, shops: xs.length, logged: logged.length, avgEntries: logged.length ? Math.round((entries / logged.length) * 10) / 10 : 0, steady: xs.filter((x) => x.activeDaysWeek1 >= 3).length, paying: xs.filter((x) => x.paid).length };
  }).sort((a, b) => b.steady - a.steady || b.logged - a.logged || b.shops - a.shops || a.group.localeCompare(b.group));
}

const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '0%');
export function fitText(lines: FitLine[], total: number): string {
  if (!lines.length) return '🧭 *Best fit:* no shops yet.';
  return [
    `🧭 *Which shops actually use it* (${total} shops, grouped by what they sell)`, '',
    ...lines.map((l) => `• *${l.group}*: ${l.shops} shop${l.shops === 1 ? '' : 's'} · ${l.logged} logged (${pct(l.logged, l.shops)}) · ${l.logged ? `${l.avgEntries} entries in week 1 on average` : 'no entries yet'} · ${l.steady} used it on 3+ days · ${l.paying} paying`),
    '', '_Small groups prove little: wait until a group has 10 or more shops before you decide anything. "Steady" is the number that matters: it means the habit formed._',
  ].join('\n');
}

const FAKE = /^2349000000/;
/** Reads every real shop, what it sells (its own words, or for outreach shops the search and Maps category that found it), and its confirmed entries. */
export async function readFit(): Promise<{ lines: FitLine[]; total: number }> {
  const { data } = await db.from('businesses').select('id, created_at, about_business, subscription_tier, owner_phone').limit(20000);
  const shops = ((data ?? []) as { id: string; created_at: string; about_business: string | null; subscription_tier: string; owner_phone: string }[]).filter((b) => !FAKE.test(String(b.owner_phone)));
  const lead = new Map<string, { search_query: string | null; category: string | null }>();
  const { data: ls } = await db.from('outreach_leads').select('converted_business_id, search_query, category').eq('status', 'converted').limit(5000).then((r) => r, () => ({ data: null }));
  for (const l of (ls ?? []) as { converted_business_id: string | null; search_query: string | null; category: string | null }[]) if (l.converted_business_id) lead.set(l.converted_business_id, l);
  const txs: FitTx[] = [];
  for (let i = 0; i < shops.length; i += 500) {
    const ids = shops.slice(i, i + 500).map((s) => s.id);
    const { data: tx } = await db.from('transactions').select('business_id, created_at').in('business_id', ids).eq('status', 'confirmed').limit(100000);
    txs.push(...((tx ?? []) as FitTx[]));
  }
  const rows: FitRow[] = shops.map((b) => { const l = lead.get(b.id); return { id: b.id, created_at: b.created_at, group: fitGroup(b.about_business, l?.search_query, l?.category), paid: ['starter_5k', 'growth_15k'].includes(b.subscription_tier) }; });
  return { lines: summariseFit(fitShops(rows, txs)), total: rows.length };
}

export async function fitReply(): Promise<string> {
  try { const r = await readFit(); return fitText(r.lines, r.total); } catch { return 'I could not read the shop numbers right now. Try again in a minute.'; }
}
