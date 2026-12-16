# The Lite plan (₦5,000 a month): base, built but OFF

Step 1 of 3 (the base). Nothing is offered or changes for any shop until `LITE_ENABLED=true`.

## What Lite is
₦5,000 a month or ₦50,000 a year (two months free). For one owner, at the lowest price:
- unlimited logging and voice notes, all debt reminders, unlimited receipts and quotes, the price-asked follow-ups, the price-rise warning, the daily notes;
- **25** transfer-alert checks a month, **8** flyers a month;
- NOT included: videos (a bought pack of 3 still works), brand colour and themes, the weekly Sunday report (it is a paid WhatsApp template), staff numbers, Google Sheets, the marketing calendar.
Starter (₦10,000, "Recommended") and Growth (₦25,000) are unchanged. The internal plan name `starter_5k` is historical (it is the ₦10,000 plan); the new one is `lite`.

## What this step contains
- `supabase/migrations/045_lite_plan.sql`: the database accepts `lite`; the hourly downgrade covers a lapsed Lite shop (3 days of grace, like the others); the referral reward (30% monthly, 20% yearly) applies to Lite.
- `src/config/plans.ts`: the plan, its limits, its price; ONE list of paid plans (`PAID_TIERS`, `isPaidTierId`, `PLAN_NAME`, `PLAN_RANK`) now used everywhere the code asks "is this shop paying?" (renewals, video lane, watermark, reports, admin, FIT, JOURNEY).
- `src/config/lite.ts` + `LITE_ENABLED`: the switch. While it is off, no Lite checkout can start (`createCheckoutLink` refuses); a payment already made is still honoured by the webhook.
- `src/services/paystack.ts`: Lite plan codes (`PAYSTACK_PLAN_LITE_MONTHLY`, `PAYSTACK_PLAN_LITE_ANNUAL`).
- Admin `GRANT PLAN 0801... lite 7` (bot) and the web admin "Give a plan free" can put a shop on Lite to try it.
- The website knows the plan name so a Lite shop never sees a blank badge.

## Not in this step (the next merges)
2. The flows and messages: upgrade walls, the PLANS menu with three plans (Starter "Recommended"), trial-end message with three plans, `PAY:lite:*` buttons, plan comparison text.
3. The website pricing page with three cards, the lock cards naming the right plan, the mirror test.
(The web admin metrics file still has old prices for Starter and Growth: it was like that before this change; Lite is added at ₦5,000.)

## Turning it on (when steps 2 and 3 are merged)
1. Run migration 045 in Supabase.
2. In the Paystack dashboard create two plans: Lite monthly ₦5,000 and Lite yearly ₦50,000. Put their codes in Railway as `PAYSTACK_PLAN_LITE_MONTHLY` and `PAYSTACK_PLAN_LITE_ANNUAL`.
3. Set `LITE_ENABLED` = `true`.
Rollback: empty `LITE_ENABLED`. Shops already on Lite keep it until it lapses.
