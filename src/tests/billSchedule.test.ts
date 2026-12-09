import { describe, expect, it } from 'vitest';
import { addPeriod, daysBetween, dueState, inWords, REMINDER_DAYS, windowDays } from '../lib/billSchedule.js';

describe('when a bill is next due', () => {
  it('monthly keeps the day, and clamps in short months without losing the anchor', () => {
    expect(addPeriod('2027-01-31', 'monthly', 31)).toBe('2027-02-28');
    expect(addPeriod('2027-02-28', 'monthly', 31)).toBe('2027-03-31');
    expect(addPeriod('2028-01-31', 'monthly', 31)).toBe('2028-02-29');       // leap year
    expect(addPeriod('2026-12-15', 'monthly', 15)).toBe('2027-01-15');       // across the year end
  });
  it('quarterly, half-yearly and yearly step 3, 6 and 12 months', () => {
    expect(addPeriod('2026-12-01', 'quarterly', 1)).toBe('2027-03-01');
    expect(addPeriod('2026-12-01', 'half_yearly', 1)).toBe('2027-06-01');
    expect(addPeriod('2026-12-01', 'yearly', 1)).toBe('2027-12-01');
    expect(addPeriod('2026-08-31', 'half_yearly', 31)).toBe('2027-02-28');
  });
  it('a yearly bill due on 29 Feb falls on 28 Feb in a normal year and returns to 29 Feb in the next leap year', () => {
    expect(addPeriod('2028-02-29', 'yearly', 29)).toBe('2029-02-28');
    expect(addPeriod('2028-02-29', 'yearly', 29, 4)).toBe('2032-02-29');
  });
  it('weekly adds 7 days', () => { expect(addPeriod('2026-12-28', 'weekly')).toBe('2027-01-04'); });
  it('days between calendar days, either way', () => { expect(daysBetween('2026-12-09', '2027-03-01')).toBe(82); expect(daysBetween('2027-03-01', '2026-12-09')).toBe(-82); });
});

describe('where a bill stands (by its OWN frequency and date)', () => {
  const today = '2026-12-09';
  it('a yearly rent due in March is "later" now: not coming up, not late', () => { expect(dueState('2027-03-01', 'yearly', today)).toEqual({ state: 'later', days: 82 }); });
  it('it becomes "soon" inside its 60-day window, "today" on the day, "past" after', () => {
    expect(dueState('2027-02-06', 'yearly', today).state).toBe('soon');     // 59 days
    expect(dueState('2027-02-07', 'yearly', today).state).toBe('soon');     // 60 days: the edge is inside the window
    expect(dueState('2027-02-08', 'yearly', today).state).toBe('later');    // 61 days
    expect(dueState('2026-12-09', 'yearly', today).state).toBe('today');
    expect(dueState('2026-12-01', 'yearly', today)).toEqual({ state: 'past', days: 8 });
  });
  it('a monthly bill is only "soon" in the last 3 days; weekly in the last 1', () => {
    expect(dueState('2026-12-15', 'monthly', today).state).toBe('later');
    expect(dueState('2026-12-12', 'monthly', today).state).toBe('soon');
    expect(dueState('2026-12-10', 'weekly', today).state).toBe('soon');
    expect(dueState('2026-12-12', 'weekly', today).state).toBe('later');
  });
  it('reminder days follow the frequency and always end on the day itself', () => {
    expect(REMINDER_DAYS.yearly).toEqual([60, 30, 7, 0]); expect(REMINDER_DAYS.half_yearly).toEqual([30, 7, 0]);
    expect(REMINDER_DAYS.quarterly).toEqual([14, 3, 0]); expect(REMINDER_DAYS.monthly).toEqual([3, 0]); expect(REMINDER_DAYS.weekly).toEqual([1, 0]);
    expect(windowDays('yearly')).toBe(60);
  });
  it('words for the owner', () => {
    expect(inWords('2026-12-10', today)).toBe('tomorrow'); expect(inWords('2026-12-09', today)).toBe('today'); expect(inWords('2026-12-20', today)).toBe('in 11 days');
    expect(inWords('2027-03-01', today)).toBe('in about 3 months'); expect(inWords('2026-12-06', today)).toBe('3 days ago');
  });
});
