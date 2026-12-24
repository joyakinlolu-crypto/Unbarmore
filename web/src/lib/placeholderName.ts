// Copy of src/lib/placeholderName.ts in the bot. A test in the bot's suite fails if the two ever disagree.
/**
 * The AI sometimes writes a placeholder where nobody was named ("Unknown", "N/A", "customer", "walk-in"). Saved as a customer, it clutters the list and
 * would be chased and thanked like a real person. A placeholder is treated as "no buyer named".
 */
const PLACEHOLDER = /^(?:unknown(?:\s+(?:customer|buyer|person|client))?|unnamed|no\s*name|nobody|no\s*one|none|nil|null|n\/?a|na|anonymous|anon|not\s+(?:given|stated|known|provided|specified|mentioned|named)|unspecified|undisclosed|someone|somebody|a\s+customer|customer|client|buyer|walk[\s-]?in(?:\s+(?:customer|buyer))?|cash\s+customer|clarification(?:\s+needed)?|name\s+(?:needed|required|missing)|needs?\s+(?:a\s+)?name|(?:customer|buyer|client|item)\s*name|undefined|tbd|to\s+be\s+(?:confirmed|determined|specified)|[-?_.\s]*)$/i;

/**
 * The AI sometimes copies the NAME OF A FIELD from its own form instead of a person: clarification_needed, customer_name, not_specified. Underscores are treated as spaces
 * before the check, so "clarification_needed" is caught like "clarification needed". (It once got saved as a customer and was nudged every morning.)
 */
export function realBuyerName(name: string | null | undefined): string | null {
  const t = (name ?? '').replace(/\s+/g, ' ').trim();
  if (!t || PLACEHOLDER.test(t.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim())) return null;
  return t;
}

/** True when a SAVED customer name is really a placeholder (so the shop's list can say "No name given" instead of nudging a made-up person). */
export const isPlaceholderName = (name: string | null | undefined): boolean => realBuyerName(name) === null;
export const NO_NAME_LABEL = 'No name given';

/** What to show in a list for a saved customer name: the name, or "No name given" when it is a placeholder. */
export const shownName = (name: string | null | undefined): string => (isPlaceholderName(name) ? NO_NAME_LABEL : String(name));
