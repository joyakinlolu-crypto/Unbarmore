# Outreach: when and how to message, and what to say when they answer

## When to send (first messages)
- **Best:** 9:00 to 11:30 AM and 4:00 to 6:00 PM, Monday to Saturday. Shop owners are awake, not yet (or no longer) with customers.
- **Not after 8 PM or before 8 AM.** A cold message with a late-night notification feels intrusive and gets reported more.
- **Spread the day's 20 over an hour or two.** Do not send them all in five minutes from a number that is new to WhatsApp: a burst of first messages is the pattern WhatsApp reads as spam.
- If you only open the drop late, send nothing and do it in the morning: nothing is lost, unsent leads go back in the queue (use `SENT BATCH` only for what you really sent).

## The first message asks ONE easy question
It ends with "Just reply 1 or 2": an owner can answer with one digit. Do not argue with the answer; use it.

## Use the shop NAME, not the number
The numbers in a drop only mean something on the day of that drop. A name works any time, for any shop you have been sent: `Jady replied`, `REPLY Jady 1`, `Jady's Cute Clothingline Reply 1` (name first also works), `BOT Mobeth`, `STOP Jady`, `Trends no whatsapp`. Capitals, apostrophes and part of the name do not matter ("Jady", "jadys cute"). If two shops fit, the bot lists them with the end of their phone number and a code and changes nothing; use the code, for example `REPLIED k7m2p9xa`.

## Shops that have an auto-reply bot
Some shops have an AI answering their WhatsApp. It welcomes you as a customer and a person never reads your follow-ups. Send `BOT 6` (or `BOT Mobeth`, or "6 bot"). The shop is stopped for good, never queued again, and `OUTREACH STATS` shows how many shops have one, so we learn how common it is.

## Fastest way: let the bot give you the reply
Instead of copying from this page, send the outreach bot one short command. It replies with the right message (with their name), a **tap link that opens their chat with that message already typed**, and marks them as replied so no follow-ups go out.

- `REPLY 3 1` they chose 1 (profit)
- `REPLY 3 2` they chose 2 (customers who owe)
- `REPLY 3 both` they answered "1 and 2" (one reply with both small tasks and the link)
- `REPLY 3 customers` they answered the OLD question ("getting new customers") or want better or returning customers: the answer is about looking after existing customers and winning back quiet ones (never a promise to find new ones), and the link lands on the quiet-customers task
- `REPLY 3 fine` they said all is well, "no headache", or not now: a warm goodbye with a free-receipt offer and link (no trial pitch); marked replied, NO check-in, and NOT opted out (use `REPLY 3 no` only when they ask not to be messaged)
- `REPLY 3 yes` they want the setup link (the link carries their own code, so the signup is matched to them even from another phone)
- `REPLY 3 who` / `REPLY 3 how` / `REPLY 3 price` the common questions
- `REPLY 3 no` not interested (also stops all messages to them, for good)
- `REPLY 3` alone shows these choices

The texts are plain on purpose: no emoji, and prices are written N10,000, because some phones turn emoji and the naira sign into "?" boxes on the way into WhatsApp.

## After they sign up
`OUTREACH STATS` now has an "After signup" block: how many signed-up shops logged a first confirmed entry within 7 days, how many are still inside their first week, and who went quiet (up to 5, with their number, to nudge by hand). A signup that never logs anything is a lead going cold, so this is the number to watch.

## If they answered but have not signed up
The answers to 1 and 2 (and price) already contain the setup link, in the same message, with one small thing to try. When you use `REPLY 3 1`, `REPLY 3 2`, `REPLY 3 who` or `REPLY 3 price`, the bot remembers that they answered. If they have not signed up, **one** check-in ("did you get a chance to try it?", with the link again) comes back in your drop two mornings later, at the top, under "Answered, not signed up yet". It is one tap, like the other links, and it ends with the STOP line. After you send it, `SENT BATCH` closes it for good: nobody is nudged twice.
- No check-in after `REPLY 3 yes` (they have the link), `REPLY 3 how`, `REPLY 3 no`, or the older `REPLIED 3`. Use `REPLIED 3` when you do NOT want them brought back.
- It never goes to someone who signed up, opted out, or is not on WhatsApp.
- You can also ask for the check-in text any time with `REPLY 3 nudge`.

