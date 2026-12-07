/**
 * The AI sometimes writes a placeholder where nobody was named ("Unknown", "N/A", "customer", "walk-in"). Saved as a customer, it clutters the list and
 * would be chased and thanked like a real person. A placeholder is treated as "no buyer named".
 */
const PLACEHOLDER = /^(?:unknown(?:\s+(?:customer|buyer|person|client))?|unnamed|no\s*name|nobody|no\s*one|none|nil|null|n\/?a|na|anonymous|anon|not\s+(?:given|stated|known|provided|specified|mentioned|named)|unspecified|undisclosed|someone|somebody|a\s+customer|customer|client|buyer|walk[\s-]?in(?:\s+(?:customer|buyer))?|cash\s+customer|clarification(?:\s+needed)?|name\s+(?:needed|required|missing)|needs?\s+(?:a\s+)?name|[-?_.\s]*)$/i;

export function realBuyerName(name: string | null | undefined): string | null {
  const t = (name ?? '').replace(/\s+/g, ' ').trim();
  return t && !PLACEHOLDER.test(t) ? t : null;
}
