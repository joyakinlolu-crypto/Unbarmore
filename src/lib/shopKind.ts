/**
 * Service mode: a shop that told us (at setup) it sells only SERVICES has no stock, so it never sees stock talk: no "restock", "low stock", "dead stock",
 * no running-out warnings. Everyone else (products, both, or never answered) keeps everything exactly as before. Pure.
 */
export type ShopKind = 'products' | 'services' | 'both';

export const shopKind = (b: { business_kind?: string | null } | null | undefined): ShopKind | null =>
  b?.business_kind === 'products' || b?.business_kind === 'services' || b?.business_kind === 'both' ? b.business_kind : null;

/** True only for a shop that said "services". Unknown (never asked, or migration 031 not run) counts as having stock, the old behaviour. */
export const isServiceShop = (b: { business_kind?: string | null } | null | undefined): boolean => shopKind(b) === 'services';

/** One line for the AI router so it files money correctly. Empty for shops with stock. */
export function kindHint(kind: ShopKind | null): string {
  if (kind === 'services') return 'This business sells SERVICES and holds no stock. Money spent on supplies or materials used up in doing the work (hair, fuel, data, ink, ingredients for a job) is an EXPENSE, never a restock. Never ask for stock counts or cost prices.';
  if (kind === 'both') return 'This business sells both products and services. Goods bought to resell are a restock; supplies or materials used up in doing a service are an EXPENSE.';
  return '';
}
