import { db } from '@/lib/supabase';
import { toRewardSummary, type RewardSummary } from '@/lib/referral';

export type ReferredStatus = 'paid' | 'using' | 'joined';
export interface ReferredShop { name: string; status: ReferredStatus }
export const REFERRED_ICON: Record<ReferredStatus, string> = { paid: '✅', using: '🟢', joined: '⏳' };
export const REFERRED_WORD: Record<ReferredStatus, string> = { paid: 'Paid', using: 'Using it', joined: 'Joined' };

/** Where a shop you brought has got to, with no money and no sales shown: paid for a plan, recording things, or just joined. Same rule as the bot (src/flows/referral.ts). */
export function referredStatus(r: { rewardPaid: boolean; paidNow: boolean; hasEntries: boolean }): ReferredStatus {
  return r.rewardPaid || r.paidNow ? 'paid' : r.hasEntries ? 'using' : 'joined';
}

export interface ReferralCardData { shops: ReferredShop[]; brought: number; paid: number; summary: RewardSummary | null; wallet: number; earned: number }

/** Everything the "Refer and earn" card and page show for one shop. Only this shop's own referrals; the other shops' names and a status, nothing else about them. */
export async function loadReferralCard(bid: string, walletColumn: number): Promise<ReferralCardData> {
  await db.rpc('release_due_referral_rewards', { p_business_id: bid });
  const [{ data }, sum] = await Promise.all([
    db.from('businesses').select('id, name, referral_reward_paid, subscription_tier, subscription_expires_at').eq('referred_by_business_id', bid).order('created_at', { ascending: false }).limit(200),
    db.rpc('referral_summary', { p_business_id: bid }),
  ]);
  const rows = (data ?? []) as { id: string; name: string; referral_reward_paid: boolean | null; subscription_tier: string; subscription_expires_at: string | null }[];
  let active = new Set<string>();
  if (rows.length) {
    const { data: tx } = await db.from('transactions').select('business_id').in('business_id', rows.map((r) => r.id)).eq('status', 'confirmed').limit(5000);
    active = new Set(((tx ?? []) as { business_id: string }[]).map((t) => t.business_id));
  }
  const PAID = ['lite', 'starter_5k', 'growth_15k'];
  const shops = rows.map((r): ReferredShop => ({ name: r.name, status: referredStatus({ rewardPaid: !!r.referral_reward_paid, paidNow: PAID.includes(r.subscription_tier) && !!r.subscription_expires_at && new Date(r.subscription_expires_at).getTime() > Date.now(), hasEntries: active.has(r.id) }) }));
  const summary = toRewardSummary((sum.data ?? null) as Record<string, unknown> | null);
  const wallet = summary ? summary.available : walletColumn;
  const earned = summary ? summary.available + summary.pending + summary.withdrawn + summary.payoutPending : walletColumn;
  return { shops, brought: shops.length, paid: shops.filter((s) => s.status === 'paid').length, summary, wallet, earned };
}
