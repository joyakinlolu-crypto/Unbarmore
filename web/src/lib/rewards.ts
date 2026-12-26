/**
 * Milestone rewards (approved): what each shop has EARNED, from its own records, with the rules that make them hard to fake. Pure.
 *   habit_week  recorded on 5 of its first 7 days (a day counts with at least 2 confirmed entries), for shops that joined in the last 30 days
 *   money_win   ₦50,000 of old debts collected, counting only payments made 3+ days after that customer was first recorded
 *   loyal_3m    3 monthly plan payments in a row (each within 40 days of the last), the latest within 40 days
 * One reward per shop per month; each milestone once ever. The founder approves each one in the admin.
 */
export type Milestone = 'habit_week' | 'money_win' | 'loyal_3m';
const DAY = 86_400_000, WAT = 3_600_000;
export const HABIT_DAYS = 5, HABIT_MIN_ENTRIES = 2, NEW_SHOP_DAYS = 30, MONEY_WIN_NGN = 50_000, DEBT_AGE_DAYS = 3, LOYAL_GAP_DAYS = 40, MONTHLY_MIN = 5_000, MONTHLY_MAX = 25_000;
export const MILESTONE_LABEL: Record<Milestone, string> = { habit_week: '🔥 Habit week', money_win: '💰 First money win', loyal_3m: '🙏 3 months paid' };
export const REWARD_LABEL: Record<Milestone, (tier: string) => string> = {
  habit_week: () => '2 free videos',
  money_win: (tier) => (tier === 'free_limited' ? '5 days of Boost' : '3 free videos'),
  loyal_3m: () => 'a free month',
};
const lagosDay = (iso: string) => new Date(Date.parse(iso) + WAT).toISOString().slice(0, 10);

/** Days in the first 7 with at least 2 confirmed entries. */
export function habitWeekDays(createdAt: string, entryDates: string[]): number {
  const start = Date.parse(createdAt), end = start + 7 * DAY, per = new Map<string, number>();
  for (const d of entryDates) { const t = Date.parse(d); if (t >= start && t < end) per.set(lagosDay(d), (per.get(lagosDay(d)) ?? 0) + 1); }
  return [...per.values()].filter((n) => n >= HABIT_MIN_ENTRIES).length;
}
/** Old debts collected: repayments made 3+ days after that customer was first recorded (so a debt typed and "paid" a minute later does not count). */
export function moneyCollected(repayments: { amount: number; at: string; customerCreatedAt: string | null }[]): number {
  return repayments.filter((r) => r.customerCreatedAt && Date.parse(r.at) - Date.parse(r.customerCreatedAt) >= DEBT_AGE_DAYS * DAY).reduce((a, r) => a + r.amount, 0);
}
/** The last 3 monthly plan payments in a row, the latest recent. */
export function loyalThreeMonths(payments: { amount: number; at: string }[], now = Date.now()): boolean {
  const monthly = payments.filter((p) => p.amount >= MONTHLY_MIN && p.amount <= MONTHLY_MAX).map((p) => Date.parse(p.at)).sort((a, b) => b - a);
  if (monthly.length < 3 || now - monthly[0]! > LOYAL_GAP_DAYS * DAY) return false;
  return monthly[0]! - monthly[1]! <= LOYAL_GAP_DAYS * DAY && monthly[1]! - monthly[2]! <= LOYAL_GAP_DAYS * DAY;
}

export interface RewardDue { id: string; name: string; tier: string; milestone: Milestone; detail: string; reward: string; amountNgn?: number }
export interface RewardFacts {
  id: string; name: string; tier: string; createdAt: string;
  entryDates: string[]; repayments: { amount: number; at: string; customerCreatedAt: string | null }[]; payments: { amount: number; at: string }[];
  given: { milestone: string; at: string }[];
}
/** Who earned what, and has not had it (or any reward in the last 30 days). At most one per shop: the biggest milestone first. */
export function rewardsDue(shops: RewardFacts[], now = Date.now()): RewardDue[] {
  const out: RewardDue[] = [];
  for (const s of shops) {
    if (s.given.some((g) => now - Date.parse(g.at) < 30 * DAY)) continue;
    const had = new Set(s.given.map((g) => g.milestone));
    const collected = moneyCollected(s.repayments), days = habitWeekDays(s.createdAt, s.entryDates);
    const pick: [Milestone, string, number?][] = [];
    if (!had.has('loyal_3m') && loyalThreeMonths(s.payments, now)) pick.push(['loyal_3m', '3 monthly payments in a row']);
    if (!had.has('money_win') && collected >= MONEY_WIN_NGN) pick.push(['money_win', `₦${collected.toLocaleString('en-NG')} of old debts collected`, collected]);
    if (!had.has('habit_week') && now - Date.parse(s.createdAt) <= NEW_SHOP_DAYS * DAY && days >= HABIT_DAYS) pick.push(['habit_week', `recorded on ${days} of their first 7 days`]);
    const first = pick[0];
    if (first) out.push({ id: s.id, name: s.name, tier: s.tier, milestone: first[0], detail: first[1], reward: REWARD_LABEL[first[0]](s.tier), ...(first[2] !== undefined ? { amountNgn: first[2] } : {}) });
  }
  return out;
}
