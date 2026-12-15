/**
 * What kind of shop is it? Pure (no database), so messages and reports can both use it. The kinds are the same ones FIT reports on.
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

/** Shops that work on orders, deposits and balances (tailors, cake makers, print shops) rather than selling over the counter all day. */
export const ORDER_BASED = new Set(['fashion and tailoring', 'food and catering', 'printing and services']);
export const isOrderBased = (...texts: (string | null | undefined)[]): boolean => ORDER_BASED.has(fitGroup(...texts));
