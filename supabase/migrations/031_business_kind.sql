-- What kind of business: 'products' (sells goods), 'services' (sells work/time/slots) or 'both'. Asked once at setup; the bot uses it to show
-- stock help only to people who have stock. Safe to run twice; the app works without it (the answer is simply not saved).
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS business_kind TEXT;
