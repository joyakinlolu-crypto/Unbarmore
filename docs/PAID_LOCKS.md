# Paid-feature locks: never a dead control

**The rule.** Anything a plan does not include must say so, say which plan has it, and be one tap from the plans. A greyed-out control with no explanation looks broken (a free-plan owner could not change the video theme and did not know why).

## In the app (Settings)
- **Video studio theme** (free plan): a lock card, "Starter and Growth", what the paid themes are, and **Unlock on WhatsApp** (opens WhatsApp with `PLANS`). Trial and paid shops get the real options.
- **Google Sheets live sync** (anyone below Growth): a lock card, "Growth", what it does, and the same button.
- **What a paid plan unlocks** (free and trial shops only; hidden on Starter and Growth): every paid feature with a lock icon, grouped Starter then Growth, each naming what the free plan gets ("The free plan keeps 60 entries a month."), the real prices, and **See the plans on WhatsApp**. A trial shop is told some of it is already in the trial.
- The save action's refusal now also points to PLANS.

## It cannot overpromise
`web/src/lib/pricing.ts` holds the list (`PAID_FEATURES`). `src/tests/paidFeaturesMirror.test.ts` checks EVERY line against the real plan table (`PLANS`): the numbers (8 and 30 videos, 60 entries, 150 checks, 3 receipts, 3 flyers, 3 debts, 10 staff), who has the feature (Starter or Growth only) and the prices. A line added without a proof fails the test; a number that stops being true fails the test.

## To add a locked feature later
1. Add a line to `PAID_FEATURES` and its proof to `CHECKS` in the mirror test.
2. Where the control would sit, render `<PaidLock title plan bot>` for shops that lack it.

## Not changed
No plan, price, limit or payment behaviour changed. The WhatsApp walls (what the bot says when a limit is hit) are unchanged.
