# Staff in the app

A staff member (Growth plan only) sends **APP** on WhatsApp and gets a one-tap login link (valid 15 minutes, one use). It opens **/staff**:
record a sale or a customer payment (an expense only when the owner has switched on STAFF EXPENSES), and see only the entries they recorded today, each with a receipt.

What staff can never reach: dashboard, charts, advisor, money lists, customers and debts, stock costs, plans, import, settings. Every owner page and route uses `getSession()`
(owner only, role read from the database, not from the cookie), so a staff member is refused everywhere by default. Only `/staff`, `/api/entries`, `/api/receipts`, `/login` and `/` accept a staff session.

The bot applies the same permissions as WhatsApp (`can()`): sale, customer payment, expense (switch), no other day, never the amount a customer owes. The owner gets the usual audit message for each entry.
Switching a staff member off, or dropping the shop from Growth, logs them out at once. Requires migration 048.
