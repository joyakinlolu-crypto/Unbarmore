import { describe, expect, it } from 'vitest';
import { SHARE_NUDGE_MIN_AGE_DAYS, shareNudgeDue, shareNudgeKey, shareNudgeLine } from '../lib/shareNudge.js';

describe('the invitation to bring another shop', () => {
  it('says only true things: money came in, how to get the message, and that a subscribing shop earns cash; no number, no deadline, no discount', () => {
    const t = shareNudgeLine();
    expect(t).toContain('Glad that money came in.'); expect(t).toContain('Send *SHARE*'); expect(t).toContain('you earn cash');
    expect(t).not.toMatch(/₦|%|\d|limited|hurry|last chance|discount|free/i);
  });
  it('one claim per calendar month in Lagos time (the day after 11 PM UTC on the 31st is already next month there)', () => {
    expect(shareNudgeKey(new Date('2026-12-22T10:00:00Z'))).toBe('2026-12'); expect(shareNudgeKey(new Date('2026-12-31T22:59:00Z'))).toBe('2026-12'); expect(shareNudgeKey(new Date('2026-12-31T23:30:00Z'))).toBe('2027-01');
  });
  it('not in the first week, and not beside the plan upgrade line', () => {
    expect(SHARE_NUDGE_MIN_AGE_DAYS).toBe(7);
    expect(shareNudgeDue({ ageDays: 6.9, upsellShownNow: false })).toBe(false); expect(shareNudgeDue({ ageDays: 7, upsellShownNow: false })).toBe(true);
    expect(shareNudgeDue({ ageDays: 90, upsellShownNow: true })).toBe(false);
  });
});
