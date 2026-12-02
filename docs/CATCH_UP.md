# Catch-up pack: recording a day's sales late

For owners who record sales when they get home: 20 sales at night, from today or yesterday, with the right day, a receipt for each buyer, and correct stock.

## Slice 1: dates (branch `catchup-dates`)

**What the owner can do**
1. **Say the day in the message:** `Yesterday: sold 2 honey 7k to Ada` · `Sunday - sold …` · `28 Nov, sold …` · `sold 2 honey 7k on Monday` · `… 3 days ago`. A whole list under one day works (`Yesterday:` then one sale per line).
2. **Fix it on the card:** tap **📅 Change date**, or type `DATE yesterday` / `DATE Monday` / `DATE 28 Nov`. The whole waiting batch moves and the card is shown again.
3. After **Confirm**, the reply says `📅 Counted on Sunday 6 Dec, not today`, so a catch-up never looks like a lost sale (today's totals do not include it).

**Rules (deliberate)**
- Midday Lagos time (12:00) for any other day, so a sale can never slip over midnight. "Today" keeps the real time.
- Up to **14 days back**; future days and older dates are refused with the reason, and nothing is recorded (so a wrong month or year cannot rewrite the books).
- **One day per message.** Two different days in one message is refused ("send one day at a time").
- Day-first dates (`5/12` is 5 December).
- Only **waiting** entries can be re-dated. A confirmed entry has already moved stock and customer totals: `UNDO` (5 minutes) and record again with the day.
- The day **survives Edit** (the corrected entry keeps it), unless the new message names another day.
- Dates are read by plain rules, not AI; the date words are removed before the message goes to the AI. Questions that contain a day ("what did I sell yesterday") are left alone: the rest of the message must look like entries to log.
- **Owner only.** A staff member cannot back-date (command, button, waiting state and message all refused), so a sale cannot be moved out of the day it happened.
- Voice notes: say the day on the card (📅) because the day is only read from typed text.

**Database change (optional, recommended): migration 029**
`confirm_batch` used to set a product's price and "last sold" date from every sale in the order they were confirmed. With back-dated sales that let an older sale overwrite today's price and make a product that sold today look unsold (dead-stock list, flyer price). 029 changes only that function: "last sold" never moves backwards and the price comes from the latest-dated sale. Nothing else in the function changes, no table or data is touched, and it is safe to run twice. The bot works without it (the only effect is the price/last-sold issue above). Rollback: re-run `confirm_batch` from `005_true_profit.sql`.
