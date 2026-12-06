// Mirrors PRICES_NGN / PLANS in the bot (src/config/plans.ts). A test in the bot's test-suite fails if these drift apart.
export const SITE_PRICES = {
  starter: { monthly: 10_000, annual: 100_000, videos: 8 },
  growth: { monthly: 25_000, annual: 250_000, videos: 30 },
  tryVideo: 500,
  trialDays: 14,
} as const;

/** The first message a visitor sends. A referral code (?ref=UNBAR-XXXX) rides along so the friend who shared the link is credited. */
export function firstMessage(ref: string | null | undefined): string {
  const code = (ref ?? '').trim().toUpperCase();
  return /^UNBAR-[A-Z0-9]{3,10}$/.test(code) ? `Hi Unbarmore ${code}` : 'Hi Unbarmore';
}
