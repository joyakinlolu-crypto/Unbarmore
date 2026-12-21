-- 050 — Invoice details: the customer's address and email, a discount, and VAT.
--   customer_address / customer_email : printed under "Billed to" (both optional)
--   discount_ngn                       : a discount in naira, taken off the items before VAT
--   vat_percent / vat_ngn              : VAT charged on (items − discount + delivery); 0 means no VAT. vat_ngn is the amount, so an old invoice never changes if the rate changes.
-- total_ngn already holds the final amount (items − discount + delivery + VAT). Safe to run twice.
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS customer_address TEXT CHECK (customer_address IS NULL OR length(customer_address) <= 200);
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS customer_email TEXT CHECK (customer_email IS NULL OR length(customer_email) <= 120);
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS discount_ngn NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (discount_ngn >= 0);
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS vat_percent NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (vat_percent >= 0 AND vat_percent <= 100);
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS vat_ngn NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (vat_ngn >= 0);
