# Photo-to-catalogue import: controlled release

Branch `feat/catalogue-photo-import`. No database change. Slice A (recurring expenses) is separate and untouched.

## The switch
`CATALOGUE_REVIEW_FOR` (a Railway variable on the service that runs the WhatsApp bot):
- empty or not set → **nobody** gets the new review; the photo import behaves exactly as it does today.
- `id1,id2,id3` → only those business ids (the test group).
- `all` → everyone.
Rollback is instant: empty the variable and restart. Nothing else needs undoing; reviews in progress expire on their own within 30 minutes.

## Step 1: choose 5 to 10 testers (read-only SQL, run in Supabase SQL editor)
Photo reading is a paid-plan / trial feature (free plan is told to use the file import), so testers must be on trial, Starter or Growth.
```sql
SELECT b.id, b.name, b.subscription_tier AS plan, b.owner_phone,
  (SELECT count(*) FROM products p WHERE p.business_id = b.id)                                                        AS products,
  (SELECT count(*) FROM transactions t WHERE t.business_id = b.id AND t.tx_type = 'sale' AND t.status = 'confirmed'
     AND t.created_at > now() - interval '30 days')                                                                  AS sales_30d,
  (SELECT max(s.last_inbound_at) FROM whatsapp_sessions s WHERE s.business_id = b.id)                                AS last_message,
  b.ocr_scans_used_this_month                                                                                        AS photo_reads_used
FROM businesses b
WHERE b.subscription_tier IN ('trial', 'starter_5k', 'growth_15k')
ORDER BY (SELECT max(s.last_inbound_at) FROM whatsapp_sessions s WHERE s.business_id = b.id) DESC NULLS LAST
LIMIT 60;
```
Pick a mix, not just the friendliest people:
1. **2 or 3 shops with a real catalogue** (products ≥ 15, sales_30d ≥ 20). They have stock and prices to protect, so they prove the safety.
2. **2 or 3 newer shops** (products under 5): the "photograph my price list instead of typing it" first-time case.
3. **1 or 2 with handwriting**, **1 or 2 with a printed or typed list**, and **1 Growth shop with staff** (staff must be unable to touch the review).
Choose people who messaged in the last few days, and who you can call.

## Step 2: save a "before" copy for each tester (read-only; save the result as a sheet)
```sql
SELECT business_id, name, stock_qty, cost_price_ngn, selling_price_ngn FROM products WHERE business_id IN ('<id1>','<id2>') ORDER BY business_id, name;
```
After testing, run it again and compare. Stock must be identical for every product that was already on the list.

## Step 3: invite them yourself (personal message, not a broadcast)
The bot must not message them first (that would be a paid template). Send from your own number, then they message the bot.
> Hello [name], I'm testing a new way to add your products: you photograph your price list and I read it for you. Nothing is saved until you check every line and tap Save, and your existing stock is never changed. Would you try it for 10 minutes today? Send the word *IMPORT PHOTO* to the Unbarmore number, then the photo. If anything looks wrong, forward me a screenshot. Thank you!

## Step 4: turn it on (needs your approval)
Set `CATALOGUE_REVIEW_FOR=<id1>,<id2>,…` in Railway and restart. Check with one tester that the prompt after `IMPORT PHOTO` says "products you already have keep their stock".

## Step 5: watch it
As the admin number, send **CATALOGUE STATS** in WhatsApp (last 14 days, counts only, no product names or prices). It shows reviews opened, saved, cancelled, lines held, corrections (FIX/REMOVE), price approvals (APPLY/KEEP), Undo, failures, and a per-business breakdown.

Starting thresholds (my judgement, to be adjusted with real data):
| Signal | Meaning | Action |
|---|---|---|
| Any product stock changed that was already on the list, or any price/cost changed without an APPLY | The core promise is broken | **Stop**: empty the variable, investigate |
| `save_failed` or `save_interrupted` above 0 | A save did not finish | Investigate that business the same day |
| FIX + REMOVE above about 25% of lines read | The AI is misreading these pages | Tune the reading instructions or hold rules |
| Undo above about 20% of saves | People are surprised by what was saved | Change the review wording |
| Cancelled above about 40% of reviews opened | Too much friction | Ask why |
| `nothing_found` / `read_failed` repeatedly for one person | Photo quality | Call them and coach |

Also ask each tester two questions: "Did every line I showed match your page?" and "Was anything saved that you did not expect?"
AI cost per page is still unmeasured: after the pilot, check `ai_usage` for the test days.

## Rollback
1. Empty `CATALOGUE_REVIEW_FOR`, restart. Everyone is back on the old preview.
2. If the code itself must go: revert the merge commit. No migration to undo.
