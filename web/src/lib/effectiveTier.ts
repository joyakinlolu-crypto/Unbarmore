import { isPaidTier } from './tiers';

/**
 * A safety net under the hourly downgrade job (the bot has the same rule: withExpiry in src/db/supabase.ts; a test keeps the two identical).
 * A trial that ended, or a paid plan more than its 3 grace days past the end, is treated as the free plan right now, with one hour of slack so the job gets its normal chance first.
 * It changes nothing in the database.
 */
export const EXPIRY_SLACK_MS = 3_600_000;
export const PAID_GRACE_MS = 3 * 86_400_000;
export function withExpiry<T extends { subscription_tier: string; trial_ends_at?: string | null; subscription_expires_at?: string | null }>(b: T, now = Date.now()): T {
  const t = b.subscription_tier;
  const trialOver = t === 'trial' && !!b.trial_ends_at && Date.parse(b.trial_ends_at) + EXPIRY_SLACK_MS < now;
  const paidOver = isPaidTier(t) && !!b.subscription_expires_at && Date.parse(b.subscription_expires_at) + PAID_GRACE_MS + EXPIRY_SLACK_MS < now;
  return trialOver || paidOver ? { ...b, subscription_tier: 'free_limited' } : b;
}
