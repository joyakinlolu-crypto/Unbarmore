/** GRANT PLAN 08012345678 growth 7: a free trial of a paid plan for a pilot shop. */
export const PAID_GRACE_DAYS = 3; // downgrade_expired() waits this long after subscription_expires_at before dropping a paid shop
export type GrantTier = 'lite' | 'starter_5k' | 'growth_15k';

export function parseGrantPlan(t: string): { phone: string; tier: GrantTier; days: number } | null {
  const m = t.trim().match(/^grant (?:plan|trial)\s+(\+?\d[\d\s]{8,14}\d)\s+(lite|starter|growth)\s+(\d{1,2})$/i);
  if (!m) return null;
  const d = m[1]!.replace(/\D/g, '');
  const phone = d.startsWith('234') ? d : d.startsWith('0') ? `234${d.slice(1)}` : `234${d}`;
  const days = Number(m[3]);
  if (days < 1 || days > 30) return null;
  const w = m[2]!.toLowerCase();
  return { phone, tier: w === 'growth' ? 'growth_15k' : w === 'lite' ? 'lite' : 'starter_5k', days };
}

/** The stored expiry that makes the shop really drop back after `days` days (the nightly job adds the grace period). */
export const trialExpiry = (days: number, now = Date.now()): string =>
  new Date(now + Math.max(0, days - PAID_GRACE_DAYS) * 86_400_000).toISOString();

const toPhoneKey = (raw: string): string => { const d = raw.replace(/\D/g, ''); return d.startsWith('234') ? d : d.startsWith('0') ? `234${d.slice(1)}` : `234${d}`; };

/** ADD STAFF FOR 0705… 0708… Bareeju Office: the admin sets up a pilot shop's staff without waiting for the owner. */
export function parseAddStaffFor(t: string): { owner: string; staff: string; name: string } | null {
  const m = t.trim().match(/^add staff for\s+(\+?\d[\d\s]{8,14}\d)\s+(\+?\d[\d\s]{8,14}\d)\s+(.{2,60})$/i);
  return m ? { owner: toPhoneKey(m[1]!), staff: toPhoneKey(m[2]!), name: m[3]!.trim() } : null;
}
