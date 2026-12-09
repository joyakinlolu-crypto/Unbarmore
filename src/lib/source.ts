/**
 * Where did this shop come from? The first message arrives from a tagged link, e.g. wa.me/<bot>?text=Hi%20%23fb,
 * so the text is "Hi #fb". The tag is saved on the business and counted per channel. Pure.
 */
// A tag starts with a LETTER. "#5000" is how many Nigerians write ₦5,000, and must never become a campaign channel.
const TAG = /#([a-z][a-z0-9_-]{1,19})\b/i;

/** "Hi #FB" → "fb". null = no tag. */
export function extractSource(text: string): string | null {
  const m = text.match(TAG);
  return m ? m[1]!.toLowerCase() : null;
}

/** The channels worth tagging. Anything else is allowed too: any #word works. */
export const SOURCE_SUGGESTIONS: { tag: string; label: string; text?: string }[] = [
  { tag: 'fb-flyer', label: 'Facebook profile · flyer hook', text: 'Make a flyer for me #fb-flyer' },
  { tag: 'fb-debt', label: 'Facebook groups · debt hook', text: 'Track my debtors #fb-debt' },
  { tag: 'fb-quiet', label: 'Facebook · quiet-customers hook', text: 'Remind my quiet customers #fb-quiet' },
  { tag: 'status', label: 'WhatsApp Status', text: 'Make a flyer for me #status' },
  { tag: 'status-debt', label: 'WhatsApp Status · money-owed hook', text: 'Help me track who owes me #status-debt' },
  { tag: 'status-sales', label: 'WhatsApp Status · know-your-numbers hook', text: 'Help me see what I really made #status-sales' },
  { tag: 'lcci', label: 'LCCI event (they can also just type LCCI)', text: 'Hi, I am from the LCCI event #lcci' },
  { tag: 'radio', label: 'JDN Radio (they can also just type RADIO)', text: 'Show me how Unbarmore works #radio' },
  { tag: 'friend', label: 'Told personally', text: 'Hi #friend' },
  { tag: 'fb', label: 'Facebook (general)' },
  { tag: 'page', label: 'Facebook page' },
  { tag: 'group', label: 'Facebook business groups' },
  { tag: 'wa', label: 'WhatsApp groups / broadcast' },
  { tag: 'ig', label: 'Instagram' },
  { tag: 'twitter', label: 'X (Twitter)' },
  { tag: 'tiktok', label: 'TikTok' },
];

/** A tagged chat link. `number` is digits only, with country code. `text` is the pre-filled message (must contain the #tag). */
export const sourceLink = (number: string, tag: string, text?: string): string => `https://wa.me/${number.replace(/\D/g, '')}?text=${encodeURIComponent(text ?? `Hi #${tag}`)}`;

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
