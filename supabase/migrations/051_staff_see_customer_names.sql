-- 051 — One owner-controlled switch: may this shop's STAFF see the NAMES of the shop's customers (in the app: a name list and name suggestions when recording a sale)?
-- Default FALSE. Names only, never spend, phone numbers or what anyone owes. Only the owner can change it (STAFF CUSTOMERS ON / OFF on WhatsApp). Safe to run twice.
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS staff_can_see_customer_names BOOLEAN NOT NULL DEFAULT FALSE;
