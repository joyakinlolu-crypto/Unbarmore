-- ============================================================================
-- 055: testimonials.   Run AFTER 001-054 (054 is optional).   Safe to run twice.
--
-- An owner can share, in their own words, how Unbarmore has helped (asked ONCE, in the 9 PM note, after 14 days and a recorded debt payment).
-- Their words are kept in the same feedback table, stage 'testimonial', with choice = 'public' (they said we may show it with their first name and
-- business name) or 'private' (keep it to ourselves). Nothing is ever published automatically: the founder picks, and asks again before using a name.
-- Until this is run, answers still reach the admin's WhatsApp at once; only the saved copy waits.
--
-- Rollback: DELETE FROM feedback WHERE stage = 'testimonial';  then put the old check back (the list without 'testimonial').
-- ============================================================================
ALTER TABLE feedback DROP CONSTRAINT IF EXISTS feedback_stage_check;
ALTER TABLE feedback ADD CONSTRAINT feedback_stage_check CHECK (stage IN ('d7', 'd7_why', 'stuck', 'stuck_why', 'd21', 'd21_why', 'free', 'testimonial'));
