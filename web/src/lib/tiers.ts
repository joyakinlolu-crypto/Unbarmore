/** The plans a shop can pay for, in one place (the bot has the same list in src/config/plans.ts). "starter_5k" is the 10,000 naira plan: the name is historical. */
export const PAID_TIERS = ['lite', 'starter_5k', 'growth_15k'] as const;
export type PaidTier = (typeof PAID_TIERS)[number];
export const isPaidTier = (t: string | null | undefined): t is PaidTier => (PAID_TIERS as readonly string[]).includes(t ?? '');
export const PAID_LABEL: Record<PaidTier, string> = { lite: 'Lite', starter_5k: 'Starter', growth_15k: 'Growth' };
