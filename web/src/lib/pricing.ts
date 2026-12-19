// Mirrors PRICES_NGN / PLANS in the bot (src/config/plans.ts). A test in the bot's test-suite fails if these drift apart.
export const SITE_PRICES = {
  lite: { monthly: 5_000, annual: 50_000, scans: 25, flyers: 8 },
  starter: { monthly: 10_000, annual: 100_000, videos: 8 },
  growth: { monthly: 25_000, annual: 250_000, videos: 30 },
  tryVideo3: 1_500,
  trialDays: 14,
} as const;

/**
 * Is Lite on sale? A SECOND switch, on the website (Vercel: NEXT_PUBLIC_LITE_ENABLED=true, then redeploy), kept in step with LITE_ENABLED on the bot.
 * If the two ever disagree nothing breaks: a website Lite tap lands on the bot, which shows the plans that are really on sale.
 */
export const liteOnSale = (): boolean => (process.env.NEXT_PUBLIC_LITE_ENABLED ?? '').toLowerCase() === 'true';

/** The first message a visitor sends. A referral code (?ref=UNBAR-XXXX) rides along so the friend who shared the link is credited. */
export function firstMessage(ref: string | null | undefined, tag?: string | null): string {
  const code = (ref ?? '').trim().toUpperCase();
  const t = (tag ?? '').trim().toLowerCase();
  // #tag records where this person came from (the bot's WEEKLY report counts it): letters, numbers and dashes only, nothing injected.
  return `Hi Unbarmore${/^UNBAR-[A-Z0-9]{3,10}$/.test(code) ? ` ${code}` : ''}${/^[a-z0-9][a-z0-9-]{1,19}$/.test(t) ? ` #${t}` : ''}`;
}

/**
 * What a paid plan unlocks, shown (locked) to free and trial shops in Settings. The numbers mirror PLANS in the bot (src/config/plans.ts):
 * a test in the bot's suite (paidFeaturesMirror.test.ts) fails if a number here stops being true, so the app can never promise more than a plan gives.
 */
export interface PaidFeature { icon: string; title: string; detail: string; plan: 'Lite' | 'Starter' | 'Growth' }
export const PAID_FEATURES: readonly PaidFeature[] = [
  { icon: '🎬', title: '8 full sales videos a month', detail: 'The free plan makes 1 short preview.', plan: 'Starter' },
  { icon: '✍️', title: 'Unlimited entries', detail: 'The free plan keeps 60 entries a month.', plan: 'Starter' },
  { icon: '🛡️', title: 'Fake transfer checks', detail: 'Send a bank screenshot and I check it for tricks. 150 a month. Not on the free plan.', plan: 'Starter' },
  { icon: '🧾', title: 'Unlimited PDF receipts', detail: 'The free plan makes 3 a month.', plan: 'Starter' },
  { icon: '🖼️', title: 'Unlimited flyers', detail: 'The free plan makes 3 a month.', plan: 'Starter' },
  { icon: '📈', title: 'Sunday report of your week', detail: 'Sent to you every Sunday. Not on the free plan.', plan: 'Starter' },
  { icon: '🔔', title: 'Price-rise alert', detail: 'Tells you when restocking costs more than before, so you can raise your price in time.', plan: 'Starter' },
  { icon: '💬', title: 'Ask every customer who owes you for your money', detail: 'The free plan reminds you about your 3 biggest debts.', plan: 'Starter' },
  { icon: '🎨', title: 'Your own colour and video look', detail: 'Your brand colour on receipts, invoices and flyers, and a choice of video themes.', plan: 'Starter' },
  { icon: '🏷️', title: '30 videos a month with no watermark', detail: 'Your videos carry only your business.', plan: 'Growth' },
  { icon: '👥', title: 'Up to 10 staff numbers', detail: 'Your team records sales on WhatsApp, and you get an alert for each one.', plan: 'Growth' },
  { icon: '📊', title: 'Google Sheets live sync', detail: 'Every confirmed entry is added to your own sheet.', plan: 'Growth' },
];

/**
 * What Lite gives, shown only while Lite is on sale. Every line is proven against PLANS.lite in the bot's suite (paidFeaturesMirror.test.ts).
 * The first four are word-for-word lines Starter also has (SHARED_WITH_LITE), so Starter's list leaves them out when Lite is on.
 */
export const LITE_FEATURES: readonly PaidFeature[] = [
  { icon: '✍️', title: 'Unlimited entries', detail: 'The free plan keeps 60 entries a month.', plan: 'Lite' },
  { icon: '🧾', title: 'Unlimited PDF receipts', detail: 'The free plan makes 3 a month.', plan: 'Lite' },
  { icon: '💬', title: 'Ask every customer who owes you for your money', detail: 'The free plan reminds you about your 3 biggest debts.', plan: 'Lite' },
  { icon: '🔔', title: 'Price-rise alert', detail: 'Tells you when restocking costs more than before, so you can raise your price in time.', plan: 'Lite' },
  { icon: '🛡️', title: '25 fake transfer checks a month', detail: 'Send a bank screenshot and I check it for tricks. Starter has 150 a month.', plan: 'Lite' },
  { icon: '🖼️', title: '8 flyers a month', detail: 'Starter has unlimited flyers.', plan: 'Lite' },
];
export const SHARED_WITH_LITE: readonly string[] = LITE_FEATURES.slice(0, 4).map((f) => f.title);
export const LITE_NOT_INCLUDED = 'No sales videos, no Sunday report and no brand colour. Those are on Starter.';
