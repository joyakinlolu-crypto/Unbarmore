import type { Lead } from './types.js';

/**
 * Finding a lead by what the founder remembers: the shop's NAME. The drop numbers only mean something on the day of the drop; a name works weeks later.
 * Typing "jady", "Jady's Cute" or "jadys cute clothingline" all find "Jady's Cute Clothingline". Pure.
 */
export const normName = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** The words of a typed name worth matching: a lone letter ("s" left over from "Jady's") says nothing. */
export const nameTokens = (q: string): string[] => normName(q).split(' ').filter((w) => w.length >= 2 || /\d/.test(w));

/** A typed name that is safe to search with: at least 3 letters or digits, at least one letter, and no more than 5 words. */
export const nameQueryOk = (words: string[]): boolean => {
  const joined = words.join('').replace(/[^a-z0-9]/gi, '');
  return words.length >= 1 && words.length <= 5 && joined.length >= 3 && /[a-z]/i.test(joined) && words.every((w) => /^[a-z0-9'’-]+$/i.test(w) && !/^\d{1,3}$/.test(w));      // a bare 1-3 digit word is a drop number, never part of a name
};

export interface NameMatch { one: Lead | null; many: Lead[] }

/** Every lead whose name contains every word typed. One match: that is the shop. An exact name beats a longer one that contains it ("Ade" vs "Ade Fabrics"). Several: the caller asks which. */
export function matchByName(leads: Lead[], query: string): NameMatch {
  const tokens = nameTokens(query);
  if (!tokens.length) return { one: null, many: [] };
  const hits = leads.filter((l) => { const n = normName(l.business_name); return tokens.every((t) => n.includes(t)); });
  if (hits.length === 1) return { one: hits[0]!, many: [] };
  const exact = hits.filter((l) => normName(l.business_name) === normName(query));
  if (exact.length === 1) return { one: exact[0]!, many: [] };
  return { one: null, many: hits };
}
