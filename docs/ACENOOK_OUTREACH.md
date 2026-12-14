# Acenook outreach (Oyin Ado honey and EPO palm oil)

A second campaign on the same engine, with its own WhatsApp number, its own searches, its own spending limit and its own stats. Nothing is shared with Unbarmore's outreach except the Apify token and the server address. A phone number already held by either campaign (messaged, opted out, flagged as a bot) is never queued by the other.

## What it says (all plain text; prices as N7,000)
- **First message:** "This is Acenook. I found your business on Google Maps in {area}. We supply {Oyin Ado premium honey, straight from our beehives with nothing mixed in | NAFDAC approved EPO palm oil in ready packs, with no foul smell | both}." then ONE easy question about the customer's problem, asked as a question (honey: "do your customers ask for honey that is not mixed with sugar?"; palm oil: "do your customers complain about palm oil that smells when they cook?"), with 1) / 2) options. No price, no link.
- **Answer to 1 or 2 (or `REPLY n price`):** the price for THAT lead's product line, the delivery cost, "no minimum order" and how to order.
  - EPO palm oil, NAFDAC approved (No: SWZ-OG-01-1221-387L). One pack N40,000: 12 x 1 litre, 6 x 2 litres or 4 x 3 litres (12 litres in each pack).
  - Oyin Ado premium honey, unadulterated and straight from our beehives with nothing mixed in: 250ml N7,000, 500ml N12,000.
  - Delivery: N2,000 within Ibadan; Lagos N10,000 to the door or N5,000 to a motor park; other places confirmed by you.
- Follow-ups on day 3 and day 6, each with the STOP line. Every fact lives in `src/outreach/acenook.ts` (one edit changes every message).
- Claims made (as stated by the owner, who stands behind them): the palm oil is NAFDAC approved (number shown as printed) and has no foul smell; the honey is premium, unadulterated, nothing mixed in, straight from the beehives. Not claimed: any place of origin (where the farm is was not stated), "best", discounts, deadlines, organic or lab-tested.

## Turning it on (in this order)
1. Run `supabase/migrations/044_outreach_campaigns.sql` in the Supabase SQL editor (it adds a `campaign` column; every existing lead becomes `unbarmore`). Safe to run twice.
2. Merge and let Railway redeploy.
3. In Railway, add these variables one at a time (phone-friendly):
   - `ACENOOK_OPERATOR_PHONE`: the second WhatsApp number (the one you send FROM), e.g. 0812XXXXXXX.
   - `ACENOOK_TARGETS`: the searches, one per line, each ending with `| honey`, `| palm` or `| both`, for example `wedding list packers in Ibadan | both`.
   - `ACENOOK_APIFY_MONTHLY_CAP_USD` (default 3) and `ACENOOK_DAILY_BATCH` (default 15) only if you want other numbers.
   - `ACENOOK_OUTREACH_ENABLED` = `true` LAST.
4. From the second number, message the bot's number once (say `DROP`) so the 24-hour window opens, then `OUTREACH RUN` for the first search.

## Commands (from the second number only)
`DROP` · `SENT BATCH` · `REPLY 3 1|2|yes|who|how|price|no` · `ORDERED 3` · `BOT 3` · `STOP 5` · `NOWA 7` · `OUTREACH RUN` · `OUTREACH STATS` · `OUTREACH HELP`. The shop NAME works instead of the number (`Jady replied`, `REPLY Jady 1`, `Herbal Hub ordered`). Each number only ever sees and changes its own campaign's leads.

## Starting a new number safely
Start with 10 to 15 messages a day (the default is 15), 9 to 11:30 AM or 4 to 6 PM, spread over an hour or two. A new number that sends many first messages quickly is what WhatsApp blocks.

## Switching off
Set `ACENOOK_OUTREACH_ENABLED` to empty. Unbarmore's outreach is unaffected either way.

## Keeping the wrong market out
Searches like "wedding list packers" or "event planners" mostly return event halls and venues, which are the wrong market. When a search is read, any Google Maps listing whose category or name matches halls, venues, banquets, event planners, decorators, caterers, restaurants, hotels, lounges, clubs and similar is dropped, and the search report says how many were left out. Add more words in `ACENOOK_BLOCK_EXTRA` (comma separated, for example `school, clinic`). The Acenook drop shows each shop's Google Maps category beside its name so a wrong kind is seen at once.

Better searches (the shops that actually sell or pack these goods): supermarkets, provision stores, foodstuff stores, mini marts, health food stores, herbal medicine shops, gift shops, gift hamper shops.

