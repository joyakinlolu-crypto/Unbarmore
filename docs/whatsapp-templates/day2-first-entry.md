# WhatsApp template: day-2 "first entry" reminder (DRAFT, not yet submitted to Meta)

**Why:** on 30 Dec 2026 the live data showed most "Never started" shops got exactly one check-in, on day 1, then nothing ever again:
WhatsApp only allows free messages within 24 hours of the person's last message. This template is the one way to reach a trial shop
that signed up and went silent. It is sent once on day 2 (and optionally once on day 4) to trial shops with **no confirmed entry**.

## Submit in WhatsApp Manager → Message templates → Create template

| Field | Value |
|---|---|
| Name | `unbarmore_trial_first_entry` |
| Category | **Utility** (it is about the trial account they opened; Meta may move it to Marketing, see below) |
| Language | English |
| Header | none |

**Body** (variables: `{{1}}` = first name, `{{2}}` = trial days left):

```
Hi {{1}}, your Unbarmore free trial is active, with {{2}} days left, but nothing is recorded in it yet.

To start, reply with one sale the way you would tell a friend, for example: sold 2 bags of rice 30k cash. I will record it and show you your money for today.
```

**Sample values for Meta's review:** `{{1}}` = `Ada`, `{{2}}` = `12`

**Footer:** `Reply STOP to stop these reminders`

**Buttons (quick reply):**
1. `Record a sale`
2. `Who owes me`
3. `Stop reminders`

## Rules it keeps
- Promises only what the bot does (records the sale, shows today's money). No "make more money".
- Sent only to `trial` shops with zero confirmed entries; never to `free_limited` or paid shops (CLAUDE.md §4: no paid templates to free accounts).
- At most twice per shop, ever (day 2, day 4), and never if they messaged in the last 24 hours (a free message is used instead).

## Cost
- Utility templates are charged per message by Meta. Check the current Nigeria rate in WhatsApp Manager → Insights → Pricing.
- If Meta re-categorises it as **Marketing**, the rate is higher. It is still small compared with what a sign-up costs, but check before switching it on for every shop.

## Not built yet
The sender (a daily job that picks the shops and sends this template) is built only once Meta approves the template, because the exact approved
wording and button texts must match the code.
