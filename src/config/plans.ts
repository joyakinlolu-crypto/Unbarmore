/** Single source of truth for tiers, caps and prices. -1 = unlimited. */
/** 'boost' is an EFFECTIVE tier only: a free shop with a live Boost pass is treated as 'boost' while it lasts. It is never stored in the database. */
export type Tier = 'trial' | 'free_limited' | 'lite' | 'starter_5k' | 'growth_15k' | 'boost';

/** Every plan a shop can pay for. ONE list, so "is this shop on a paid plan?" can never forget a plan (the internal names are historical: starter_5k is the 10,000 naira plan). */
export const PAID_TIERS = ['lite', 'starter_5k', 'growth_15k'] as const;
export type PaidTierId = (typeof PAID_TIERS)[number];
export const isPaidTierId = (t: string | null | undefined): t is PaidTierId => (PAID_TIERS as readonly string[]).includes(t ?? '');
/** Display names, and the order of the plans (a bigger number is a bigger plan). */
export const PLAN_NAME: Record<PaidTierId, string> = { lite: 'Lite', starter_5k: 'Starter', growth_15k: 'Growth' };
export const PLAN_RANK: Record<string, number> = { lite: 1, starter_5k: 2, growth_15k: 3 };
export type Metric = 'videos_used_this_month' | 'tx_logged_this_month' | 'ocr_scans_used_this_month' | 'pdf_receipts_used_this_month' | 'ceo_reports_used_this_month';

export interface PlanCaps {
  videos_used_this_month: number;
  tx_logged_this_month: number;
  ocr_scans_used_this_month: number;
  pdf_receipts_used_this_month: number;
  ceo_reports_used_this_month: number;
  voiceNotes: boolean;
  watermark: 'full' | 'subtle' | 'none';
  /** 'mini' = ~10-second preview video (cheaper to make); 'full' = the 15–18 second HD ad. */
  videoLength: 'mini' | 'full';
  themes: boolean;
  dailyCheckin: boolean;
  inflationShield: boolean;
  /** Quotes get a validity window ("price held for 3 days") + expiry nudges. Free plans still get a branded quote, with no expiry. */
  quoteExpiry: boolean;
  /** The month-by-month Nigerian marketing calendar (CALENDAR command and the 1st-of-month note). */
  marketingCalendar: boolean;
  outboundCeoTemplate: boolean;
  maxStaff: number;
  /** How many customers who owe money get a ready reminder when the owner says CHASE (-1 = everyone). The free plan sees the 3 biggest debts. */
  chaseDebtors: number;
  /** Template flyers a shop can make per calendar month (-1 = unlimited). Free to produce (no AI), so this is a clean upgrade lever. */
  flyers: number;
  sheetsSync: boolean;
  /** Your own brand colour on receipts, invoices and template flyers (Starter and Growth). Trial, free and Boost documents stay the default green. */
  brandColour: boolean;
}

