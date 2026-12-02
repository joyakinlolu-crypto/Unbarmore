# Adding a buyer's name to a sale that is already recorded

Branch `feature-add-buyer`. Needs **migration 028** (one new function) before the bot code is deployed.

## What the owner can do
1. **Tap 👤 Add buyer** under any confirmed sale that has no name, then send the name, or how many each if it went to several people:
   `Segun Obanla`  ·  `3 Segun Obanla, 2 Mrs Olanrewaju`  ·  `Sold 3 bottles to Segun Obanla and 2 bottle to Mrs Olanrewaju`.
2. **Type `BUYER Segun Obanla`** (or `BUYER 3 Segun, 2 Mrs O`, or `that was for Segun`) at any time within a day. A bare `BUYER` asks who.
3. **Do nothing special:** if new entries look like the buyers of the last unnamed sale (same item, named buyers, quantities add up to what that sale sold, within the hour), the reply says so and adds a third button **👥 Use as buyers**. Tapping it puts those names on the earlier sale and drops the duplicate entries, so nothing is counted twice. Tapping Confirm instead records new sales, as before. Nothing happens automatically.

## What it guarantees
- A sale that already has a buyer is **never overwritten** (refused).
- A split is **exact**: the parts add up to the original total and amount paid to the cent (the last part takes the remainder); quantities must add up to what was sold.
- Each customer's **total spent and debt** are raised exactly as confirming the sale would have done had the name been there from the start. Stock and revenue do not change.
- **Undo** (first 5 minutes) still works on a split sale and reverses every part.
- The whole change is **one atomic step** in the database; two taps at the same time cannot count a sale twice.
- Staff can only name buyers on **entries they logged**; they are told nothing about anyone else's sales.
- No AI reads the names: a clear parser, and when it cannot be sure it asks.

## Rollout (same careful way as the earlier release)
1. **Production database:** run `supabase/staging/71_production_release_028.sql` once. It stops and changes nothing if the database is not as expected, adds only the function `attach_sale_buyers`, and ends with three checks that must all say `true`.
2. **Then** merge and deploy the bot. (If the bot is deployed first, the buttons work but say "not switched on yet" until step 1 is done; nothing breaks.)
3. **Rollback:** redeploy the previous bot build. The function can stay (nothing uses it); to remove it: `DROP FUNCTION attach_sale_buyers(UUID, UUID, JSONB);`. Sales already named or split keep their names.

## Limits (deliberate)
- Sales older than a day cannot be given a buyer this way.
- A sale with several different items can be given ONE buyer for all of it, but not split between buyers (record those items separately).
- Names are matched exactly, ignoring case and spacing ("Segun Obanla" and "Segun Obalana" would be two customers), the same as when a name is typed with a new sale.
- A credit sale needs its buyer when it is recorded (the bot already insists), so this is meant for paid sales that were logged without a name.
