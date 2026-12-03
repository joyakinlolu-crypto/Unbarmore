/**
 * Promoter pack. Each person who promotes Unbarmore gets their OWN tagged link (#p-ada), so SOURCES-style counts show who brought which shops.
 * Pure: no database. The tag rules are the same as every other source tag (lib/source.ts).
 */
import { extractSource, sourceLink } from './source.js';

export const PROMOTER_PREFIX = 'p-';
export const isPromoterTag = (tag: string | null | undefined): boolean => !!tag && tag.startsWith(PROMOTER_PREFIX);

/** "Ada Obi" → "p-adaobi". Accents and symbols dropped, at most 20 characters in all. null = no usable letters or digits. */
export function promoterTag(name: string): string | null {
  const core = name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20 - PROMOTER_PREFIX.length);
  return core.length >= 2 ? `${PROMOTER_PREFIX}${core}` : null;
}

/** The message a new person sends when they tap the link. Carries the tag, so the signup is counted for this promoter. */
export const promoterMessage = (tag: string): string => `Hi, I want to try Unbarmore #${tag}`;

export const promoterLink = (number: string, tag: string): string => sourceLink(number, tag, promoterMessage(tag));

/** Ready to paste on WhatsApp Status, into a group, or to send to a friend. Every claim here is something the bot really does. */
export const promoterPaste = (link: string): string => [
  '*Busy is not profitable.* 😅',
  'Running your business from memory is leaking your cash.',
  '',
  'Meet *Unbarmore*, your business assistant on WhatsApp. Talk to it or send a voice note and it:',
  '✅ records your sales and expenses',
  '✅ tells you who owes you and writes the reminder',
  '✅ shows what you really make',
  '',
  '14 days free, no card. Tap to start 👇',
  link,
].join('\n');

/** Sanity check used by tests: the pre-filled message really is read back as this promoter's tag. */
export const tagSurvivesMessage = (tag: string): boolean => extractSource(promoterMessage(tag)) === tag;