export const PLANS: Record<Tier, PlanCaps> = {
  trial: {
    videos_used_this_month: 2, tx_logged_this_month: -1, ocr_scans_used_this_month: 10, pdf_receipts_used_this_month: -1, ceo_reports_used_this_month: 1,
    voiceNotes: true, watermark: 'full', videoLength: 'mini', themes: true, dailyCheckin: true, inflationShield: true, quoteExpiry: true, marketingCalendar: true,
    outboundCeoTemplate: true, maxStaff: 0, chaseDebtors: -1, flyers: 3, sheetsSync: false, brandColour: false,
  },
  free_limited: {
    videos_used_this_month: 1, tx_logged_this_month: 60, ocr_scans_used_this_month: 0, pdf_receipts_used_this_month: 3, ceo_reports_used_this_month: 0,
    voiceNotes: true, watermark: 'full', videoLength: 'mini', themes: false, dailyCheckin: true, inflationShield: false, quoteExpiry: false, marketingCalendar: false,
    outboundCeoTemplate: false, maxStaff: 0, chaseDebtors: 3, flyers: 3, sheetsSync: false, brandColour: false,
  },
  /** Free plan + a paid Boost pass: Starter-style everyday features for a few days. No included videos (bought credits still work) and no paid outbound messages. */
  boost: {
    videos_used_this_month: 0, tx_logged_this_month: 250, ocr_scans_used_this_month: 30, pdf_receipts_used_this_month: -1, ceo_reports_used_this_month: 0,
    voiceNotes: true, watermark: 'full', videoLength: 'mini', themes: false, dailyCheckin: true, inflationShield: true, quoteExpiry: true, marketingCalendar: true,
    outboundCeoTemplate: false, maxStaff: 0, chaseDebtors: -1, flyers: 8, sheetsSync: false, brandColour: false,
  },
  /**
   * Lite (5,000 naira a month): the everyday tools for one owner at the lowest price. No included videos (a bought video pack still works), no brand colour, no weekly
   * Sunday report (it is a paid WhatsApp template), no staff. A small number of transfer-alert checks, because that check is the headline trouble for shops that sell all day.
   * Not offered to anyone until LITE_ENABLED=true (see config/lite.ts).
   */
  lite: {
    videos_used_this_month: 0, tx_logged_this_month: -1, ocr_scans_used_this_month: 25, pdf_receipts_used_this_month: -1, ceo_reports_used_this_month: 0,
    voiceNotes: true, watermark: 'full', videoLength: 'mini', themes: false, dailyCheckin: true, inflationShield: true, quoteExpiry: true, marketingCalendar: false,
    outboundCeoTemplate: false, maxStaff: 0, chaseDebtors: -1, flyers: 8, sheetsSync: false, brandColour: false,
  },
  starter_5k: {
    videos_used_this_month: 8, tx_logged_this_month: -1, ocr_scans_used_this_month: 150, pdf_receipts_used_this_month: -1, ceo_reports_used_this_month: -1,
    voiceNotes: true, watermark: 'subtle', videoLength: 'full', themes: true, dailyCheckin: true, inflationShield: true, quoteExpiry: true, marketingCalendar: true,
    outboundCeoTemplate: true, maxStaff: 0, chaseDebtors: -1, flyers: -1, sheetsSync: false, brandColour: true,
  },
  growth_15k: {
    videos_used_this_month: 30, tx_logged_this_month: -1, ocr_scans_used_this_month: 500, pdf_receipts_used_this_month: -1, ceo_reports_used_this_month: -1,
    voiceNotes: true, watermark: 'none', videoLength: 'full', themes: true, dailyCheckin: true, inflationShield: true, quoteExpiry: true, marketingCalendar: true,
    outboundCeoTemplate: true, maxStaff: 10, chaseDebtors: -1, flyers: -1, sheetsSync: true, brandColour: true,
  },
};

/**
 * Voice notes on the FREE plan work, inside the plan's 60 logged messages (a voice note is a logged message like any other). Each one costs us a little to
 * transcribe even if the owner never confirms it, so the free plan is also limited per day. Starter and above are not.
 */
export const FREE_VOICE_PER_DAY = 10;

/** Business-advice chat on WhatsApp: replies per owner per day (keeps AI cost predictable; deeper help lives in the web advisor). */
export const ADVICE_PER_DAY = 20;

/** Free trial length. Applied when a business is created (the SQL column default of 7 days is overridden in code). */
export const TRIAL_DAYS = 14;

/** Mini preview video: ~10 s, at most 3 photos, ~13-word script. Fewer image-model calls + a shorter voiceover + a faster render = a fraction of the cost. */
export const MINI_VIDEO = { maxPhotos: 3, minSeconds: 8, maxSeconds: 12, words: '12–15' } as const;

export const PRICES_NGN = {
  lite: { monthly: 5_000, annual: 50_000 },
  starter_5k: { monthly: 10_000, annual: 100_000 },
  growth_15k: { monthly: 25_000, annual: 250_000 },
} as const;

/**
 * Boost pass for the free plan: pay a little, get Starter-style everyday features for a few days, pay again when it ends.
 * Priced so that using it all month costs MORE than Starter (₦500 a day = ₦15,000 a month; ₦400 a day = ₦12,000 a month vs Starter ₦10,000),
 * so a shop that uses it often is better off subscribing, while a shop that will never subscribe still pays us something.
 */
export const BOOST_PACKS = {
  BOOST1: { days: 2, ngn: 1_000, label: '2 days · ₦1,000' },
  BOOST2: { days: 5, ngn: 2_000, label: '5 days · ₦2,000' },
} as const;
export type BoostPackId = keyof typeof BOOST_PACKS;

