# Internal outreach engine (V1)

Finds Nigerian small businesses on Google Maps, cleans and de-duplicates their phone numbers, and hands the founder a short daily list of one-tap links. **The founder sends every message by hand from a separate WhatsApp Business number. The bot never messages a lead.** Off unless `OUTREACH_ENABLED=true`. Nothing in the product reads these tables.

## How a day works
- **5:30 AM**: one Google Maps search runs (the one searched longest ago), costing a few cents. New leads are cleaned and saved.
- **8:30 AM**: if you messaged the bot in the last 24 hours, the drop arrives; otherwise send **DROP** any time and you get it (same list if you ask twice). The 8:30 send only goes out inside the free 24-hour window, so it never costs a template.
- Each line is `3. Ade Pharmacy · Bodija https://<your server>/o/k7m2p9xa`. **Tap it, WhatsApp opens on that business with the right message typed, press send.** (The full address is never in the drop, which is why 20 to 50 leads fit in one message.)
- Then tell the bot: `SENT BATCH` (marks the ones you OPENED as sent; the rest go back in the queue), `REPLIED 3`, `STOP 5`, `NOWA 7`.
- **Follow-ups** appear in the drop on their own: step 2 on Day 3, step 3 on Day 6 (counting the day you sent step 1 as Day 1). Replied, signed up, opted out and no-WhatsApp leads never appear again.

## Choosing the searches (and learning which ones work)
A search is a trade plus a place, for example `fashion designers in Bodija Ibadan`. **Each search runs once and then rests 60 days**, because Google Maps returns the same top places for the same search every time (running it again would cost money and find nobody new). So the list of searches is your supply of leads: about 15 to 25 valid new leads per search, so 20 a day needs a new search most days. `OUTREACH RUN` runs one immediately.
Every lead remembers the search that found it, and `OUTREACH STATS` ends with a **By search** table (leads · sent · replied · signed up), so after the first couple of hundred messages you know which trades and areas to search more.

Starting guesses (not proven; the table above is how we find out), in the order I would test them:
1. `fashion designers in Bodija Ibadan` · 2. `fabric and lace shops in Ibadan` · 3. `hair salons in Ring Road Ibadan` · 4. `wig and hair extension shops in Ibadan` · 5. `cake and bakery shops in Ibadan` · 6. `caterers in Ibadan` · 7. `cosmetics and skincare shops in Ibadan` · 8. `provision stores in Bodija Ibadan`
Why these: owner-run, sell by WhatsApp chat, quote and sell on credit, so "who owes me", receipts and videos matter to them, and they are the kinds of shops Unbarmore's first users run. Why start in Ibadan: it is where you can follow up in person and in Yoruba.
What I would avoid: pharmacies (regulated, often staff-run with their own software), banks, hospitals, large chains, and expensive areas where businesses are larger and less short of cash-flow help. Add more areas as a search wins: `... in Dugbe Ibadan`, `... in Iwo Road Ibadan`, `... in Yaba Lagos`.

## When to send, and what to say when they reply
See `docs/OUTREACH_REPLIES.md`: send between 9 and 11:30 AM or 4 and 6 PM, never late at night, spread over an hour or two; the first message asks one easy question ("reply 1 or 2"), and the file has copy-ready replies for each answer.

## Commands (only from `OUTREACH_OPERATOR_PHONE`)
| You send | What it does |
|---|---|
| `DROP` | today's batch: new leads + follow-ups due |
| `SENT BATCH` | mark the links you opened today as sent; unopened ones stay queued |
| `SENT ALL` / `SENT 3 7` / `SENT k7m2p9xa` | mark everyone / those numbers / that code as sent |
| `REPLY 3 1` (also `2`, `yes`, `who`, `how`, `price`, `no`) | they answered: the bot returns the next message to send (with a tap link to their chat) and marks them replied; `no` also opts them out. `REPLY 3` alone lists the choices |
| `REPLIED 3` | they answered: stop follow-ups |
| `STOP 5 said no thanks` | they asked not to be messaged: never again (kept on the list so a later scrape cannot re-add them) |
| `NOWA 7` | not on WhatsApp |
| `OUTREACH RUN` | run one search now (answers at once, then messages you what it found and what it cost; same $5 cap, one at a time) |
| `OUTREACH STATS` | After-signup block (first confirmed entry within 7 days, still in first week, quiet), then Road to 1,000 (total shops, how many from outreach) and the funnel: Queued / Sent / Opened / Replied / Converted / Opted out / No WhatsApp, with rates |
Numbers mean the latest drop; codes work for any lead. Anything else you send goes to the normal bot as usual.

## Conversion
When the owner of a lead's phone number creates a shop (the first time they complete signup), the lead becomes `converted` and follow-ups stop. Give people this setup link when they reply (it is in every drop): `wa.me/<bot>?text=Hi Unbarmore #outreach`. The `#outreach` tag is saved on the shop like any other channel, so the weekly report counts it too.

