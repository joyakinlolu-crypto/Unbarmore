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

## Slice 2: a receipt for everybody (branch `catchup-receipts`, built on slice 1)

**What the owner can do**
- After a batch of sales, tap 🧾 Customer Receipt → **📤 Send all**, or type `RECEIPTS` / `RECEIPT ALL`.
- The bot first **counts, and sends nothing**: "20 sales, 14 buyers and 3 with no name. That is 17 receipts." with **📤 Send all 17**.
- After that tap, it sends one PDF message per buyer (all of a buyer's lines on one receipt), one per unnamed sale ("Walk-in customer"), one after the other, with a progress line every 5, then a summary.

**Rules**
- This is the one place a single tap produces many messages (the owner asked for it and tapped it; each receipt is a normal document message inside the owner's 24-hour window).
- **Plan limit is checked first.** Free plan (3 receipts a month): it says "your plan has 2 free receipts left and this needs 17", offers **Send first 2** and **See plans**. A stale "Send all" tap can never exceed the plan. Receipts already made are sent again without using the allowance. Paid and trial plans are unlimited.
- If the allowance runs out part-way (another message used it), it stops cleanly and says where.
- A receipt that fails is named, the others continue, and its allowance is given back. Tapping Send all again does not charge the receipts already made twice.
- Up to 30 receipts at once (a message holds at most 25 entries); more is refused with a way forward.
- Staff: only entries they logged; receipts show no total balance (unchanged rules).
- The "which sale?" list now has pages: 9 sales and a **➡ Next** row per page (a last page that fits in 10 shows all), so no sale is out of reach. Before, only the first 10 of 20 could be chosen.

## Slice 3: name every line quickly (branch `catchup-lines`, built on slice 2)

**What the owner can do**
- After confirming a batch with unnamed sales, tap **👤 Add buyer** (or type `BUYER`). With 2 or more sales the bot lists them **numbered** (`1. 2 × Honey, ₦14,000 …`) and waits.
- Reply `1 Ada, 2 Femi, 3 Femi`, or one per line, or a range: `1-5 Ada, 6 Femi`. Also written `1. Ada`, `2) Femi`, `#3 Segun`.
- A single name for all of them still works (`Ada`).
- It can be done in several messages: the numbers never move when earlier lines were named (named lines stay in the list with ✅ and the name). After each reply it lists what is still without a name, with its original numbers.
- When every sale has a buyer it offers **📤 Send receipts** (slice 2).

**Rules**
- One atomic database call per line (the migration 028 function `attach_sale_buyers`, unchanged): a line that already has a buyer is never overwritten (reported as "Left as they were"), a line that fails is reported and the others still go through, and each customer's total and debt move exactly as if the name had been there from the start.
- Unreadable answers (a line that does not exist, two different names for one line, a name missing its number, a range written backwards) change nothing, say why, and keep waiting.
- A sale typed while it waits is logged as a sale, not read as names.
- Numbers mean the same line every time: pending entries are now stored one millisecond apart in the order typed (before, they shared one timestamp, so their order was not guaranteed). No database change.
- Staff can only name lines of entries they logged (unchanged).
- Needs no new migration: it uses 028, already in production.

## Fix: "2 days ago" was recorded as today

Phone test: "2 days ago" was saved as today because the day reader did not understand it and the bot quietly used today.
- The reader now also understands number words (*two days ago*), *2days ago*, *a week ago*, *the 5th*, *yesterday evening*, and a day at the end of the message.
- If the owner still wrote something that talks about a day we could not read (*last week*, *a few days ago*, *Tuesday*), the card says **"Was this sold today?"** and shows the owner's own words. Buttons: **Yes, today** (confirm) and **Change date**. Nothing is guessed.
- Staff are never asked (they cannot set a day). No code path changes the database.

## Taking your records out (EXPORT)

Owner-only. `EXPORT` sends one spreadsheet file (CSV; opens in Excel and Google Sheets) of every confirmed entry; `EXPORT MONTH` / `EXPORT WEEK` for a smaller one. Also understood: "download my records", "send me my data", "backup".
Columns: Date, Type, Item, Customer, Customer phone, Qty, Unit price, Total, Paid, Still owed, Paid by, Entered by. Up to 20,000 newest entries per file.
Safety: staff are refused; only this shop's confirmed entries; names that start with = + - @ are neutralised so a spreadsheet can never run them as formulas; no AI and no plan allowance used; no database change.

## Words that mean more than one thing: ask, don't guess

- **"balance"** (also "what is my balance", "my balance please", "bal"): asks *Which balance?* with three buttons: Who owes me / Cash today / This month. A named customer ("BALANCE Mama Tunde") still goes to that customer.
- **"clients to follow"** (also "who should I follow up", "who to call", "follow up list"): asks *Who do you want to follow up?* with Who owes me (chase messages) / Stopped buying (win-back messages).
- Owner only. No AI call, no database change.
- A buyer the AI wrote as "Unknown", "N/A", "customer", "walk-in" is no longer saved as a customer: the sale simply has no buyer.
- A shop whose saved name is a greeting (e.g. "Hi") no longer shows "Hi:" as the title of its figures; it shows "Your business:". (To fix the name itself: *RENAME BUSINESS Your Shop Name*.)

## Receipt with no customer name: ask first

Tapping *Customer Receipt* on a sale with no buyer name no longer makes the receipt straight away. It says "This receipt has no customer name", with **👤 Add buyer** and **🧾 Receipt anyway**. Nothing is made and no receipt allowance is used until the owner chooses. "Send all" is unchanged (it already says how many have no name, and it counts as the owner's choice).
## Bring your customers in (send a file)

Owner only. Send a **CSV or Excel (.xlsx)** file in WhatsApp: a column of names, and a column of phone numbers if you have them (headers like Name, Customer Name, Full Name, Phone, Mobile, WhatsApp, or first name + surname, or no header at all). I show what I read (new / already on your list / with phone / skipped / unreadable phones) and nothing is saved until you tap **Add**. **Undo** works for 10 minutes. Nobody is messaged and no money figure changes.
- People already on your list are never duplicated or renamed; a phone number in the file is added or updated for them (Undo restores the old one).
- Limits: 2 MB, 3,000 rows per file. Bigger lists: send in parts. An old `.xls` file or a product list gets a plain explanation.
- Saved in chunks of 200, so a big file does not time out.
- Not built yet: products, debts from a file, and reading a photo of a notebook page.

## Buyer's phone number, typed with the name

When naming a buyer (the *Add buyer* button, `BUYER …`, or the numbered list), the owner can add the number: *Segun Obanla 08031234567*, *Ada (0803 123 4567)*, or one per buyer: *1 Ada 0803…, 2 Femi 0805…*. The number is saved on that customer so they can be messaged and followed up. A number already saved is never overwritten (the owner is told how to change it); a number with no name asks for the name. Only Nigerian mobile numbers are recognised, so quantities and prices are never read as phones. The "no customer name" receipt question now says the same.

## Bring your products in (send a file)

Same as customers, owner only: send a CSV or Excel file with a header row like **Product, Price, Cost, Quantity** (also: Item, Selling Price, Cost Price, Buying Price, SP, CP, Qty, Stock, In Stock; any order; prices like ₦15,000, 15000 or 15k). A file with price/cost/quantity columns is read as products, anything with names and phones as customers.
- The preview says how many are new, how many are already on your list, and **how many would change** (the stock, cost or price in the file replaces what I have for those). Cost above price is flagged. Nothing is saved until you tap **Confirm**; **Undo** works for 10 minutes and puts every number back.
- New products get their own order code (UNB-XXX). A product already on your list keeps its name and code; only the numbers in the file are set, and a blank cell leaves that number alone.
- This only sets numbers: it is not counted as a sale or a purchase, so profit and cash figures do not change. Saved in chunks of 200; limit 2 MB and 3,000 rows per file.

## Web: Stock tab (Money → Stock)
Read-only products view in the web app: money sitting in stock (at cost), out of stock / running low (3 or fewer) / not moving (21+ days unsold, same rule as the bot's dead stock), profit % per item (flags selling below cost). Needs-attention items are listed first. Actions are WhatsApp deep links (Restock, `PROMO`, send a product file); no web edits, so the bot stays the single place that changes numbers. No DB change. Files: `web/src/lib/stock.ts`, `web/src/app/(app)/ledger/page.tsx`, `web/src/tests/stock.test.ts`.

## Web: logo + tappable records
Logo (same file as the app icons) now shows in the app header and on the login page. Each record under Money → Transactions opens on tap (native details element, no JS): what, type, date, customer, total, paid, still owed, plus Receipt, "Get payment reminders" (sends CHASE) and "Something wrong? Tell me" (opens WhatsApp). No DB change.

## Web: UX pass 1
Overview now leads with Today, then who owes you, then a slim "got back for you" strip (hidden until there is something to show; the big empty hero is gone). A floating green "Log" button on every page opens the bot. Loading skeleton while pages fetch (`(app)/loading.tsx`). Bigger tap targets (Remind, filter chips). No DB change.

## Web fix: Money filter buttons
The All / Sales / Expenses / Restock / Repayments buttons had labels and codes swapped (showed "sale", "debt_repayment" and linked to an unknown type, so tapping did nothing). Fixed; test pins labels, links and highlight.

## Web: Customers tab upgrade
Money → Customers: search by name or phone; filter buttons Everyone / Owing you / Gone quiet (30+ days, same rule as WIN BACK) with counts; owing sorted by biggest debt, quiet by biggest past spender; per-person WhatsApp button now opens a message that fits (debt reminder / win-back / thank-you); "Add phone number" for people without one; "get messages for all" buttons (CHASE / WIN BACK); "Download all customers (CSV)" (`/api/customers/export`, login required, Excel-safe, formula-injection guard). No DB change. Files: `web/src/lib/customers.ts`, `web/src/lib/csv.ts`, `web/src/app/api/customers/export/route.ts`.

## Notebook-photo import
Owner sends `IMPORT PHOTO` then a photo of a notebook page (customers, or a price/stock list), or sends a photo captioned "my customers" / "price list" / "notebook" (short caption, no prices, so product-video photos are never swallowed). The AI only transcribes (`readListPhoto`, text model with vision, NOT the photo-studio model, so the Gemini image quota does not matter): rows become a Name/Phone or Product/Price/Cost/Quantity table (`src/lib/listPhoto.ts`) and go through the SAME reader, preview, Confirm and Undo as a file. Because handwriting can be misread, the preview lists the first 15 lines to check. Amounts beside customer names are never saved (debts need a real sale); the owner is told to type "Femi owes me 14k". Owner only. Uses one photo-reading from the plan's OCR allowance, given back if nothing usable came out; free plan is pointed to the free file import. "Next photos are lists" lasts 3 minutes and ends at the first word or tap. No DB change. Not tested against live Gemini from the sandbox.

## Videos: no guessing, and a free fix
Problem seen on a real phone: a video for "Oyin Ado 500ml" said "skincare" (it is honey), and the owner's correction was read as a stock entry, so the photos had to be sent again (a second video charged).
1. **No guessing.** The script writer now SEES the first product photo and is told never to say what a product is made of, is for or does (no skincare / health / beauty / cure claims) unless the owner wrote it or it is readable in the photo; the old "one concrete benefit" instruction (which made it invent one) is gone. (`writeVideoScript`: `photo`, `about`.)
2. **Fix without re-uploading, free.** Every delivered video has a "✏️ Fix this video" button. Also typed: `FIX VIDEO <name>`, or, for 30 minutes after a video arrives, "it is Premium Honey, not skin care" / "wrong product". The owner types the right name (and optionally a few words about it after a comma); the SAME paid video is re-queued from the photos already uploaded and cleaned (`fixLastVideo`, `redo: true`). Nothing is charged; 2 free fixes per video (Redis counter), then it is a new video. The product is renamed (or pointed at an existing product with that name). If the remake cannot be made on its last attempt, the first video stays valid and nothing is refunded (`processVideo`). `created_at` restarts so the 3-hour stuck-video clean-up cannot cancel and refund a remake that is rendering.
3. A voice note while waiting for the name is asked to be typed; "never mind" cancels; a sale typed meanwhile is still a sale; a typed word while another step is pending (video details) belongs to that step. Staff need `make_video`.
No DB change. Files: `src/lib/videoFix.ts`, `src/flows/video.ts`, `src/workers/videoWorker.ts`, `src/services/geminiBrain.ts`.

## First-time experience: explain, then 3 quick questions, THEN the first win
Problem: a new person got "Welcome" plus an instant flyer task, and nobody asked what their business is or how they heard about us (the old "Who told you about Unbarmore?" step had become unreachable when the shop started being created on the first message). The team knew nothing about each signup before they were sent to flyers and videos.
1. **First message** says what Unbarmore is in 3 lines (record sales and see real profit; who owes you and the reminders; photos to flyers and videos), "14 days free, no card", and asks ONE thing: the business name. No flyer/debt task yet. (`introLines`)
2. **Q2: "What do you sell or do?"** Free text in their own words ("I dey sell honey", "na hair"), kept as typed (`parseAbout`). No category list, so nobody is forced into our words.
3. **Q3: "How did you hear about Unbarmore?"** Buttons Facebook / Radio / Skip, or type Instagram, TikTok, "a friend", or the business name / phone / code of the person who told them (they get thanked, same referral link-up as before). Skipped automatically when the link already told us (a tagged link such as #radio, or a UNBAR code), so it is 2 questions then, and the intro says so.
4. **Then the first win**, for the link they came from (flyer / debts / win-back) or, for a plain hello, the "what do you forget most?" buttons, now mentioning what they said they sell. (`firstWinLines`)
5. **Never a trap.** Every question has Skip (typed or button); an unusable answer is asked once more, then we move on; a sale typed instead of an answer is treated as real work and the questions are dropped; commands (MENU, HELP) still work; "Hi" at a question is not swallowed by the greeting; after 48 hours of silence the questions end. People still unnamed keep getting the soft name ask on their 2nd and 4th reply.
6. **The team can see it.** Admin command `NEW SHOPS [n]` (default 15, also "latest signups"): name, what they sell, how they heard, phone, how long ago, whether they have logged anything. `SOURCES` still gives channel totals.
**DB:** migration `030_business_profile.sql` adds `businesses.about_business` and `businesses.heard_from` (additive, safe twice). The bot works BEFORE it is run (the two writes are skipped quietly; the answers just are not saved, and NEW SHOPS says to run 030). Run it in Supabase before or right after deploying. Files: `src/lib/arrival.ts`, `src/lib/onboardingAnswers.ts`, `src/workers/messageWorker.ts`, `src/flows/sources.ts`, `src/flows/adminAlerts.ts`. Tests: `onboardingAnswers.test.ts`, `onboardingRouter.test.ts`, `arrival.test.ts`.

## Video delivery: say WHY, and never lose a paid video
Seen live: "Video made but the message could not be delivered" for a real shop. The alert gave no reason, and the shop had paid for a video it never received (no way to get it again).
1. **The alert now says why**, in plain words with WhatsApp's code: 24-hour window closed / number undeliverable / video file refused / access token expired (flagged as affecting EVERY message) / rate limit / network / unknown. (`src/lib/sendFailure.ts`; `sendReplyOutcome` in `messageWorker.ts` returns the reason, `sendReplySafely` is unchanged for everyone else.)
2. **The video is held and handed over automatically.** When WhatsApp refuses a finished video it is remembered (Redis `heldvideo:<phone>`, 14 days; the file stays in storage 45 days). The next time that person sends ANY message (which opens a fresh 24-hour window) the video is sent first, with "Sorry for the wait", the normal caption and the free Fix button, then their own message is answered as usual. Never re-rendered, never charged again. Dropped if the video was cancelled/refunded meanwhile or belongs to another shop. A failed hand-over is retried on their next 2 messages, then the admin is told once (and can `GRANT VIDEOS`). (`src/flows/videoDelivery.ts`, `src/lib/heldVideos.ts`; the video message itself moved to `src/lib/videoMessage.ts`, unchanged.)
3. **Small fix that goes with it:** the 30-minute free "fix this video" window now starts when the video is really delivered, not before it is sent.
No DB change. Limits: held videos live in Redis, so a Redis wipe loses the list (the video file is still in storage and the admin alert still fired). Not tested against live WhatsApp.

## Promoter pack
Each person who promotes Unbarmore gets their OWN tagged link, so you can see who really brings shops (and which of those use it or pay).
- Admin `PROMOTER Ada Obi` → tag `p-adaobi` (letters and digits only, at most 20 characters, same name = same link), the link `wa.me/<bot>?text=Hi, I want to try Unbarmore #p-adaobi`, and a ready-to-paste message for WhatsApp Status / groups / a friend ("Busy is not profitable… business assistant on WhatsApp… 14 days free, no card"). Only claims the bot really keeps.
- Admin `PROMOTERS [days]` (default 30): per promoter, signed up · started using it (at least one confirmed sale or expense) · paying. Channel tags (radio, fb…) and the fake test numbers are left out. This is the list to reward from.
- Arriving from a promoter link is recorded as the signup source (migration 017, already used by SOURCES) and then gets the normal welcome and 3 questions (question 3 is skipped: the link already says how they heard). No special first win.
- `docs/promoter-pack/qr-flyer1.png`, `qr-status.png`, `qr-radio.png`: QR codes for the flyer and two channels (open the bot's chat, tagged `#flyer1`, `#status`, `#radio`). Decoded back and checked to open the right links. Not scanned on a real phone from the sandbox: scan once before printing. Any other tag: ask for a QR for it.
No DB change. Admin only (customers and staff cannot reach it; tested). Files: `src/lib/promoter.ts`, `src/flows/sources.ts`, `src/flows/adminAlerts.ts`, `src/tests/promoter.test.ts`.

## Voice answers in setup + message spacing (branch fix/onboarding-voice-spacing)
Found by the stranger test (screen recording, 4 Dec): a voice note sent as the answer to setup question 2 was ignored (generic Hello), and blank lines in every bot message were dropped.
- **Voice during setup:** while someone is on any of the 3 setup questions, a voice note is transcribed (`transcribeVoice` in `geminiBrain.ts`, English/Pidgin/Yoruba/Hausa/Igbo) and handled exactly like a typed answer. Works on every plan (setup is not a paid feature). Nothing heard -> "Sorry, I could not hear that clearly" + Skip button, question stays open. A voice note that is really a sale leaves setup and goes to the normal brain.
- **Spacing:** `Reply.text('')` now keeps a blank line; `tidy()` collapses doubles and trims the ends. Affects ALL bot messages (the intended look was always there; it was being stripped).
- **Not tested live:** real Gemini transcription and real WhatsApp rendering. Rollback: redeploy previous build; no DB change.

## Setup question 2: "I sell ..." is an answer (branch fix/onboarding-sell-answer)
Stranger test #2 (4 Dec, 3:04pm): "I Sell radio air time for adverts" answered question 2 but was read as a SALE to log ("Tell me the item with a stock count or a price"), twice. Cause: the "is this a ledger entry?" check treats any "I sell ..." as a sale. At question 2 ("What do you sell?") "I sell/we buy ..." with no number is now the answer; a message with an amount ("I sold 2 lace for 40000") still leaves setup. Rollback: redeploy previous build; no DB change.
- **Services, not just stock:** setup question 2 examples now include a service (_braiding and makeup_); the first-win line shows _Did braids for Ada 15k_; the "item with a stock count" message now adds "No stock? If you sell a service, just say what you charge, e.g. Braiding 15k". Logging a service sale already worked (the brain treats sale = goods or services).

## Products, services or both (branch fix/onboarding-sell-answer)
- **New setup step:** after "what do you sell or do?", one tap: *3. Do you sell products, offer services, or both?* (buttons Products / Services / Both, or typed in any form, or a voice note). Setup is now 4 questions (3 when a tagged link or referral already says how they heard). Unclear answer: asked once more, then moved on without saving.
- **Used for:** the first-win example (stock example for products, "Did braids for Ada 15k" for services, both for both) and the third welcome button (services get *My profit* instead of *Stock & prices*).
- **Saved in** `businesses.business_kind` (migration `031_business_kind.sql`, optional: until you run it the answer is simply not saved and everything else works). Run in Supabase SQL editor: `ALTER TABLE businesses ADD COLUMN IF NOT EXISTS business_kind TEXT;`
- **Not done yet:** hiding stock/low-stock nudges for pure service shops (the data is there once 031 is run).
## Video speed (branch feat/video-speed)
- **Priority lane:** paying customers (Starter/Growth, or anyone who bought a video credit) are rendered before free-trial users; a free "Fix this video" remake goes one step ahead of its own group (`src/lib/videoLane.ts`, BullMQ `priority`, lower = first). Nobody is cancelled; free users just wait behind paid ones.
- **Honest wait message:** "N videos ahead" now counts only those that will really go before you. Free users who must wait are told paid plans go to the front (`PLANS`).
- **Real render times:** every finished render's seconds are stored in Redis (last 200). The wait estimate uses the real average once 3+ renders exist (2 min before that). Team command **VIDEO SPEED** shows average / slowest / longest, the line right now, and videos per hour per server. No database change. Redis is not permanent: after a Redis wipe the numbers restart.
- **Not changed:** `VIDEO_CONCURRENCY` (your Railway decision; raise only with more RAM, ~600 MB per render).
- Rollback: redeploy previous build.

## Service mode (branch feat/service-mode)
A shop that said "services" at setup (needs migration 031 run; until then nobody counts as a service shop) now never sees stock talk:
- The AI is told it holds no stock: supplies used up doing the work (hair, fuel, data) are filed as an **expense**, never a "restock" (so true profit stays right), and it never asks for stock counts or cost prices. "Both" shops: goods bought to resell = restock, supplies used in a service = expense.
- 7 AM morning note: no low-stock or running-out lines. Sunday report: no dead-stock line (so no "Clear dead stock" button).
- Asking "dead stock" / "stock left", tapping the Stock button, or the dead-stock promo gives a service-friendly answer (profit, who owes, win back).
- Products, both, or never answered: exactly as before.
- Not changed yet: the evening split still says "Restock %" for service shops (same setting, label only).
- Rollback: redeploy previous build; no DB change.

## Event kit (branch feat/event-kit)
- Bare **LCCI** (also "LCCI event", "LCCI member(s)", "LCCI expo") from a new person = the `lcci` signup source, like RADIO. A word inside a sentence ("my LCCI membership") is not counted. LCCI arrivals are greeted as event guests; the link already says how they heard, so setup is 3 questions.
- Team command **EVENT [tag]** (default lcci): signups, last 24h, started using it, paying, newest 15 (what they sell, logged or not), video line now. Fake test numbers excluded. Works without migrations 030/031 (shows names only).
- `docs/event-kit/`: `brochure-block.png` (print), `qr-lcci.png`, `README.md` (brochure line, 90-second talk, event-day and follow-up plan).
- The `LINKS` suggestion for lcci is now "Hi, I am from the LCCI event #lcci" (the old text said "Member Test").
- No DB change. Rollback: redeploy previous build.
## 7 AM note: "Nothing was recorded yesterday" was wrong (branch fix/morning-nothing-entered)
Complaint: she entered products the day before and the morning note still said nothing was recorded. Two real causes in the code:
1. Entering/updating a **product list** (stock, cost, price) is deliberately "not a sale or a purchase", so it is not a transaction, and the note only counted transactions.
2. A sale/expense she logged but never tapped **✅ Confirm** on stays `pending_confirm`, and every total (and the morning note) counts only confirmed entries.
Now the note says which it is: "You updated N products yesterday... not a sale" (and asks for the sale), or "Nothing was *confirmed* yesterday: N entries are waiting for your ✅ Confirm" (also shown when other sales were confirmed). Truly nothing still says "Nothing was recorded yesterday." No DB change. Rollback: redeploy previous build.

## 9 PM confirm reminder (branch feat/confirm-reminder)
Entries logged but never confirmed are invisible to every total, so a forgotten tap silently lowers true profit. The existing 9 PM check-in (same single message, still only inside the free 24-hour window, still owners on plans that get the check-in) now:
- says "⚠️ N entries you logged are waiting for your ✅ Confirm... not in your sales or profit", and if nothing at all was confirmed today it says "Nothing is *confirmed* yet today" instead of the untrue "nothing recorded today";
- adds a **✅ Confirm latest** button (the normal `TXC:<batch>` confirm, so receipts, stock warnings and everything else behave exactly as a normal confirm); if several batches wait, the rest follow the next evening;
- ignores entries made in the last 10 minutes (someone still mid-entry) and anything older than 36 hours.
No extra message is sent (so no extra Meta cost) and there is no DB change. Rollback: redeploy previous build.

## Same name, different grades: no false price warning (branch fix/variable-price)
Cord Lace sells at several prices under one name. Every entry got "usually sells at ₦16,000 each, but this entry has ₦4,000". Now `sellsAtManyPrices` (priceWarning.ts) stays silent when the same item shows 3+ different prices (highest at least 1.25× the lowest) in the same message or in her last 60 days of sales. One-price items still warn. No database change. Rollback: redeploy the previous build.

## Unit check: "at the rate of 16,000" for all, or for each? (branch feat/unit-check)
Any shop that sells by a measure (yards, kg, litres, crates) says "4 yards at the rate of 16,000", and the bot always read it as 16,000 for all four. Three general changes, none tied to one shop, no setup question:
1. The confirm card now shows the price per unit: `4 × Cord Lace — ₦16,000 (₦4k each)`.
2. `src/flows/unitCheck.ts`: if the per-unit price is far below anything THIS shop charged for the item in the last 90 days (needs 2+ past sales), but the figure said is a normal one-unit price, the card asks "for all 4, or for each?" and the third button becomes 🔁 *Each, not total* (button `TXP`). Silent for graded stock (wide price band), one-unit sales, too little history.
3. The button multiplies the still-waiting line (only pending, only this business); a part payment stays as said. Confirm keeps exactly what was said.
No database change. Rollback: redeploy the previous build.
## Sales are paid unless the owner says otherwise (branch fix/paid-by-default)
A voice note "I sold 4 yards of cord lace at 20,000. Another 3 yards for 10,500…" came back as four entries "paid ₦0, ❓ who owes", asking for a customer name. Nobody said anyone owed. Now `src/lib/paidByDefault.ts` runs in code before the entry is drafted: a sale with paid 0 becomes paid in full unless the owner's own words mention owing, balance, credit, deposit or paying later. The prompt says the same. Rollback: redeploy the previous build; no database change.
## "Nothing recorded" also ignored customers added (branch fix/morning-customers-added)
Real screenshot (4 Dec): at 8:03 PM she added a customer ("1 customer on your list") and at 9 PM and 7 AM the bot still said "nothing recorded". A customer is not a sale, but it is work. The 7 AM note and the 9 PM check-in now say what she did ("You updated 3 products and added 1 customer yesterday. That is not a sale, so no sales were recorded.") and ask for the sales. Truly nothing still says "nothing recorded". Builds on the earlier products/unconfirmed fix. No DB change. Rollback: redeploy previous build.
## 7 AM note: thumbs-up and hints (branch feat/morning-praise)
When yesterday had confirmed sales, the morning note now also gives (all from her own records, no AI, no cost, same every time):
- a **thumbs-up** compared with her own usual day (average of the 7 days before): above (shows the real ₦ difference), steady, or slower (never scolded: "every business has those, today is a new chance"); a new shop with nothing to compare gets a plain well done; a day with only spending logged is thanked for that and asked for sales;
- on **Mondays**, last week's sales against the week before (up / steady / down, kindly worded);
- **1-2 hints**: push yesterday's best seller (with the exact flyer command and its real unit price), and thank yesterday's customers and ask each to tell one friend. A service shop is told to post a photo of its best work instead (never "push a product").
Files: `src/lib/morningPraise.ts` (pure, tested), `src/flows/morning.ts`. No DB change. Rollback: redeploy previous build.

## WEEKLY growth report, admin only (branch feat/weekly-report)
`WEEKLY [weeks]`: signups by week and source, registration (proxy), activation with each component, never-confirmed, trial/paid/Starter-Growth/lapsed/revenue. Read-only (selects only), no migration, no config, no change to onboarding, payments or trials. Definitions: `docs/WEEKLY_REPORT.md`. Rollback: redeploy the previous build; nothing to undo in the database.

## Plans clarity: shorter PLANS, plan card after payment, watermark note, "just trying" options (branch feat/plans-clarity)
From the owner's screen recording (6 Dec): the PLANS message was long (over WhatsApp's 1,024-character limit, so it was cut off), and nothing clearly proved the plan had changed.
- **PLANS** is now ~470 characters, spaced, with the "Choose plan" list right after it. The list also offers **Try 1 video ₦500 / Try 3 videos ₦1,200** (already existed, were hidden) and, on the free plan, **Boost 2 days ₦1,000 / 5 days ₦2,000**. No new price points were added.
- **Plan card** (`src/lib/planCard.ts`), sent after payment and on `MY PLAN`: plan, Monthly/Yearly, active-until date, "8 HD videos every month" (30 for Growth), no watermark, what is unlocked. `I HAVE PAID` shows the same card instead of the raw plan id.
- **Watermark**: Starter videos are now clean like Growth (`src/lib/watermark.ts`, one rule for the renderer and the message). Starter receipts, invoices and flyers keep the small Unbarmore invitation. A free/trial video's delivery message now says it has the watermark and has a "Remove watermark" button; one-off bought videos carry a small mark.
- No database change. Rollback: redeploy the previous build.
- Merge note: `src/server.ts` also changes on `feat/referral-hold` (neighbouring lines): resolve by keeping both.

## Natural-looking photos, words to post, and "Real photos" (branch feat/natural-photos)
From a real video (6 Dec, palm oil): the photo model rebuilt the bottle on a marble-and-brass set, so it looked AI-made, and the oil changed colour from one scene to the next.
- **Photo prompt rewritten** (`src/services/imageStudio.ts`): the product must stay pixel-faithful (exact colour of liquids, label, cap, count of items), the result must look like a real photograph (no glow, no CGI, no heavy contrast) and the scenes are plain. Theme names: *Natural (default)*, *Shop shelf*, *Daylight* (the stored values did not change, so no migration). Unverified until a real video is made: prompts only reduce, not remove, the chance of drift.
- **Two messages on delivery** (`src/lib/videoMessage.ts`): (1) the video with ONLY the words to post as its caption, built without any AI call from the video's hook, product, price, delivery text and the shop number (`src/lib/videoPost.ts`); (2) a short message with the buttons *Fix words*, *Real photos* and (free plans) *Remove watermark*.
- **Real photos** (`REAL PHOTOS`, `USE MY PHOTOS`, or the button): remakes the same video from the owner's original photos with no AI edits. Free, uses one of the 2 free fixes, product name unchanged.
- No database change. Rollback: redeploy the previous build.
## Referral reward: 30% of the first payment monthly, 20% yearly (branch feat/referral-30-20)
Referrer earns, once, on the friend's FIRST paid subscription: 30% if they pay monthly, 20% if yearly, of what the plan was worth (cash + any wallet used). List prices: Starter ₦3,000 / ₦20,000, Growth ₦7,500 / ₦50,000. A founding ₦15,000 Growth pays ₦4,500. Still: only the referrer is paid, ₦5,000 minimum payment, ₦1,000 cash-out minimum, cash by default.
- **Migration 032** replaces ONLY the reward line of `apply_subscription_payment` (diff against 020 is exactly that line). NOT applied to production; needs approval. Rollback: run migration 020 again.
- Code: `REFERRAL.REWARD_PCT`, `rewardFor`, `rewardForTier(tier, interval)` in `src/config/plans.ts`; mirrored in `web/src/lib/referral.ts`; texts updated on the bot's REFER screen, the withdraw screen and the web Settings page.
- **Order matters:** apply 032 in Supabase FIRST, then merge/deploy the code (bot on Railway, web on Vercel). Code before the migration would promise 30/20 while the database still pays ₦2,000/₦5,000.
- Not included (not approved): payout hold, monthly payout cap, referral prompts after the first sale / profit view / payment.

## Referral withdrawal HOLD + refund/chargeback protection (branch feat/referral-hold, stacked on feat/referral-30-20)
A referral reward is credited at once but marked **pending**: 14 days after the friend's payment if monthly, 30 if yearly. Pending money is NOT in `businesses.referral_wallet_ngn` (which stays the *available* balance that WITHDRAW and the renewal discount read), so withdrawal rules, the ₦1,000 minimum and cash-by-default are unchanged. `release_due_referral_rewards()` moves due rewards into the wallet exactly once (hourly cron, and on REFER / WITHDRAW / web Settings).
- **Migration 033** (run AFTER 032; NOT applied to production): new columns on `referral_ledger` (hold_state held|released|reversed|review, available_at, payment_reference), table `payment_reversals`, functions `apply_subscription_payment` (reward now held), `release_due_referral_rewards`, `reverse_referral_reward`, `apply_payment_reversal`, `settle_payment_reversal`, `close_referral_review`, `referral_summary`. No existing row is updated: old rewards/balances behave as before.
- **Refund / chargeback / reversal** (Paystack `refund.*`, `charge.dispute.*` webhooks, additive branch in `handlePaystackEvent`): open refund or dispute freezes release; refund processed while held → reward cancelled; after release → taken back from the wallet; if the money was already withdrawn or used → flagged `review` + admin alert, wallet never negative. Partial refunds and resolved disputes wait for a person: admin `REVERSAL <payment ref> REVERSE` or `KEEP`. Late/duplicate/out-of-order events are ignored by rank; a refund that arrives before its payment makes the reward born reversed.
- **Recovery when already withdrawn** (`review`): (1) deduct from the referrer's future rewards (reject their next pending payout with REJECT, then re-credit net), (2) ask for the money back, (3) write it off and close with `SELECT close_referral_review('<ledger id>', 'note')`.
- **UNVERIFIED:** only the `refund.pending` payload was seen in Paystack docs; dispute payload shapes and the other refund events must be confirmed on a Paystack TEST webhook before relying on them. An unrecognised refund/dispute payload raises an admin alert rather than being ignored.
- **Not covered:** the friend's own wallet portion used at checkout is not auto-restored on refund; Paystack subscription cancellation/failed-payment events are still not acted on.
- **Order:** (1) apply 032, then 033 in Supabase; (2) merge and deploy the bot (Railway) and web (Vercel); (3) add the refund/dispute events to the Paystack webhook if not already sent. Code before 033 is safe (release/summary calls fail quietly), but the old function would still credit rewards straight to the wallet. **Rollback:** `SELECT release_due_referral_rewards(NULL, 'infinity');`, then `DROP FUNCTION apply_subscription_payment(UUID, UUID, TEXT, TEXT, NUMERIC, NUMERIC);`, then re-run 032, and redeploy the previous build. (032 alone fails after 033: the return type changed.)
## Trial-ending, renewal and failed-renewal reminders (branch feat/renewal-reminders)
Daily 10:00 job (`renewal-reminders`). Stages: trial 3 days / 1 day before the end; paid plan 3 days before renewal; paid plan past its end during the 3 grace days ("your renewal did not go through"). A granted plan nobody paid for is treated as a trial ending. Sent ONLY inside the free 24-hour window (outside it nothing is sent or claimed, so a later day can still reach the shop), once per stage per expiry date (`outbound_log`), skipped for REMINDERS OFF, fake numbers and the admin. Messages show only counted figures (entries, sales, money owed, entries still waiting for Confirm) and lead with the yearly plan (2 months free, no monthly debit to fail). It does not change the plan, trial, payment or downgrade logic. No migration, no config. Rollback: redeploy the previous build.

## Website landing page at unbarmore.com (branch feat/landing-page)
Before: `/` redirected straight to the login page, so anyone who followed "unbarmore.com" from a video watermark, receipt or PDF landed on a login screen.
- `web/src/app/page.tsx` is now a public one-page site: promise, a "saw our video? start here" strip, 3 steps, what you get, the two prices plus the ₦500 single video, FAQ, and a sticky "Start free on WhatsApp" button on phones. Logged-in owners are still sent to the dashboard. Indexable by Google (the rest of the app is not).
- The green button opens WhatsApp with "Hi Unbarmore". `?ref=UNBAR-XXXX` on the link adds the referral code to that first message, so a referrer can share `unbarmore.com/?ref=THEIRCODE`.
- Prices live in `web/src/lib/pricing.ts`; a bot test fails if they drift from `src/config/plans.ts`.
- No database change, no bot change. Needs on Vercel: `WHATSAPP_DISPLAY_NUMBER` set (already used by Settings) and the domain `unbarmore.com` attached to the web project.
- Not built: tracking which visitors come from a video vs elsewhere (needs a different first message per source and a counter).
- Landing copy v2 (same branch): story-led. Headline "Stop losing money you have already earned", a "9 PM, did you make money today?" scenario (labelled "Picture this": an example, not a customer testimonial), before/after, the ₦100,000-assistant comparison against Starter ₦10,000, a "Nothing to lose" box (14 days, no card, never locked out) and an objection FAQ. Claims to confirm before merging: "A part-time assistant ... ₦100,000 a month or more" (a general comparison, not a guarantee), and "first record in about a minute".

## Voice everywhere it can be, and website plan buttons (branch feat/voice-and-landing-buttons)
- **Voice note that says a command word** ("plans", "my plan", "refer", "statement", "balance", "boost", "buy videos", "withdraw", "win back", "menu", "help") now runs that command (`src/lib/voiceCommand.ts`). Only short phrases (6 words or fewer), only that fixed list: nothing that deletes, changes settings or pays out can be started by something misheard (WITHDRAW still needs the bank details typed).
- **A brand-new person whose first message is a voice note** now gets "I got your voice note! Answer these quick questions first (you can answer by voice too), then send it again" above the welcome, instead of a silent welcome.
- **Still typing-only, on purpose or by design:** bank account details for a payout (safety), the product name when fixing a video (a voice note cannot be turned into a name safely), and, on the FREE plan after the trial, voice notes altogether (`PLANS.free_limited.voiceNotes = false`: a deliberate upgrade lever, see report; not changed).
- **Website:** the Starter and Growth cards now have "Start free, then choose …" buttons, and an "Already using Unbarmore? Open my plans" link that opens WhatsApp with PLANS (where the Paystack link is made). Every landing button tags the first message (`#web`, `#web-starter`, `?src=flyer` → `#flyer`) so the WEEKLY source table counts it. No database change.

## Invoices were our quietest flagship: now said out loud (branch feat/invoice-spotlight, stacked on feat/voice-and-landing-buttons)
The invoice system (voice or typed request → branded PDF with logo, RC number, contact, validity date, payment plan and due dates; part-payments tracked; "Mark paid" books the sale; expiry reminders on Starter and up) was mentioned once, as a small card. Now: a landing-page section "A proper invoice in one voice note" with a worked example and an invoice row in before/after; a Starter bullet on the PLANS message; an invoice line in the welcome message. Copy only, no logic or database change. Not claimed because it is not built: automatic reminders when an instalment falls due (only validity-expiry reminders exist).

## SERIOUS: Edit lost the entry, and RECEIPT sent the wrong customer's receipt (branch fix/edit-keeps-entry-and-receipt)
From a real conversation (7 Dec, a ₦6M land sale on instalments): the bot asked "who is the customer?", the owner tapped Edit and typed the name. Edit had already thrown the entry away, and the lone name was read as "add a customer", so the sale vanished. Then "Receipt" returned the last CONFIRMED sale from 28 Nov (another customer, Mama Tunde): the wrong receipt, to the wrong person.
- **A lone name completes the waiting entry** (`attachBuyerToPending`): after Edit, or typed straight away within 15 minutes, for an entry that owes money and has no customer. Same entry, same Confirm button, nothing undone, no AI call.
- **Edit never deletes first.** The old entry is replaced only once a real corrected entry exists. If the reply is not an entry (a name, "ok", chat), the entry stays waiting and the owner is told ("your entry is still waiting", with Confirm / Edit).
- **RECEIPT with no name:** a newer entry still waiting for Confirm wins ("your latest entry, 1 × Land for …, isn't confirmed yet", with a Confirm button). If the newest confirmed sale is more than 20 hours old it is NAMED first ("Your latest confirmed sale is Mama Tunde, 28 Nov. Is that the receipt you want?") and sent only on "Yes, this one". `RECEIPT <name>` is unchanged.
- **"Clarification needed owes ₦5.5m"** was a placeholder shown as a debtor: now "❓who owes".
- No database change. Rollback: redeploy the previous build. Test file: `src/tests/editNameAndReceipt.test.ts` replays the recording.
- **Not changed (worth a decision):** a ₦6M land sale on a monthly plan is recorded as one sale with the balance as a debt (₦5.5M). That works for tracking, but the instalment schedule ("₦350k each month end") is not stored with it, so nothing reminds the owner month by month. Invoices with payment plans do carry the schedule (see the invoice section), so for deals like this the owner should make an invoice.
## Invoice payment-plan reminders (branch feat/instalment-reminders)
Correction to an earlier note: once a part-payment is recorded, the balance already becomes the customer's debt with the NEXT instalment's due date, and the 7 AM note already follows it up. The real gap was before that: an invoice with a plan whose deposit / first instalment is due (or late) and was never marked paid. Now the 7 AM note says "Mama Tunde's deposit on INV-014 (₦50,000) was due 2 days ago and is not marked paid", then asks "Did Mama Tunde pay the deposit? Say INV-014 PAID 50k". Rules (`instalmentsDue` in `src/lib/quote.ts`): open invoices with a plan only; nothing for an invoice made today (Lagos date); nothing for a deposit not yet due; nothing more than 30 days late; most overdue first, at most 2 lines; all plans, not just Starter. No database change.
- **Still not handled:** a plan with 3+ instalments. After the second payment the debt keeps the old due date (the plan lives on the closed invoice, not on the customer). Fix needs the debt-payment path to look the plan up; left out to avoid touching how debts are settled.

## Several sales for different people: names first, receipts after (branch fix/multi-buyer-receipts)
Seen live (7 Dec): sales for several people, the owner named only one, and receipts were made anyway (or one name was put on every sale).
- **One bare name for several unnamed sales is asked about, never guessed.** "Ada" on 3 unnamed sales now answers: "Did Ada buy all of them? Reply *ALL Ada*, or name each with its number: *1 Ada, 2 Femi, 3 Femi*", lists the numbered lines, changes nothing, and says no receipts are made until every sale has the right name. A single unnamed sale still takes one name as before. (This was the way a whole entry could end up on one customer.)
- **Receipts for several people check the names first.** "Send all", "RECEIPTS", or "Different customers" on an entry where some sales have no buyer now lists the unnamed sales and offers 👤 *Add names* or 🧾 *Receipts anyway* (once). One named buyer's receipt (their own button) is not held up by the others.
- No database change. Rollback: redeploy the previous build. Tests: `src/tests/multiBuyerReceipts.test.ts` (9, with three deliberate breaks caught); five older test files were updated because they asserted the old "unnamed goes straight to a receipt" behaviour.

## Website plan buttons for people who already have an account, and a clearer "test it" offer (branch feat/web-plan-intent)
Real tap (7 Dec): the Starter button on the website opened WhatsApp as "Hi Unbarmore #web-starter"; because the owner already had an account the bot answered with its ordinary hello and ignored the plan they had chosen.
- A returning customer who taps the Starter or Growth button now gets "You picked Starter: ₦10,000/month or ₦100,000/year. How do you want to pay?" with Monthly / Yearly / See all plans, i.e. two taps to the Paystack link. Someone already on that plan or higher is told so and shown their plan card. New people still get the normal welcome and free trial (the tag is saved as before).
- **"Test it first"** is now a visible box on the website (not a small line): "Make 3 videos for ₦1,200, no plan, pay once". The plans list in WhatsApp leads with "Test: 3 videos" (₦1,200) before "Test: 1 video" (₦500). Prices are unchanged: ₦1,200 leaves more after the payment fee (₦500 loses about a fifth to it) and 3 videos shows real results.
- No database change. Rollback: redeploy the previous build (bot and web).

## Free-plan walls say what they cost THEM, and free voice notes work (branch feat/personal-walls)
Step 1 of the free-to-paid review. No database change.
- **Limit messages are personal** (free plan only; `src/lib/walls.ts`). At the 60-message cap: "You've used all 60 messages this month (about 2 a day). Starter: unlimited logging, by text or voice note." and, when more than 3 people owe money: "5 people owe you ₦200,000. The free plan writes reminders for your 3 biggest. Starter writes all 5." Receipt and Sunday-report limits have their own wording. Paid plans keep the standard wording. Staff are never shown the owner's debts.
- **Voice notes now work on the free plan,** inside the 60 messages (a voice note counts as a message), with a limit of 10 a day (`FREE_VOICE_PER_DAY`) because each transcription costs a little even if never confirmed. Starter and up: no limit. The trial-ended message, the Boost description and the tests were updated to match.
- The CHASE message for free shops already named the naira behind the lock; unchanged.
- Rollback: redeploy the previous build.

## Staff question: find the owners Growth is for (branch feat/staff-question)
Step 2 of the free-to-paid review.
- **Asked once** (again after 30 days if unanswered), in the 7 AM note's follow-up slot, to an owner who has **5 confirmed sales** and is not on Growth: "Does anyone else sell for you, like an attendant or a family member? If yes, I can report every sale they record straight to you." Buttons: 👥 Yes, I have staff / 🙋 Just me. At most one follow-up question a morning (the video-result question goes first).
- **Yes** → saved, then: "That is exactly what Growth is for: up to 10 people record sales from their own WhatsApp, every sale they record is reported to you, with a nightly summary. They cannot see your profit, your debts or your customers' balances." with a Growth pay button. **Just me** → saved, one line, no pitch. Growth owners are told how to add people (`ADD STAFF`).
- **`STAFF`** (or `MY STAFF`) gives the same explanation any time.
- **PLANS leads with Growth** for an owner who said yes (and says why); unchanged for everyone else.
- **Migration 034** (`supabase/migrations/034_has_staff.sql`, NOT applied to production): one nullable column `businesses.has_staff` ('yes' | 'solo'). The bot works without it (the question is asked and answered, the answer just is not stored), so the code and the migration can go live in either order. To see the answers: `SELECT has_staff, count(*) FROM businesses GROUP BY 1 ORDER BY 2 DESC;`. Rollback: `ALTER TABLE businesses DROP COLUMN IF EXISTS has_staff;`.
- Claim kept honest: staff alerts go to the owner at once when the owner's 24-hour WhatsApp window is open and are held for the next message otherwise, so the wording says "reported to you", not "instantly".
## ONE test offer: 3 videos, no watermark, ₦1,500 (branch feat/single-test-pack)
Replaces the ₦500 single video and the ₦1,200 three-pack. One price to say and remember; the bought videos are clean (no watermark), so a ₦1,500 test shows the real difference.
- Margin at today's estimates (≈₦200 AI cost a video; Paystack 1.5% and NO flat ₦100 under ₦2,500): ₦500 pack leaves about ₦290, ₦1,200 pack about ₦575, ₦1,500 pack about ₦870 (58%). **Correction:** an earlier message said the ₦500 payment loses ₦107 to Paystack. That was wrong: the ₦100 flat fee does not apply under ₦2,500, so the fee on ₦500 is about ₦8. The reason for the change is the video's AI cost, not the fee.
- **Safe change:** old payment links (₦500 for 1, ₦1,200 for 3) still credit correctly if paid after the change (`LEGACY_VIDEO_PACKS`, `packFor`); an old "Buy 1 credit" button in an old chat now opens the ₦1,500 pack. Nothing new offers the old prices.
- Where it shows: plans list row "Test: 3 videos", BUY VIDEOS, the video-limit message, the flyer upsell, help text, the website's "Want to test it first?" box and FAQ.
- Bought videos used to carry a small watermark; now none. Starter and Growth videos are clean as before; free-trial videos keep the big mark.
- No database change. Rollback: redeploy the previous build (bot and web).

## 9 PM money check in plain words, and it no longer calls unpaid money profit (branch fix/evening-plain-words)
Real screenshot (7 Dec): a ₦6,000,000 land sale with ₦500,000 paid showed "Sales ₦6,000,000 · Profit up to ₦6,000,000 · Money received ₦500,000", then a paragraph about "Set-aside".
- New `src/lib/evening.ts` keeps three things apart: **Sold today** (the price), **Money you received** (what arrived, with old debts paid shown separately) and **Still owed to you from today**. Profit is only shown as a plain figure when costs are known, with "only ₦X of today's sales has come in" when part is unpaid; when costs are missing it says so and shows how to add one (_lace costs me 15k_), instead of "up to ₦6,000,000".
- The put-aside split (restock / rent and tax / you) is now shown ONLY when the profit is really in hand; otherwise: "Put money aside when the rest is paid".
- Waiting-entries and drawer-count lines rewritten in short sentences; the title "Cash-in-hand check" is now "today's money".
- Not changed: the morning note and the web pages still use the older "Sales … Profit" line (same idea, worth the same treatment).
- No database change. Rollback: redeploy the previous build.

## Inquiry notebook: people who ask your price and do not buy (branch feat/inquiry-notebook)
Lost inquiries are lost money, and a shop with many inquiries and few sales gets nothing from an ordinary bookkeeping app.
- **Telling it:** by voice or text, "Chinedu asked for 3 bags of rice, I told him 30k each" / "Mama Ngozi asked about the lace, she will decide Friday" (new AI intent `RECORD_INQUIRY`; a person must be named; anything with money received is still a sale). Saved as open with a follow-up day (the day the owner said, else 2 days later). One short reply, with a 🗑️ Remove button. Staff cannot add inquiries.
- **Follow-up, inside the 7 AM note (no extra WhatsApp message):** "Chinedu asked about 3 bags of rice (₦30,000), 2 days ago", "Message Chinedu today", and a tap-to-send link that opens the owner's own WhatsApp with a polite message ready (wording 1 at day 2, wording 2 three days later; if no number is saved the text is shown to copy). After two follow-ups and 5 more days of silence the inquiry is closed as "no answer". A nudge counts as shown only once the note really went out.
- **Closing:** recording a sale to the same person (same name, or the same first name when one side gave only a first name) turns it into a win, with one line in the sale confirmation. `WON name` and `DROP name` do it by hand (only when an open inquiry has that name; otherwise the message goes to the AI as before). `INQUIRIES` lists what is open with the links and last week's results.
- **Showing what it is worth:** on Mondays the note adds "Inquiries last week: 6 asked, 2 became sales (₦85,000), 3 got no answer (about ₦120,000)".
- **Asking at the right moment:** the 9 PM message now asks on Mondays, Wednesdays and Fridays "Did anyone ask your price today and not buy?", and the "nothing recorded today" message asks "Did you sell anything, or did anyone ask your price?". Both live inside messages already sent.
- **Migration 036** (`supabase/migrations/036_inquiries.sql`, NOT applied to production): table `inquiries`. Until it exists the bot says "Inquiries need a quick update" (and tells the admin once a day); nothing else is affected. Rollback: `DROP TABLE IF EXISTS inquiries;`.
- Not built (decision for later): limits on the free plan (none now: measure first), a Sunday-report line (that message is a fixed template), auto-detecting inquiries from forwarded chats (the bot cannot read the owner's chats).

## Forward a customer's message: it becomes an inquiry (branch feat/forward-as-inquiry, builds on the inquiry notebook)
- **Ways in (nobody has to know how to screenshot):** (1) **forward** the customer's message (text, or their voice note) to the bot; (2) a **screenshot** of the chat, if they can take one; (3) copy and paste it; (4) tell it by voice or text as before. A **name is never required**.
- **A forwarded message** goes straight to the AI router with a note that it is something someone else wrote (it is never run as a command, never answers a question the bot is asking, never becomes a sale). If it is clearly a customer asking, it is saved as an inquiry (`forwarded`, with what they wrote kept), with ONE reply: "Saved: someone asked about … I will remind you Wednesday", a **reply the owner can send** (the AI's draft may only use facts the customer wrote: an invented price, discount or deadline is replaced by a safe reply), "Who is this? Optional", and a Remove button.
- **If the bot is not sure what was forwarded** (a thank-you, a complaint, a customer saying they have already paid, anything unclear) it **asks**: "Is this from a customer asking about something you sell?" with ✅ Yes, an inquiry / ❌ No, ignore it. What was forwarded is kept 2 hours so "Yes" saves it without forwarding again. A forwarded bank alert still goes to the alert check.
- **Naming later (optional):** after "Who is this?" a typed name, a number, or both ("Chinedu 0803 123 4567"), or a **shared contact card**, goes to that inquiry (30 minutes; a stricter "is this a name?" check so "what is my profit today" is never taken as one). Nameless inquiries are followed up in the morning note as "Someone asked about …" with the message ready to copy (no number, so no tap-to-send link), and are never closed by a guess when a sale is recorded.
- **Migration 036 was changed before being applied** (names optional; `snippet` and `forwarded` columns). It is still NOT applied to production, so nothing needs undoing.
- **Not covered yet:** several forwarded PHOTOS at once are treated as product photos for a video (as before); matching a payment alert to a prospect; matching a nameless inquiry to a later sale by item.
## Feedback: ask at the right moments, send every answer to the admin (branch feat/feedback)
- **When it asks (in the 7 AM note's follow-up slot, after the video question and the staff question, so never more than one extra question a morning):**
  - **Day 7**, a shop that has used it (3+ confirmed entries): "How is it helping you so far?" 👍 Well / 😐 Okay / 👎 Not much. Okay or Not much asks one follow-up ("What is the one thing that would make it better? Send a voice note or type it.").
  - **Day 7-20**, a shop that has not started: "What is getting in the way?" ⏰ No time / 🤔 Not sure how / ❌ Not for me. "Not sure how" teaches the one thing to do (a voice note); "No time" suggests one voice note at the end of the day; "Not for me" asks why.
  - **Day 21+**, a free shop that has used it: "What one thing would make it worth paying for?" (voice notes, chasing debts, videos, staff reporting, invoices and receipts, nothing yet). Paying shops are not asked this.
  - Each question is asked **once ever**; nothing in the first week or after day 60; owners who said REMINDERS OFF are not asked. Anyone can type `FEEDBACK` (alone, or with the message in it) at any time. A voice answer is transcribed. A sale typed meanwhile is logged as a sale.
- **Every answer goes to the admin phone at once** ("📝 Feedback · … Acenook (trial, day 9, …1234) …the words"). While the admin's 24-hour WhatsApp window is closed it is held and delivered with the missed alerts, never lost. `FEEDBACK LIST [n]` (admin) shows the latest.
- **Migration 035** (`supabase/migrations/035_feedback.sql`, NOT applied to production): table `feedback`. The bot works without it (answers still reach the admin; only `FEEDBACK LIST` needs it). Rollback: `DROP TABLE IF EXISTS feedback;`. Read it: `SELECT created_at, stage, rating, choice, message, tier FROM feedback ORDER BY created_at DESC LIMIT 50;`
- Note: on the first morning after deploy every shop already 7-60 days old is due one question (each is asked once). Expect a small wave of answers that day.

## Cash in hand, not money promised (fix/cash-in-hand)
Morning note, confirmations, profit answers, daily push and the weekly report now lead with money RECEIVED. Credit shows as "still owed (sold ₦X)". Profit counts only the paid share ("Profit so far"). Fully paid days read exactly as before. No database change. Rollback: revert the merge commit.

## Cash statements and charts (fix/cash-statements-charts)
PDF statement (and its download): "Money received" leads, credit shown as "Sold on credit, still owed", profit counts only the paid part ("Profit so far"). Charts: the money line and "this period vs before" count money received per day (incl. old debts paid); best days / best sellers / best customers are labelled "(sold)" and stay on sold amounts. No database change. Rollback: revert the merge commit.

## Phase 1: honest numbers and claims (fix/honest-numbers)
- "Money got back" is gone. Debt payments the owner RECORDED are the headline; the margin protected by price updates is a separate line labelled "an estimate, not cash". They are never added.
- Profit rule (one rule everywhere, bot + web): every sale has a cost → profit; 10% of sales or less without a cost → "up to ₦X" + a note; more than 10% → NO profit figure, only "I can't calculate your actual profit yet. Please add the cost price of the goods you sell."
- CHASE says "reminder prepared", not "reminded" (a prepared link does not prove the owner sent it).
- Claims corrected: reminders are prepared for the owner to send; screenshot checks flag suspicious screenshots and do not verify transfers; Growth vs Starter video wording fixed (both clean; Growth also drops the Unbarmore mark on receipts, invoices and flyers); welcome message leads with the outcome.
- No database, payment, price, trial, onboarding-routing or scheduled-job change. Rollback: revert the merge commit.

### Phase 1 follow-up (approved rules)
- Profit rule is now by the VALUE of sales: exact when every sale has a cost; "up to ₦P (between ₦(P−U) and ₦P)" only when unpriced sales U ≤ 5% of sales AND ≤ 25% of the profit shown AND profit is positive; otherwise no profit figure.
- "Cash left" is gone everywhere. One line: "Money in minus money out (as recorded)" and "This is not your bank or cash balance." (money received − running costs − stock bought).
- "Priority help" removed from the Growth plan card and the landing page (no such service exists).

## Phase 2: faster first wins and value-based upgrade moments (feat/phase2-first-wins)
- A (routing): campaign tags choose the first win (#debt, #flyer, #status-debt, #status-sales, #winback); the whole tag is kept as the channel; unknown tags get the one-tap choice.
- B: the business NAME is asked after the first win (soft ask on the 3rd and 6th reply after onboarding). Receipts and invoices ask for the name first if it is still missing. Questions before the first win: what you sell, products/services, (how you heard).
- C: upgrade moments, each inside a message sent anyway: after the 2nd trial video; after the first recorded debt payment (trial/free only, once); a "your first days" summary in the 7 AM note on trial days 3-6 (once, counted figures only). Entries are never blocked.
- E: `limit_hits` (migration 037, NOT applied until you say "Run 037"): one row per shop, limit and day. The WEEKLY report shows, per week and source, how many shops hit a limit in days 1-3 and how many of those paid. The bot works without the table.
Rollback: revert the merge commit; for 037, `DROP TABLE IF EXISTS limit_hits;`.

## Phase 2 step D: your own brand colour (feat/brand-colour)
- Starter and Growth: BRAND COLOUR <royal blue | navy | gold | red | green | wine | orange | purple | black> (typed, or by voice) sets the colour of receipts, invoices and template flyers. RESET goes back to green. Trial, free and Boost documents stay green; a saved colour is kept and returns on upgrade. A colour named for one flyer ("navy") still wins for that flyer.
- Nine pre-checked colours (all WCAG AA, enforced by tests). AI-designed flyers, videos and statements keep their own look.
- Needs migration 038 (nullable `businesses.brand_color` with a CHECK of the nine keys). NOT applied until you say "Run 038". Without it, BRAND COLOUR says it could not save and documents stay green.
- Rollback: revert the merge commit; `ALTER TABLE businesses DROP COLUMN IF EXISTS brand_color;`

## Photo-then-flyer, and Nigerian typing habits (feat/photo-then-flyer)
- A photo sent on its own is kept for 10 minutes (media id only, nothing stored; never a bank alert or receipt). "Make flyer with this" typed next uses it, or asks for the name and price. A lone photo now gets "Got your photo. What should I do with it?" with a Make-a-flyer button.
- Name and price: "#4500" (naira as hash), "4,500/-", "4k per lit", "4 thousand", "2 million" are read correctly; no stray #, / or unit word stays in the product name. "#5000" is never a campaign tag.
- No database change. Rollback: revert the merge commit.

## Photo race and AI flyer (fix/photo-race-ai-flyer)
- A photo with no words is remembered the moment it arrives (not after the 8-second wait for more photos), so words typed right after can use it; the photo's own "what should I do with it?" is skipped once a typed request used it.
- "AI flyer <name> <price>" typed after a photo, or at the "name and price?" step, goes to the AI-poster flow (1 video credit), never to the video flow or the free template.
- No database change. Rollback: revert the merge commit.

## What to post with the flyer (feat/flyer-post-text)
- A flyer (template or AI poster) now arrives as two messages, like a video: the picture with the words to post as its caption (headline, product, price, how to order; plus the tappable Make-yours-free line on plans whose flyer carries the Unbarmore footer), then the how-to message. Built from the owner's own facts, no AI call.
- "Premium", "Pro", "Designer" inside a product name no longer trigger the AI poster or get stripped from the name; only "AI flyer", "flyer ai", "premium flyer" style requests do.
- `Reply.followUp()` lets any message be followed by others, sent in order, each at most once.
- No database change. Rollback: revert the merge commit.

## Safer photo-to-catalogue import (feat/catalogue-photo-import)
- A photo of a PRODUCT list (`IMPORT PHOTO`, or a photo captioned "price list") now opens a line-by-line review instead of the old replace-everything preview. Nothing is saved until the owner taps Save. A customer-list photo and the Excel/CSV import are unchanged.
- Every line is New (will be added, with the photo's stock), Already on your list (its STOCK IS NEVER CHANGED; a different price or cost is shown old → new with the percentage, and is only used if the owner types APPLY n), or Held (not saved until checked): hard to read, cost above price, a price under ₦50, a price 20× away from the middle of the page, a name nearly the same as one on the list (SAME n / NEW n), or the same name twice on the page. Changes of 30%+ are flagged "big" and APPLY ALL never accepts them.
- Typed per-line control while the review is open (30 minutes): `FIX 3 price 18k` (name, cost, stock for new lines), `REMOVE 4`, `OK 5`, `APPLY 3` / `APPLY 3 price` / `APPLY ALL`, `KEEP 3`, `SAME 6`, `NEW 6`, `SHOW`. Owner only; staff words are never taken over; with no review open nothing is intercepted.
- On Save every product is read again: a product whose price/cost changed since the photo, a name that was added since, or a product deleted since is skipped and reported, never overwritten. Only the fields the owner approved are written; stock is never written for an existing product. Undo (10 minutes) restores price, cost and previous cost and removes the added products.
- The supplier or heading on the page is shown during review only. It is never written to the database; the temporary review record in Redis (30 minutes) is removed when the owner saves or cancels.
- Past sales keep the cost they were sold at (proved on a real PostgreSQL). One long-standing rule still applies: sales that never had a cost get the new cost when a cost is first set; the review says so on that line.
- Messages: the review is one long plain message (WhatsApp cuts button messages at 1,024 characters) plus a short second message with Save / Cancel; each edit answers with one short message.
- No database change, no new setting. Cost: still one photo-reading from the OCR allowance, given back if nothing usable is found.
- Rollback: revert the merge commit (the review record is temporary and expires on its own).

### Catalogue import: controlled release (same branch)
- `CATALOGUE_REVIEW_FOR` switch: empty = old behaviour for everyone, `all`, or a list of business ids. See `docs/CATALOGUE_PILOT.md` for tester selection SQL, invite message, monitoring thresholds and rollback.
- Save is crash-safe: the Undo record is written after every step and a marker is left while saving; a second tap during or after a crash says "saving or interrupted" with an Undo button. A failure part-way tells the owner exactly what was and was not saved.
- Undo puts a price/cost back only if it still holds what the import wrote; a price the owner changed again since is left alone and the owner is told.
- A newer photo replaces an unsaved review and says so; a page over 40 lines tells the owner to save first and photograph only the rest.
- The Save reply states that the typed word UNDO undoes the last sale, and the Undo button undoes the import.
- Counters only (no names, prices or phones) per day and business: `CATALOGUE STATS` (admin).

## MY BILLS, part 1 (feat/my-bills-a1)
- Typed commands MY BILLS, ADD BILL, EDIT BILL, PAUSE/RESUME/STOP BILL. Owner only. A bill is a template (rent, a salary, fuel) with an amount, a frequency (weekly, monthly, quarterly, half-yearly, yearly) and a next due date. It is never an expense and changes no report. Full design and what is not built yet: `docs/MY_BILLS.md`.
- Needs migration 039 (one new table `recurring_bills`). NOT applied until you say "Run 039". Without it the commands answer "could not save"; nothing else is affected.
- Parts 2 (reminders, one-tap Paid, partial payments) and 3 (the profit note) wait until after 15 Dec.
- Rollback: revert the merge commit; `DROP TABLE IF EXISTS recurring_bills;`.

### MY BILLS, parts 2 and 3 (feat/my-bills-full)
- Morning reminders after the 7 AM note (each stage once per period; yearly 60/30/7/0 days, half-yearly 30/7/0, quarterly 14/3/0, monthly 3/0, weekly 1/0; late: daily a week then weekly, stop after 28 days) with buttons Paid / Part paid / Not this time. Paid and `BILL PAID` record ONE ordinary expense through the existing ledger path (same allowance, Undo, Sheets sync, staff rules) linked to the bill's period; Part paid records only what was paid and keeps the balance; an expense already recorded can be counted instead ("That was it"), creating no new expense.
- Profit note ("Profit may look higher than it is: … not recorded as paid") under a period's profit, only when a bill fell due inside that period; never changes a number.
- Needs migrations 039 and 040 (040 adds one nullable column to `transactions`). NOT applied until you say "Run 039" / "Run 040". Runbook: `docs/MY_BILLS_RELEASE.md`. Design: `docs/MY_BILLS.md`.

## Typed price lists: nothing dropped silently (fix/typed-price-list-coverage)
- Seen on a real phone: a typed list with costs and carton prices came back as three prices only, no costs, no carton lines, and no warning.
- Now, for a list typed or spoken in one message: a cost the AI left out is attached when the owner's own line makes it unambiguous (exactly one item sells at that price and has no cost); every line with money in it that the card does not show is named under "I did NOT read N of your lines. Nothing from them is saved", with a one-line example of how to send them. The AI's instructions also now say to return every line with price AND cost and to make a carton its own product.
- No database change. Photo and Excel imports are unchanged. Rollback: revert the merge commit.
- Not fixed here: the typed path still has no side-by-side old/new price review like the photo import, and cartons are not a unit (a carton is its own product).

## One rule for every AI-read message: nothing dropped silently (feat/no-silent-drops)
- The typed-price-list safety net now covers sales and expenses (text and voice), old debts and customer lists: every amount or phone number the owner wrote must be in the entries, or the card names it ("⚠️ Check this: ₦200,000 was in your message but is NOT in the entries below. … tap Cancel and send it again"). Phone numbers, years beside a month, dates and counts/sizes are never mistaken for money.
- `src/lib/aiGuards.ts` + a test make every AI intent declare how it avoids silent loss; a new intent with no entry fails the test. Each guarded intent has a drill test. Design and rule: `docs/AI_GUARDS.md`.
- Admin: send `GUARD STATS` for counts (per kind: lists checked, lists warned; no message content).
- No database change. Rollback: revert the merge commit.

## Remove an older entry, and a clear free-plan theme screen (feat/remove-old-entries)
- `REMOVE ENTRY` in WhatsApp and **Remove this entry** in the app take a saved entry (a duplicate, a wrong amount) out of the books for up to 90 days, after showing exactly what will change. Owner only. Needs migration 041 (`void_batch` and three columns on `transactions`); NOT applied until you say "Run 041". Without it the buttons answer "could not remove it just now, nothing was changed". Full design: `docs/REMOVE_ENTRIES.md`.
- Settings: on the free plan the video theme is now a clear lock note ("Choosing a different look is on Starter and Growth. Send PLANS on WhatsApp") instead of greyed radio buttons that look broken.
- Rollback: revert the merge commit.

## Locked features say so and sell (feat/paid-feature-locks, on top of feat/remove-old-entries)
- Free-plan shops see locks instead of dead controls: the video theme and Google Sheets each show a lock card naming the plan and a button to the plans in WhatsApp; Settings also shows "What a paid plan unlocks" (hidden once paid). A bot-side test checks every line against the real plan limits so the list cannot overpromise. Details: `docs/PAID_LOCKS.md`.
- No database change, no plan or price change. Rollback: revert the merge commit.

## Internal outreach engine, V1 (feat/outreach-engine)
- Google Maps → clean Nigerian mobile numbers → de-duplicate against owners, staff, anyone who has messaged the bot and earlier leads → a daily drop of one-tap short links for the founder to send by hand from a separate WhatsApp Business number. The bot never messages a lead. OFF unless `OUTREACH_ENABLED=true`; everything under `src/outreach/`. Needs migration 042 (two new tables). Full guide: `docs/OUTREACH_ENGINE.md`.
- Core files touched (one line or one small block each): `server.ts` (the /o/<code> redirect), `jobs/cronJobs.ts` (5:30 and 8:30 jobs), `workers/messageWorker.ts` (operator commands, operator number only), `db/supabase.ts` (`createBusiness` marks a matching lead converted), `config/env.ts`.
- Two claims from the draft messages are OFF until real: the "recovered ₦65,000" testimonial and the "closing this week" deadline.
- Rollback: empty `OUTREACH_ENABLED`; revert the merge commit.

### Outreach: learn what works, and stop paying twice (feat/outreach-learning)
- A search now runs ONCE then rests 60 days (the same search returns the same places). Every lead remembers its search; `OUTREACH STATS` has a By-search table; `OUTREACH RUN` runs one search on demand. Needs migration 043 (one column); until it is run, leads are still saved (without the search name). Details and suggested first searches: `docs/OUTREACH_ENGINE.md`.

### Outreach: clean names and areas, and a guard for the link address (fix/outreach-clean-names)
- Seen on the first real drop: the links were dead because OUTREACH_LINK_BASE was still the example address from the instructions, and one lead's "area" was a shop number ("Shop L 7"). Now: an example/placeholder link address is refused and the drop says so at the top and uses full working links; an area is only ever a place name (never "Shop L 7", "12 Awolowo Road", "Block 3 Plaza"); a listing's slogan in brackets or after a dash is dropped from the name and long names are cut at a whole word. Already-saved leads are fixed too (cleaned when the message is made). No database change.

### Outreach: messages laid out in short paragraphs, easier opener (fix/outreach-message-format)
- All three messages are now short paragraphs (not one block). Step 1 asks one easy question with two numbered options ("Just reply 1 or 2") and says where the number came from (Google Maps). Wording of steps 2 and 3 is unchanged apart from the line breaks. Reply scripts and send times: `docs/OUTREACH_REPLIES.md`. No database change.

### Outreach: signup attribution by code, activation stat, REPLY helper (feat/outreach-attribution-activation-reply)
- `REPLY 3 1|2|yes|who|how|price|no` returns the right plain-text message for that lead plus a tap link that opens their chat with it typed, and marks them replied (`no` also opts them out; opted-out and no-WhatsApp leads get no message). `REPLY yes` carries the lead's own code in the setup link ("Hi #outreach <code>"); a first message with that code converts the lead even from a different phone (`markLeadConvertedFromText`, called from onboarding only when the source is `outreach`).
- `OUTREACH STATS` gains an "After signup" block: signed up, logged a first confirmed entry within 7 days, still in first week, quiet after a week (up to 5 named). No migration; reads `transactions.confirmed_at`.
- Replies are plain text (no emoji, prices as N10,000). Rollback: revert the merge commit.

### Outreach: loose command wording, and a check-in for answered-but-no-link (feat/outreach-loose-commands)
- "No 4 replied", "3 and 5 replied", "7 no whatsapp", "2 not interested", "3 sent" now work (one action kind + lead numbers + filler only; never guesses). An unreadable attempt from the operator number gets a hint, not a chat reply.
- `REPLY n 1|2|who|price` schedules ONE check-in two mornings later for someone who never asked for the link (status stays `replied`, `next_followup_at` set; shown first in the drop; closed by SENT BATCH). No migration. Rollback: revert the merge commit.

### Outreach: short tap links for REPLY (fix/outreach-short-reply-links)
- The tap link under a REPLY answer was WhatsApp's long address with the whole message encoded (%20...), which looked like a scam link. It is now `<server address>/o/<code>/<answer>` (short, on our own server), which redirects to the chat with the answer typed. The long address is only the backup when no real `OUTREACH_LINK_BASE` is set. Nothing is given for opted-out (except the goodbye after "no"), not-on-WhatsApp or signed-up leads. No migration.

### Outreach: BOT command and shop names (feat/outreach-bot-and-names)
- `BOT n` flags a shop whose auto-reply bot answered: stopped for good, reason `auto-reply bot`, counted in OUTREACH STATS. Every command also accepts the shop NAME instead of a drop number (numbers expire with the day's drop): `Jady replied`, `REPLY Jady 1`, `BOT Mobeth`. Ambiguous names are listed, never guessed. No migration. Rollback: revert the merge commit.

### Outreach: answers that help instead of pitch (fix/outreach-reply-wording)
- REPLY 1 / 2 / price: the owner's problem, one small thing to try ("sold 2 bags 30k, bought fuel 4k" / "Ngozi owes me 15k for the lace") and the lead-coded setup link in the same message. The check-in is now "did you try it?" with the link again. Drop header: "Answered, not signed up yet". No migration. Rollback: revert the merge commit.

### Outreach: name-first reply (fix/outreach-name-first-reply)
- "Jady's Cute Clothingline Reply 1" (name first, then Reply and the answer) is understood, and the hint for unreadable attempts now shows the name forms. No migration.

### Outreach: REPLY both (fix/outreach-reply-both)
- `REPLY n both` (also `all`, `12`) for someone who answered "1 and 2": one message with both small tasks (a sale and an expense, who owes you) and the lead-coded link; lands on "tell me your last sale"; books the one check-in. No migration.

### Outreach: a second campaign, Acenook (feat/outreach-acenook-campaign)
- Oyin Ado honey and EPO palm oil on their own number, searches (each tagged honey / palm / both), $3 limit and stats. Migration `044_outreach_campaigns.sql` adds `campaign` (existing rows = `unbarmore`) and `segment`; the phone stays unique across campaigns. Campaign filters are only applied when `ACENOOK_OUTREACH_ENABLED=true`, so Unbarmore's outreach is untouched until then. New: `acenook.ts` (messages and facts), `messages.ts` (which voice), `ORDERED n`, per-campaign drop/stats/help, tap links answer in the lead's own campaign voice, an Unbarmore signup never converts an Acenook lead. See `docs/ACENOOK_OUTREACH.md`. Rollback: empty `ACENOOK_OUTREACH_ENABLED`; revert the merge commit (the migration can stay).

### Outreach: REPLY customers (fix/outreach-reply-customers)
- Leads sent the first wording ("1) Getting new customers") can still answer it. `REPLY n customers` (also `new`, `quiet`, `winback`) gives an honest answer (look after existing customers, win back quiet ones, link lands on that task) and books the one check-in. No migration.

### Repeat-entry note at save time (feat/duplicate-entry-warning)
- When the owner is about to Confirm an entry that repeats one already saved (or waiting) in the last 24 hours (same kind, same amount, and the same words or saved within 15 minutes), the proposal carries one note: "Looks like a repeat... nothing is saved until you tap Confirm". It never blocks and never changes the entry. New `flows/duplicateWarning.ts`, one line in `proposeBatch`. No migration. Rollback: revert the merge commit.

### JOURNEY command (feat/journey-command)
- `JOURNEY` from the outreach numbers: Road to 1,000 numbers counted from the database plus draft daily and weekly posts (see `docs/OUTREACH_ENGINE.md`). New `outreach/journey.ts`. No migration. Rollback: revert the merge commit.

### Outreach: no shop messaged twice (fix/outreach-repetition)
- Found on the live drop: "Sent 0 · Opened 38 · Replied 7", because SENT BATCH was never typed, so opened shops went back in the queue and were dropped again, and no follow-up was ever scheduled. Now opened links count as sent when the next drop is built (dated to their drop day), `UNSENT` undoes one, and any answer counts the lead as sent. New `outreach/time.ts` (dueMorning moved). No migration. Rollback: revert the merge commit.

### Outreach arrivals: the promised task first (feat/outreach-short-welcome)
- A first message tagged `#outreach` gets a two-line welcome and the first win for that link at once; the "what do you sell / products or services" questions are not asked first (the business name is still asked after the first result). `about_business` and `business_kind` stay empty for these shops (the product already copes: it is the same path as someone who starts logging a sale mid-questions). Everyone else is unchanged. No migration. Rollback: revert the merge commit.

### Outreach: REPLY fine (feat/outreach-reply-fine)
- `REPLY n fine` (also `notnow`, `cool`, `okay`) for "all is well / no headache / not now": a warm goodbye, no pitch, replied, no check-in, not opted out. Both campaigns. No migration.

### Receipt hook and FIT report (feat/outreach-reply-fine)
- New first win `receipt` (tag #receipt / #invoice, or a message mentioning a receipt or invoice): log a sale with the customer's name, Confirm, tap Customer Receipt. `REPLY n fine` uses it. New `FIT` command (`outreach/fit.ts`): which kinds of shop log and keep using it. No migration.

### Fair share per search (feat/outreach-reply-fine)
- The daily drop's new leads now take turns between searches (`interleaveBySearch`), so a segment test across kinds of shop is possible. Note: drop numbers are no longer in creation order; use the shop NAME in commands.

### Acenook: wrong market filter (feat/outreach-reply-fine)
- Halls, event planners, caterers, restaurants, hotels etc. are dropped when a search is read (by Maps category or name) and the search report says how many; the Acenook drop shows the Maps category. `ACENOOK_BLOCK_EXTRA` adds words. Found on the first real drop: the wedding and event searches returned halls. No migration.

### Replies: the product does the work (fix/reply-who-does-the-work)
- "I will make it free" / "I will guide you" made it sound like the founder does the work. Now "Unbarmore makes it for you, free" and "Unbarmore will guide you from there"; a test keeps every Unbarmore answer from saying "I will make/write/track/guide".

### REPLY both reads like a person (fix/reply-both-wording)
- The "1 and 2" answer was long, abstract and advert-like. Now: warm opening, ONE example line (a sale, an expense and someone who owes you), what it does in one sentence, then the link last. A test keeps it short and free of sales lines. No migration.

### Three-pains question (feat/outreach-three-pains)
- First message signed by Joy, intro kept, 3 options by shop kind (daily troubles vs order-based troubles). New first wins `alert`, `prices`, `asked`; replies by number depend on the question the shop was sent (old leads keep profit/debts, changeover `OUTREACH_QUESTION_FROM`). `segments.ts` holds the shop-kind grouping shared with FIT. No migration. Includes the "1 and 2" wording from fix/reply-both-wording.

### Follow-ups: a tip, then one word (feat/outreach-steps-2-3)
- Step 2 gives one useful tip for the shop's kind and what Unbarmore does about it, with a YES reply; step 3 is a short last message with one question. The "onboarding 1,000 owners" and "silent cash leaks" wording is removed. No migration. Rollback: revert the merge commit.

### REPLY none (feat/outreach-reply-none)
- `REPLY n none` for "none of those troubles": asks what really takes their time or money, honest about whether Unbarmore can help, replied not opted out. Acenook gets the warm goodbye. No migration.

### Lite plan, step 1: the base (feat/lite-plan-base)
- A third paid plan `lite` (₦5,000/mo, ₦50,000/yr) exists in the database (migration 045), `plans.ts` and Paystack plan codes, but is OFF until `LITE_ENABLED=true`. One list of paid plans replaces the scattered `starter_5k || growth_15k` checks. Steps 2 (flows and messages) and 3 (website) follow. See `docs/LITE_PLAN.md`.

