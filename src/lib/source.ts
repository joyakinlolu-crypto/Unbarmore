/**
 * Where did this shop come from? The first message arrives from a tagged link, e.g. wa.me/<bot>?text=Hi%20%23fb,
 * so the text is "Hi #fb". The tag is saved on the business and counted per channel. Pure.
 */
const TAG = /#([a-z0-9][a-z0-9_-]{1,19})\b/i;

/** "Hi #FB" → "fb". null = no tag. */
export function extractSource(text: string): string | null {
  const m = text.match(TAG);
  return m ? m[1]!.toLowerCase() : null;
}

/** The channels worth tagging. Anything else is allowed too: any #word works. */
export const SOURCE_SUGGESTIONS: { tag: string; label: string }[] = [
  { tag: 'fb', label: 'Facebook profile' },
  { tag: 'page', label: 'Facebook page' },
  { tag: 'group', label: 'Facebook business groups' },
  { tag: 'status', label: 'WhatsApp Status' },
  { tag: 'wa', label: 'WhatsApp groups / broadcast' },
  { tag: 'ig', label: 'Instagram' },
  { tag: 'x', label: 'X (Twitter)' },
  { tag: 'tiktok', label: 'TikTok' },
  { tag: 'friend', label: 'Told personally' },
];

/** A tagged chat link. `number` is digits only, with country code. */
export const sourceLink = (number: string, tag: string): string => `https://wa.me/${number.replace(/\D/g, '')}?text=${encodeURIComponent(`Hi #${tag}`)}`;

export interface SourceRow { source: string | null; referred: boolean; paid: boolean; active: boolean }
export interface SourceStat { source: string; signups: number; active: number; paid: number }

/** Count signups, shops that logged something, and paying shops by channel. Untagged = "referral" if referred by a shop, else "direct". Best first. */
export function summariseSources(rows: SourceRow[]): SourceStat[] {
  const map = new Map<string, SourceStat>();
  for (const r of rows) {
    const key = r.source ?? (r.referred ? 'referral' : 'direct');
    const s = map.get(key) ?? { source: key, signups: 0, active: 0, paid: 0 };
    s.signups += 1; if (r.active) s.active += 1; if (r.paid) s.paid += 1;
    map.set(key, s);
  }
  return [...map.values()].sort((a, b) => b.signups - a.signups || a.source.localeCompare(b.source));
}