/**
 * Included videos a shop can make per day. Applies to videos that come with the plan; a bought video credit is never blocked by it
 * (someone who pays for a video should get it). Protects the AI bill from one afternoon of regenerating.
 */
export const VIDEOS_PER_DAY = 2;

/**
 * The ONE pay-as-you-go offer: a "test pack" of 3 full HD videos with NO watermark, ₦1,500, paid once, no plan. One price is easier to say, to remember and to
 * sell than a ladder. Margin at today's estimates (≈₦200 AI cost a video, Paystack 1.5% and no flat fee under ₦2,500): about ₦870 a pack.
 */
export const VIDEO_CREDIT_PACKS = {
  BUYV3: { qty: 3, ngn: 1_500, label: '3 videos · ₦1,500' },
} as const;
export type VideoPackId = keyof typeof VIDEO_CREDIT_PACKS;
/**
 * Packs that were sold before the single test pack. They are no longer OFFERED anywhere, but a payment link made under the old prices may still be paid
 * after the change, and a paid charge must never be thrown away: the Paystack webhook still accepts these exact amounts.
 */
export const LEGACY_VIDEO_PACKS = [{ qty: 1, ngn: 500 }, { qty: 3, ngn: 1_200 }] as const;
/** The pack a paid charge matches: same quantity AND amount (within ₦1). null = not a pack we sold (tampered or underpaid). */
export const packFor = (qty: number, amountNgn: number): { qty: number; ngn: number } | null =>
  [...Object.values(VIDEO_CREDIT_PACKS), ...LEGACY_VIDEO_PACKS].find((p) => p.qty === qty && Math.abs(amountNgn - p.ngn) <= 1) ?? null;

export const METRIC_LABEL: Record<Metric, string> = {
  videos_used_this_month: 'sales videos',
  tx_logged_this_month: 'logged messages',
  ocr_scans_used_this_month: 'alert/receipt scans',
  pdf_receipts_used_this_month: 'PDF receipts',
  ceo_reports_used_this_month: 'CEO reports',
};

/**
 * Referral wallet rules — single source for the bot (the web app mirrors these in web/src/lib/referral.ts; a test keeps all
 * copies in sync, including the numbers hard-coded in supabase/migrations/009_referral_v2.sql).
 *
 * v2: ONLY the referrer is paid (the new shop gets its free trial; paying both sides doubled the cost and invited fake accounts),
 * the reward scales with the plan the referred shop buys, and one referral is enough to cash out.
 */
export const REFERRAL = {
  /** Paid to the REFERRER once, on the referred business's FIRST paid subscription: this share of what the plan was worth. Keep in sync with migration 032. */
  REWARD_PCT: { monthly: 0.3, annual: 0.2 },
  /** The headline number we quote: a Starter shop paying monthly (₦10,000 × 30%). */
  REWARD_NGN: 3000,
  /** Wallet money can discount the owner's own renewal, but only if they choose that (USE CREDIT). Cash is the default. */
  DISCOUNT_MIN_NGN: 1000,
  /** Cash payout unlocks here. */
  WITHDRAW_MIN_NGN: 1000,
  /** A reward is credited at once but cannot be withdrawn until this many days after the friend's payment (refund / chargeback window). Keep in sync with migration 033. */
  HOLD_DAYS: { monthly: 14, annual: 30 },
} as const;
/** The reward for a first payment worth `gross` naira. Matches the SQL: ROUND(gross × 30% monthly, 20% yearly). */
export const rewardFor = (gross: number, interval: 'monthly' | 'annual'): number => Math.round(gross * REFERRAL.REWARD_PCT[interval]);
/** What a referrer earns at list price. 0 for anything that is not a paid plan. */
export const rewardForTier = (tier: string, interval: 'monthly' | 'annual' = 'monthly'): number =>
  isPaidTierId(tier) ? rewardFor(PRICES_NGN[tier][interval], interval) : 0;
export const WITHDRAW_MIN_REFERRALS = Math.ceil(REFERRAL.WITHDRAW_MIN_NGN / REFERRAL.REWARD_NGN);
