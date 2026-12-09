import { PLANS, type Tier } from '../config/plans.js';

/**
 * Your own brand colour on receipts, invoices and template flyers (Starter and Growth only).
 * Nine pre-checked colours, never free-form hex: every one keeps white text readable on it and dark text readable on its highlight (WCAG AA, 4.5:1 or better,
 * enforced by tests), so a receipt or flyer can never come out unreadable because of the colour an owner chose.
 * `primary` is the document colour (logo box, title, headings: also readable as text on white paper). `bg`/`mid`/`accent`/`ink` build a flyer theme.
 */
export interface BrandColour { key: string; name: string; primary: string; bg: string; mid: string; accent: string; ink: string; aliases: string[] }

export const BRAND_COLOURS: readonly BrandColour[] = [
  { key: 'royal_blue', name: 'royal blue', primary: '#1D4ED8', bg: '#0B2A78', mid: '#1E40AF', accent: '#FBBF24', ink: '#0B1F4D', aliases: ['royal blue', 'royal', 'blue'] },
  { key: 'navy', name: 'navy', primary: '#1E3A8A', bg: '#14213D', mid: '#25407A', accent: '#FCA311', ink: '#14213D', aliases: ['navy blue', 'navy', 'dark blue'] },
  { key: 'gold', name: 'gold', primary: '#92600A', bg: '#4A3206', mid: '#7A5410', accent: '#FDE047', ink: '#3B2A04', aliases: ['gold', 'golden', 'yellow', 'amber'] },
  { key: 'red', name: 'red', primary: '#B91C1C', bg: '#5C0F0F', mid: '#8F1717', accent: '#FDE68A', ink: '#4A0E0E', aliases: ['red', 'crimson'] },
  { key: 'green', name: 'green', primary: '#0E7A4F', bg: '#0B3D2E', mid: '#116149', accent: '#FFD23F', ink: '#0B1F17', aliases: ['green', 'emerald'] },
  { key: 'wine', name: 'wine', primary: '#9F1239', bg: '#5B1530', mid: '#8F2349', accent: '#F4D35E', ink: '#3B0A1C', aliases: ['wine', 'maroon', 'burgundy'] },
  { key: 'orange', name: 'orange', primary: '#C2410C', bg: '#5A1E06', mid: '#9A3412', accent: '#FEF08A', ink: '#431407', aliases: ['orange'] },
  { key: 'purple', name: 'purple', primary: '#6D28D9', bg: '#2E1065', mid: '#5B21B6', accent: '#FDE68A', ink: '#2E1065', aliases: ['purple', 'violet'] },
  { key: 'black', name: 'black', primary: '#111827', bg: '#0A0A0A', mid: '#1F2937', accent: '#FACC15', ink: '#0A0A0A', aliases: ['black', 'charcoal'] },
];
export const BRAND_KEYS = BRAND_COLOURS.map((c) => c.key);
export const BRAND_LIST = BRAND_COLOURS.map((c) => c.name).join(', ');
export const colourByKey = (key: string | null | undefined): BrandColour | null => BRAND_COLOURS.find((c) => c.key === key) ?? null;

/** "royal blue", "Navy Blue", "make it gold please" → the colour, or null. Longer names win ("navy blue" before "blue"). */
export function parseBrandColour(text: string): BrandColour | null {
  const t = ` ${text.toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ')} `;
  const all = BRAND_COLOURS.flatMap((c) => c.aliases.map((a) => ({ a, c }))).sort((x, y) => y.a.length - x.a.length);
  return all.find(({ a }) => t.includes(` ${a} `))?.c ?? null;
}

/** "set brand color royal blue", "brand colour navy", "my brand color is gold", "change brand colour to red". `want` = what they asked for, `show` = just "brand colour". */
export type BrandCommand = { kind: 'show' } | { kind: 'reset' } | { kind: 'set'; colour: BrandColour } | { kind: 'unknown'; said: string };
export function parseBrandCommand(text: string): BrandCommand | null {
  const m = text.trim().match(/^(?:(?:please\s+)?(?:set|change|use|make)\s+)?(?:my\s+)?(?:brand|business)\s*colou?rs?(?:\s+(?:to|is|as))?\s*(.*)$/i);
  if (!m) return null;
  const rest = (m[1] ?? '').trim().replace(/[.!]+$/, '');
  if (!rest) return { kind: 'show' };
  if (/^(?:reset|default|remove|none|clear|green by default|back to default)$/i.test(rest)) return { kind: 'reset' };
  const colour = parseBrandColour(rest);
  return colour ? { kind: 'set', colour } : { kind: 'unknown', said: rest.slice(0, 40) };
}

/** Only Starter and Growth: trial, free and Boost documents stay the default green. The saved colour is kept, so it returns on upgrade. */
export const canUseBrandColour = (tier: Tier | string): boolean => PLANS[tier as Tier]?.brandColour === true;

/** The colour a shop's documents should use right now, or null for the default. */
export function brandFor(b: { subscription_tier: Tier | string; brand_color?: string | null }): BrandColour | null {
  return canUseBrandColour(b.subscription_tier) ? colourByKey(b.brand_color) : null;
}

/** The flyer theme for a shop's brand colour, or null (default colours). */
export function flyerThemeFor(b: { subscription_tier: Tier | string; brand_color?: string | null }): { bg: string; mid: string; accent: string; ink: string } | null {
  const c = brandFor(b);
  return c ? { bg: c.bg, mid: c.mid, accent: c.accent, ink: c.ink } : null;
}

/** A very light tint of a colour (for the "Pay to" box on an invoice). */
export function tint(hex: string, strength = 0.92): string {
  const h = hex.replace('#', ''), c = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return '#' + c.map((v) => Math.round(v + (255 - v) * strength).toString(16).padStart(2, '0')).join('');
}

/** WCAG contrast ratio between two #rrggbb colours (used by the tests that keep every colour readable). */
export function contrast(a: string, b: string): number {
  const L = (hex: string) => { const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!; };
  const [x, y] = [L(a), L(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
