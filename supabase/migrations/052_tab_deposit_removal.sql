-- 052 — A wrongly entered DEPOSIT on a room bill can be taken off, like a wrongly entered charge.
-- Nothing is deleted: the deposit is marked removed (voided_at), so it stops counting toward the bill and the history stays.
-- Run this BEFORE (or right after) the update that uses it. Safe to run twice.
ALTER TABLE tab_payments ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ;
