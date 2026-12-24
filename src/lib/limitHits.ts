import { db } from '../db/supabase.js';
import { watDateKey } from './money.js';

/**
 * Upgrade prompts that are NOT plan limits (the debts message, the last trial video, a locked feature, the trial-ending note...) are saved in the same table with this
 * prefix, so the admin Revenue page can show what a shop last saw before it paid. The weekly report counts only real limits, so it ignores these.
 */
export const PROMPT_PREFIX = 'prompt:';
export const isPromptMetric = (metric: string): boolean => metric.startsWith(PROMPT_PREFIX);

/**
 * Record that a shop reached a plan limit (at most once per shop, limit and day). Measurement only: it never changes what the owner sees or can do,
 * it never throws, and it is skipped quietly when migration 037 has not been applied yet.
 */
export async function recordLimitHit(b: { id: string; subscription_tier: string }, metric: string): Promise<void> {
  try {
    const { error } = await db.from('limit_hits').upsert(
      { business_id: b.id, metric, day: watDateKey(), tier: b.subscription_tier },
      { onConflict: 'business_id,metric,day', ignoreDuplicates: true },
    );
    if (error && !/relation .*limit_hits.* does not exist|schema cache|42P01|PGRST205/i.test(`${error.code ?? ''} ${error.message}`)) console.error('[limit-hit]', error.message);
  } catch { /* measurement must never break a reply */ }
}

/** A plan was offered to this shop (not because a limit stopped them): once per shop, prompt and day. Measurement only. */
export const recordPrompt = (b: { id: string; subscription_tier: string }, name: string): Promise<void> => recordLimitHit(b, `${PROMPT_PREFIX}${name}`);