Why the answers are written this way: they open with the owner's problem, give ONE small thing to do with their own numbers, and put the link in the same message. No feature list, no "want the link?" question (that costs a round trip), nothing that sounds like an advert.

## Replies you can copy by hand (same texts the REPLY command gives)
**They send 1 (cannot tell if they made profit):**
> Thank you {name}! That is a real headache: money comes in and you cannot tell what is left. Try this now: send Unbarmore one sale and one expense from today, like "sold 2 bags 30k, bought fuel 4k". It tells you what you actually made. Takes 2 minutes, free for 14 days: {setup link}

**They send 2 (customers owe them):**
> Thank you {name}! Chasing money is stressful, and it is awkward to keep asking. Try this: tell Unbarmore who owes you, like "Ngozi owes me 15k for the lace". It keeps the list and writes a polite reminder you can forward. Takes 2 minutes, free for 14 days: {setup link}

**They say yes / send the link (paste the setup link from the bottom of the drop):**
> Here it is: {setup link}. Just send that message and Unbarmore will guide you from there.

**"Who is this?"**
> Sorry for the surprise! I am {your name} from Unbarmore. We make a WhatsApp assistant that helps small businesses track sales, chase payments and make flyers. I found your business on Google Maps. If you would rather not hear from me, just say STOP.

**"How did you get my number?"**
> I found your business listing on Google Maps. I am sorry if this was unwelcome. Reply STOP and I will not message you again.

**"How much?"**
> It is free for 14 days. After that Starter is ₦10,000 a month, or ₦100,000 a year (two months free).

**"Not interested" or STOP:**
> No problem, thank you for your time. I will not message you again. 🙏
Then send `STOP <number>` to the outreach bot so they are never contacted again.

## After each reply, tell the bot
`REPLIED <number>` for anyone who answered (follow-ups stop), `STOP <number>` for anyone who asked not to be messaged, `NOWA <number>` for a number not on WhatsApp.

## Rules for these replies
Say only what is true. Do not promise results, do not invent a customer story, and do not claim a deadline that is not real. If they ask something you do not know, say you will check.

## The three-pains question (from 16 December)
The first message is signed "This is Joy from Unbarmore" (change the name with `OUTREACH_SENDER_NAME`) and keeps the intro. It asks 3 troubles, by the kind of shop:
- **Shops that sell all day** (pharmacies, provisions, phones, building, cosmetics...): 1 a customer shows a transfer alert that turns out fake, 2 prices keep going up and you sell at the old price, 3 customers who owe you.
- **Shops that work on orders** (tailors, cake makers, print shops): 1 customers who take the work and do not pay the balance, 2 customers who ask your price and never come back, 3 no proper receipt or invoice.
`REPLY <shop> 1`, `2` or `3` gives the answer for the question THAT shop was sent (the bot knows the kind). You can also name the answer: `REPLY <shop> alert`, `prices`, `debts`, `balance`, `asked`, `receipt`, `profit`. Each answer has one small thing to try and a link that lands on that pain's first win (check a transfer alert; add stock and costs so price rises are flagged; tell it who asked your price; make a customer receipt; list who owes you).
Shops messaged BEFORE this question (profit / customers who owe) keep their old meaning for 1 and 2. The changeover date is `OUTREACH_QUESTION_FROM` (default 2026-12-16): set it to the first day you send the NEW wording.

## When they answer "none of those"
`REPLY <shop> none` (also `neither`, `nothing`). A "none" is not a lost lead: it is the shop telling you its real trouble is something else. The answer thanks them, asks the ONE question "what is the one thing in your business that takes the most time or money every week?", and promises an honest verdict on whether Unbarmore can help (and that no is fine). No link, no price, no pitch, no STOP line. They are marked replied, NOT opted out. When they tell you the thing, answer it with the matching `REPLY <shop> alert|prices|debts|balance|asked|receipt`, or tell them honestly that Unbarmore does not do it. Write what they say in your notes: it is the best data you will get about what to build and who to target.
