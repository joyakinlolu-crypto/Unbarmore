# Website sessions, the installable app, and "log in once"

Branch `pwa-sessions`. Not merged, not deployed, migration 027 not applied anywhere.

## What the customer gets
- One permanent address, `https://unbarmore.vercel.app/dashboard`. It carries no secret. Opening it while logged in goes straight to the dashboard; otherwise to the login page.
- Logged in stays logged in: the login lasts 30 days and **renews itself while the app is used** (at most weekly), up to **90 days** after the original login. Then one new login link.
- Settings → **Put Unbarmore on your phone** (works on Android Chrome, explains iPhone Safari) and **Where you are logged in** (every device, log out one, log out the others, log out everywhere).
- iPhone home-screen app: it keeps cookies separate from Safari, so it cannot be opened by a WhatsApp link. The login page has **"Using the app from your home screen?"**: send LOGIN on WhatsApp, copy the link, paste it. It uses the same single-use, 15-minute link as always.

## What changed for safety
- **Service worker no longer caches signed-in pages.** Before, the page cache was keyed by address, not by person, so on a shared phone the next user could be shown the previous owner's figures offline. Now pages and API answers go to the network only; offline shows the offline page. The new worker deletes the old `pages` cache when it takes over. `Cache-Control: private, no-store` is also sent for signed-in pages and the API.
- **Sessions are a database row per device** (`web_sessions`). The cookie carries the row id and every request checks it, so ending a row ends that device at once, and a copied cookie stops working when its owner logs out.
- State-changing routes (chat, logout, request-link, push, sessions, login form) refuse requests that come from another website (`Origin` / `Sec-Fetch-Site`). Before only the push route did.
- `JWT_SECRET_PREVIOUS` lets the signing secret be rotated without logging everyone out (see below).

## Deploy order (when approved)
1. Apply `supabase/migrations/027_web_sessions.sql` (Supabase SQL editor). Safe to re-run. Run `supabase/tests/021_privileges_test.sql` afterwards.
2. Deploy the web app (Vercel).
3. Open the app once on a phone: log in, check Settings lists "This device".
The reverse order is also safe for existing customers: a web build without 027 keeps working (untracked 30-day cookies), it just cannot offer per-device logout until the migration is applied. Tracked cookies are refused if the table later disappears.

## Rollback
```sql
DROP FUNCTION create_web_session(UUID, UUID, TEXT, INT);
DROP FUNCTION revoke_web_session(UUID, UUID, TEXT);
DROP FUNCTION revoke_all_web_sessions(UUID, UUID, TEXT);
DROP FUNCTION touch_web_session(UUID);
DROP TABLE web_sessions;
ALTER TABLE business_users DROP COLUMN sessions_valid_after;
```
then redeploy the previous web build. Customers holding a tracked cookie log in again; nothing else is lost. Tested against a real PostgreSQL (drop, re-apply, use).

## Rotating the signing secret (JWT_SECRET)
1. Set `JWT_SECRET_PREVIOUS` = the current secret, `JWT_SECRET` = a new 32+ character secret. Redeploy. Old cookies still verify; new ones use the new secret.
2. After 30 days (the longest a cookie can live without renewal) remove `JWT_SECRET_PREVIOUS`. Note the admin console and view-as cookies share the secret; they last hours.

## Limits, said plainly
- "Log out everywhere" for cookies issued before this feature works by a timestamp on the user, so it also logs out the device you press it on.
- A phone that is switched off or offline keeps no access: the cookie alone is not enough, every page asks the database.
- The device label is a guess from the browser's user-agent ("Chrome on Android phone"). No IP address is stored.
- A person who can read the phone's login-link message can still log in as the owner; that is how WhatsApp login has always worked.
- Still to do after the recovery branch merges (kept out so the two branches do not collide): the permanent address in the WhatsApp welcome/onboarding/payment/weekly-report messages, and an owner-only `LOGOUT ALL` WhatsApp command.
