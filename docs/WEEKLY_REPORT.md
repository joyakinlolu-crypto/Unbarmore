# WEEKLY report (admin, read-only)

Send **WEEKLY** (4 weeks) or **WEEKLY 8** (up to 26) to the admin number. It only reads. It writes nothing, sends nothing to customers, and needs no migration.

**Weeks** start Monday 00:00 Nigerian time (UTC+1). **Cohort** = businesses created inside the window. **Left out:** numbers starting `2349000000` (test range) and the admin's own number (`ADMIN_PHONE`).

| Figure | How it is calculated |
|---|---|
| Signups | Business rows created in the week (the row is created at the person's first message). |
| Source | `signup_source`; if empty, `referral` when `referred_by_business_id` is set, else `direct`. Same rule as SOURCES. |
| Registered (PROXY) | *registered* = has a name OR answered what they sell / products-or-services. *named* = name is not the placeholder "My Business" (asked AFTER the first win since 9 Dec 2026, so it alone under-counts). *answered* = saved about or kind ("heard from" is not counted: a campaign tag fills it in on arrival). No "finished" flag exists. |
| Activated | Within 7 days of signup (exact: from signup up to, not including, 7×24h): **2+ confirmed entries** (any type, by confirmation time), **or** a completed video, **or** an AI flyer logged in `ai_usage`. |
| Components | 2+ entries · any entry · sale · expense · debt · video · AI flyer, each counted on its own. Debt = a customer created in the 7 days that carries a debt (this also includes a sale on credit). |
| Still inside 7 days | Cohort members younger than 7 days: their activation can still rise. |
| Never confirmed | Has transactions, none ever confirmed: *waiting* if any is pending, *only undone* if all undone. Plus "video tried, none finished". |
| Trial starts | Every counted signup (the trial starts at creation). Ended = `trial_ends_at` has passed. |
| Paid | At least one `charge.success` billing event that the payment function stamped as applied (`processed_at`) and `status = success`. |
| Paying now | Paid, and the current tier is Starter or Growth. Starter/Growth split is the current tier. |
| In grace | Paying now, but `subscription_expires_at` has passed (the 3-day grace before the hourly downgrade). |
| Lapsed | Paid before, current tier is not Starter/Growth. |
| Granted | Starter/Growth with no payment (GRANT PLAN pilots). Never counted as paying. |
| Trial conversion | Of businesses whose trial has ended, how many have paid. A business that paid before its trial ended counts as paid-so-far but only enters the rate once its trial ends. |
| Revenue | Sum of applied subscription charges, by the week the payment was created, for every real shop (not only this window's signups). Boost and extra-video charges (`charge.success` without the applied stamp) are shown separately. Failed charges and other events are ignored. |

## Cannot be measured reliably
1. **Registration completed**: proxy only. 2. **Flyers**: only AI flyers leave a record. 3. **Never confirmed**: cannot tell forgot from changed mind.
Also: cancellations are not measurable (no cancel flow and failure events are not acted on). Shops from before migrations 030/031 have no profile answers. Starter/Growth for revenue is by current tier, not per payment.

## Tests
`src/tests/weekly.pg.test.ts` builds 14 fixture businesses in a real PostgreSQL (all migrations applied) and checks hand-counted expected numbers; mutation checks (7-day window, fake-number rule, Nigerian week, granted plans, boost) each make it fail. `src/tests/weekly.test.ts` covers edges.
