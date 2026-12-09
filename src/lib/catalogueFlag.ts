/**
 * Who gets the new photo-to-catalogue review. CATALOGUE_REVIEW_FOR:
 *   unset / empty  → nobody: the photo import behaves exactly as before
 *   "all"          → every business
 *   "id1,id2,…"    → only those business ids (the controlled test group)
 * Changing it needs a restart of the service and no code change; unsetting it is the instant rollback.
 */
export function catalogueReviewOn(businessId: string, value: string | undefined = process.env.CATALOGUE_REVIEW_FOR): boolean {
  const v = (value ?? '').trim().toLowerCase();
  if (!v) return false;
  if (v === 'all') return true;
  return v.split(/[\s,;]+/).filter(Boolean).includes(businessId.toLowerCase());
}
