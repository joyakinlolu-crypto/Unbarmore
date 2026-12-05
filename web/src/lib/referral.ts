// Mirrors the bot's REFERRAL constants (src/config/plans.ts) and the SQL minimum in migration 009.
// A test in the bot's test-suite fails if any of the three copies drift apart.
export const REFERRAL = { REWARD_NGN: 3000, REWARD_PCT: { monthly: 0.3, annual: 0.2 }, DISCOUNT_MIN_NGN: 1000, WITHDRAW_MIN_NGN: 1000 } as const;
export const WITHDRAW_MIN_REFERRALS = Math.ceil(REFERRAL.WITHDRAW_MIN_NGN / REFERRAL.REWARD_NGN);
/** What a referrer earns on a friend's first payment of `price` naira. Same as the SQL (migration 032). */
export const rewardFor = (price: number, interval: 'monthly' | 'annual'): number => Math.round(price * REFERRAL.REWARD_PCT[interval]);

export type WalletState =
  | { kind: 'pending' }
  | { kind: 'unlocked' }
  | { kind: 'locked'; referralsToGo: number; progressPct: number; canDiscount: boolean };

/** What the wallet card should show. Pure, so it is unit-tested. */
export function walletState(wallet: number, hasPendingPayout: boolean): WalletState {
  if (hasPendingPayout) return { kind: 'pending' };
  if (wallet >= REFERRAL.WITHDRAW_MIN_NGN) return { kind: 'unlocked' };
  return {
    kind: 'locked',
    referralsToGo: Math.ceil((REFERRAL.WITHDRAW_MIN_NGN - wallet) / REFERRAL.REWARD_NGN),
    progressPct: Math.max(0, Math.min(100, Math.round((wallet / REFERRAL.WITHDRAW_MIN_NGN) * 100))),
    canDiscount: wallet >= REFERRAL.DISCOUNT_MIN_NGN,
  };
}
