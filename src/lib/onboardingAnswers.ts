/**
 * Reading the answers to the three onboarding questions. People do not use our words ("I dey sell pure honey", "na hair business", "my sister told me"),
 * so nothing here requires a fixed phrase: anything sensible is kept as typed, and only junk or "skip" is dropped. Pure.
 */
import { isGreeting } from './greeting.js';

/** "skip", "no", "later"… at any question means: move on, ask me later. */
export const isSkip = (raw: string): boolean => /^(skip|pass|later|not now|no|nope|none|nil|nothing|n\/a|-|\.|\?)[\s.!]*$/i.test(raw.trim());

/**
 * What they sell, kept in their own words (trimmed, one line, at most 120 chars). null = nothing usable (skip, greeting, "ok", a number…).
 * The words are only ever shown back to them and to the team, so no category list is needed.
 */
export function parseAbout(raw: string): string | null {
  let t = raw.replace(/\s+/g, ' ').trim();
  if (!t || isSkip(t) || isGreeting(t)) return null;
  t = t.replace(/^(?:i|we)\s+(?:dey\s+)?(?:sell|deal\s+in|deal\s+with|do|make|run|am\s+into|are\s+into|na)\s+/i, '').replace(/^(?:na|it'?s|it is)\s+/i, '');
  t = t.replace(/[.!\s]+$/, '').trim();
  if (t.length < 3 || !/\p{L}{3}/u.test(t)) return null;
  if (/^(ok(ay)?|yes|yeah|yep|sure|fine|good|thanks?|thank you|test(ing)?|sent|done|start|menu|help)$/i.test(t)) return null;
  return t.length > 120 ? `${t.slice(0, 117).trimEnd()}…` : t;
}

/**
 * At the products/services tap, someone may type what they sell instead ("Ankara and lace"). That is only taken as the answer when it really describes a business: two or more
 * words, or one word of five letters or more. "hmm", "ok", "lace?" are not, so they get the tap prompt instead of being saved as a business description. Pure.
 */
export function describedBusiness(raw: string): string | null {
  const about = parseAbout(raw);
  if (!about) return null;
  return raw.trim().split(/\s+/).length >= 2 || about.replace(/[^\p{L}]/gu, '').length >= 5 ? about : null;
}

export type Kind = 'products' | 'services' | 'both';

/** "Do you sell products, offer services, or both?" in any form: a tap id ("products"), or typed ("I sell goods", "service", "both o", "na services"). null = not clear. */
export function parseKind(raw: string): Kind | null {
  const t = raw.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!t || isSkip(t)) return null;
  if (/\bboth\b|\bpoducts? and services?\b|\bproducts? (?:and|&|\+) ?services?\b|\bservices? (?:and|&|\+) ?products?\b|\bgoods and services\b/.test(t)) return 'both';
  const prod = /\b(?:products?|goods|items?|stock|things|physical)\b/.test(t);
  const serv = /\b(?:services?|work|skills?|jobs?|bookings?|appointments?)\b/.test(t);
  if (prod && serv) return 'both';
  if (prod) return 'products';
  if (serv) return 'services';
  return null;
}

export type Heard = 'facebook' | 'instagram' | 'tiktok' | 'radio' | 'whatsapp' | 'google' | 'friend';

/** "How did you hear about us?" typed in any form. null = not a channel word (so it may be the NAME of a person or shop). */
export function parseHeard(raw: string): Heard | null {
  const t = raw.toLowerCase().replace(/\s+/g, ' ').trim();
  if (/\b(?:facebook|fb)\b/.test(t)) return 'facebook';
  if (/\b(?:instagram|insta|ig)\b/.test(t)) return 'instagram';
  if (/\btik ?tok\b/.test(t)) return 'tiktok';
  if (/\bradio\b/.test(t)) return 'radio';
  if (/\bwhats ?app\b|\bstatus\b/.test(t)) return 'whatsapp';
  if (/\bgoogle\b|\bsearch/.test(t)) return 'google';
  if (/^(?:a |one |my |some )?(?:friend|someone|somebody|customer|neighbou?r|sister|brother|cousin|aunty|uncle|colleague|member|people)\b/.test(t)) return 'friend';
  return null;
}