## Setting it up (nothing here is switched on by merging)
1. Run migration **042** (two new tables) and then **043** (one new empty column), nothing existing is touched.
2. Create an Apify account, make a token, and **set a usage limit of $5 in the Apify console** (our own $5 monthly cap is counted by us, the console limit is the hard backstop).
3. Set these on the bot service (see `.env.example`): `OUTREACH_ENABLED=true`, `OUTREACH_OPERATOR_PHONE`, `OUTREACH_LINK_BASE` (the bot server's public address, no trailing slash), `APIFY_API_TOKEN`, `OUTREACH_TARGETS` (searches separated by `;`).
4. Message the bot once from the operator number so the 24-hour window is open, send `DROP`.
`OUTREACH_LINK_BASE` must be your REAL public address (Railway → bot service → Settings → Networking → Public Domain, with `https://` and no slash at the end), never the example from instructions. If it looks like an example, the drop says so at the top and uses long working links until you fix it.
Leave `VERIFIED_WIN_CLAIM` and `BATCH_DEADLINE_CLAIM` EMPTY until you have something real and true to put in them.

## Message rules (enforced by tests)
- No web address in any message body. Steps 2 and 3 end with "Reply STOP and I won't message you again." Wording varies a little per lead.
- No invented proof: the "someone recovered ₦X" line (step 2) exists only if `VERIFIED_WIN_CLAIM` is set; the "closing this week" line (step 3) only if `BATCH_DEADLINE_CLAIM` is set. Web addresses typed into either are removed.
- Step 2 offers the real trial (14 days).

## Privacy and platform safety
- A sole trader's business number is personal data under Nigeria's data protection law: opt-outs are kept forever (number only); everything else not answered or converted is deleted after `OUTREACH_RETENTION_DAYS` (90). The link page never shows a number and gives no redirect for inactive leads.
- Send from a WhatsApp Business app number that is NOT the Unbarmore bot line. Start at 20 a day. If people report you, WhatsApp can ban the number.
- There is no automatic "is this number on WhatsApp" check (WhatsApp offers none; unofficial checks risk bans). WhatsApp tells you on the first tap; use `NOWA`.

## Cost
Google Maps search ≈ a few cents per 40 places (not yet measured). Every run's cost is recorded in `outreach_runs`; a run that reports no cost is booked at its ceiling. The engine stops starting runs when the month's $5 is used.

## Watch it (read-only SQL)
```sql
SELECT status, count(*) FROM outreach_leads GROUP BY 1 ORDER BY 2 DESC;
SELECT date_trunc('day', started_at) AS day, query, items_found, leads_added, usd, status FROM outreach_runs ORDER BY started_at DESC LIMIT 20;
SELECT to_char(started_at, 'YYYY-MM') AS month, round(sum(usd), 2) AS spent FROM outreach_runs GROUP BY 1 ORDER BY 1 DESC;
```

## Not in V1
Instagram scraping (its terms forbid it and it rarely has phone numbers), automatic WhatsApp number checks, sending from a second API number (the sender is one function, `defaultSend` in `src/outreach/jobs.ts`; a dedicated number also needs a webhook routing guard because the main webhook does not filter by receiving number), a dashboard.

## Rollback
Set `OUTREACH_ENABLED` to empty and restart: everything stops. Revert the merge commit to remove the code; `DROP TABLE IF EXISTS outreach_runs; DROP TABLE IF EXISTS outreach_leads;` removes the data.


## Matching a signup to a lead
The setup link given by `REPLY n yes` is `wa.me/<bot>?text=Hi #outreach <code>`. `#outreach` counts the channel as before; the code ties the new shop to that lead even when the owner signs up from a different phone than the one on Google Maps (the phone match in `createBusiness` still runs first). The code is only read from a first message tagged `#outreach`; an unknown code, an opted-out lead or an already-converted lead is left alone.

## Loose wording, and the one check-in
- Commands also work typed loosely, for example "No 4 replied", "3 and 5 replied", "7 no whatsapp", "2 not interested", "3 sent". A message must contain ONE kind of action plus lead numbers and harmless filler words; any other word and nothing is guessed. If it looks like a command but is not understood, the bot answers with a hint instead of chatting.
- A lead who answered (`REPLY n 1|2|who|price`) but never asked for the link gets exactly one check-in, two mornings later, at the top of the drop ("Answered but no link yet"). It uses `next_followup_at` on a `replied` lead, so no migration. `SENT BATCH` (or `REPLY n nudge`) closes it; converting, opting out or `REPLIED n` cancels it.

## Names, and shops with an auto-reply bot
- Every command that takes a lead number also takes the shop's NAME (only among leads that were ever dropped or sent): `REPLY Jady 1`, `Jady replied`, `BOT Mobeth`, `Trends no whatsapp`. Matching ignores case and apostrophes and accepts part of the name; an exact name beats a longer one that contains it; two or more candidates are listed (with the last 4 digits of the phone and the code) and nothing is changed. A bare 1-3 digit word is always a drop number, never part of a name. `STOP <name>` is ours only if a messaged shop has that name, so "STOP reminders" still reaches the normal bot.
- `BOT n` (or name) = `opted_out` with reason `auto-reply bot` (same as `STOP n auto-reply bot`). `OUTREACH STATS` counts them.

## How the answers are written
`REPLY n 1|2|price` now give the problem, one small thing to try with their own numbers, and the tagged setup link in the SAME message (no "want the link?" question). The one check-in (two mornings later, only if they have not signed up) is "did you get a chance to try it?" with the link again.

## JOURNEY (Road to 1,000)
`JOURNEY` from the Unbarmore number: the day of the challenge, total shops and how many are new since the start, the last 24 hours / this week / the week before, how many new shops logged a real (confirmed) entry and how many pay, where they came from (the `#tag` they used; no tag = direct), the outreach funnel and the month's Apify spend (with cost per outreach signup), then two DRAFT posts (a daily line and a weekly recap) using only counted numbers. What only a person knows is left as `[brackets]`. From the Acenook number it shows that campaign's own run (sent, replied, ordered, spend).
Settings (all optional, in Railway): `JOURNEY_START_DATE` (default 2026-12-14), `JOURNEY_DAYS` (30), `JOURNEY_SPRINT_GOAL` (100), `JOURNEY_GOAL` (1000), `JOURNEY_NO_ADS=true` (only if no ad money was spent; the drafts say "without ads" only then). Everything is counted from each shop's own signup time, so no snapshots or migration are needed. Fake test numbers (2349000000...) are not counted.

## Forgot SENT BATCH? Nobody is messaged twice
Each drop link records when you OPEN it. When the next drop is built, every lead from an earlier drop whose link was opened on or after its drop day is counted as sent (dated to that drop day, so the day-3 and day-6 follow-ups are scheduled from when you really messaged them), and a line in the drop says so. Leads whose links were never opened go back in the queue as before. Opened one by mistake without sending? `UNSENT <name or number>` puts it back (its link-open is forgotten, so it is not counted again). Anyone you `REPLY` to, mark `REPLIED`, `STOP`, `BOT` or `ORDERED` is counted as sent too, so "Sent" is never smaller than "Replied". `SENT BATCH` still works and is still the cleaner habit.

## What a person sees after tapping an outreach link
A first message tagged `#outreach` (every setup link we hand out) skips the long welcome and the shop questions: two lines of welcome, then the task the link promised (profit link: "tell me your last sale"; owed-money link: "tell me who owes you"; quiet-customers link: "send me 3 customers who stopped buying"; the plain link: the pick-one menu). The shop questions are not asked first; the business name is still asked softly after their first result, as for everyone else. Every other first message (plain "Hi", `#fb`, LCCI, radio, a referral code) keeps the full welcome and its questions. Code: `shortWelcomeLines` in `lib/arrival.ts`, one branch in `onboarding()` in `workers/messageWorker.ts`.

## FIT: which shops actually use it
`FIT` (Unbarmore number) groups signed-up shops by what they sell (their own words, or for outreach shops the search and Google Maps category that found them) and counts real behaviour per group: shops that logged a confirmed entry, the average entries in their first 7 days, and how many were "steady" (used it on 3 or more different days in the first week). Judge by "steady", not by replies, and only once a group has about 10 shops.

## The free-receipt offer
`REPLY n fine` (for "all is well / not now") now offers a free professional receipt or invoice with a link that lands on "your first customer receipt" (log a sale, Confirm, then tap Customer Receipt). That first win is also reachable with a `#receipt` or `#invoice` tag.

## A fair share from every search
Today's new leads take turns between searches (oldest first within each), instead of strictly oldest-first. Without this, one big search used every drop for days before a newer search got a message, so kinds of shop could not be compared. With one search (or none recorded) it is plain oldest-first, as before.

## The follow-ups (day 3 and day 6)
- **Step 2 (day 3):** "Good morning {name}, Joy from Unbarmore again. No pressure." then ONE tip for the kind of shop (the same three troubles the first message asked about: for shops that sell all day, confirming transfer credit in the bank app, comparing new cost with old before selling, writing the day a customer promises to pay; for order-based shops, a dated balance on the receipt, noting who asked your price and when to check back, a receipt even for small jobs) and one line on what Unbarmore does about it, then "Reply YES and I will send the 2-minute link. It is free for 14 days." and the STOP line. The tip is chosen by the lead's code, so a lead always gets the same one and the three are spread across leads. Tips and offers live in `TIPS` in `outreach/scripts.ts`.
- **Step 3 (day 6):** "This is my last message, so I won't clog your DM." then one question: would a free 14-day test be useful? Reply YES and I will send the link. And the STOP line.
- A YES to either is `REPLY <shop> yes` (the setup link with their code); a NO is `REPLY <shop> no`.
- The old "we're currently onboarding 1,000 Nigerian business owners" line is gone: it was a goal, not a fact.
