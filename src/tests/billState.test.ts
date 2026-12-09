import { describe, expect, it } from 'vitest';
import { effectiveDue, isResolved, isSettled, owed, reminderStage, setAsidePerMonth, unrecordedInPeriod, type BillLike, type Occ } from '../lib/billState.js';

const rent: BillLike = { expected_amount_ngn: 600000, frequency: 'yearly', next_due_date: '2027-03-01', anchor_day: 1, ends_on: null, tracking_from: '2026-12-09' };
const occ = (o: Partial<Occ> & { due: string }): Occ => ({ expected: 600000, skipped: false, closed: false, paid: 0, paidAt: null, ...o });
const map = (...os: Occ[]) => new Map(os.map((o) => [o.due, o]));

describe('when a period counts as paid', () => {
  it('fully paid, skipped, or closed after some payment; not when nothing or only part was paid', () => {
    expect(isResolved(occ({ due: 'x', paid: 600000 }))).toBe(true);
    expect(isResolved(occ({ due: 'x', paid: 700000 }))).toBe(true);
    expect(isResolved(occ({ due: 'x', skipped: true }))).toBe(true);
    expect(isResolved(occ({ due: 'x', closed: true, paid: 500000 }))).toBe(true);
    expect(isResolved(occ({ due: 'x', closed: true, paid: 0 }))).toBe(false);          // an undone payment reopens it even if it was marked closed
    expect(isResolved(occ({ due: 'x', paid: 300000 }))).toBe(false);
    expect(isResolved(undefined)).toBe(false);
  });
  it('what is still owed', () => { expect(owed(rent, occ({ due: 'x', paid: 250000 }))).toBe(350000); expect(owed(rent, undefined)).toBe(600000); expect(owed(rent, occ({ due: 'x', paid: 900000 }))).toBe(0); });
  it('the expected amount of a period started earlier is not changed by a later rent increase', () => { expect(owed({ ...rent, expected_amount_ngn: 700000 }, occ({ due: '2027-03-01', paid: 300000 }))).toBe(300000); });
});

describe('the next period that needs paying', () => {
  it('is the stored date when nothing was paid', () => { expect(effectiveDue(rent, map())).toEqual({ due: '2027-03-01', occ: undefined }); });
  it('moves to the next year once this year is paid, and back if the payment is undone (paid drops to 0)', () => {
    expect(effectiveDue(rent, map(occ({ due: '2027-03-01', paid: 600000 })))!.due).toBe('2028-03-01');
    expect(effectiveDue(rent, map(occ({ due: '2027-03-01', paid: 0 })))!.due).toBe('2027-03-01');
  });
  it('a part payment keeps the same period open with its balance', () => {
    const r = effectiveDue(rent, map(occ({ due: '2027-03-01', paid: 300000 })))!;
    expect(r.due).toBe('2027-03-01'); expect(owed(rent, r.occ)).toBe(300000);
  });
  it('after the lease ends there is nothing more to pay', () => {
    const leased = { ...rent, ends_on: '2027-12-31' };
    expect(effectiveDue(leased, map(occ({ due: '2027-03-01', paid: 600000 })))).toBeNull();
  });
  it('a skipped period is passed over', () => { expect(effectiveDue({ ...rent, frequency: 'monthly', next_due_date: '2027-01-31', anchor_day: 31 }, map(occ({ due: '2027-01-31', skipped: true })))!.due).toBe('2027-02-28'); });
  it('settled only after the 5-minute Undo window has long passed (10 minutes), or when skipped', () => {
    const now = Date.parse('2027-03-01T10:00:00Z');
    expect(isSettled(occ({ due: 'x', paid: 600000, paidAt: '2027-03-01T09:59:00Z' }), now)).toBe(false);
    expect(isSettled(occ({ due: 'x', paid: 600000, paidAt: '2027-03-01T09:40:00Z' }), now)).toBe(true);
    expect(isSettled(occ({ due: 'x', skipped: true }), now)).toBe(true);
    expect(isSettled(occ({ due: 'x', paid: 100 }), now)).toBe(false);
  });
});

describe('reminder stages', () => {
  it('yearly: silent until 60 days out, then one reminder per stage, then the day itself', () => {
    expect(reminderStage('yearly', 82)).toBeNull(); expect(reminderStage('yearly', 61)).toBeNull();
    expect(reminderStage('yearly', 60)).toBe('before60'); expect(reminderStage('yearly', 45)).toBe('before60');
    expect(reminderStage('yearly', 30)).toBe('before30'); expect(reminderStage('yearly', 29)).toBe('before30');
    expect(reminderStage('yearly', 7)).toBe('before7'); expect(reminderStage('yearly', 1)).toBe('before7');
    expect(reminderStage('yearly', 0)).toBe('before0');
  });
  it('a quiet day does not lose a stage: day 55 and day 41 are the same stage as day 60', () => { expect(reminderStage('yearly', 55)).toBe(reminderStage('yearly', 41)); });
  it('half-yearly, quarterly, monthly, weekly', () => {
    expect(reminderStage('half_yearly', 31)).toBeNull(); expect(reminderStage('half_yearly', 30)).toBe('before30');
    expect(reminderStage('quarterly', 14)).toBe('before14'); expect(reminderStage('quarterly', 20)).toBeNull();
    expect(reminderStage('monthly', 3)).toBe('before3'); expect(reminderStage('monthly', 4)).toBeNull(); expect(reminderStage('monthly', 0)).toBe('before0');
    expect(reminderStage('weekly', 1)).toBe('before1'); expect(reminderStage('weekly', 2)).toBeNull();
  });
  it('late: every day for a week, then weekly, and never after 28 days', () => {
    expect(reminderStage('yearly', -1)).toBe('late1'); expect(reminderStage('yearly', -7)).toBe('late7');
    expect(reminderStage('yearly', -8)).toBeNull(); expect(reminderStage('yearly', -14)).toBe('late14'); expect(reminderStage('yearly', -28)).toBe('late28'); expect(reminderStage('yearly', -29)).toBeNull();
  });
  it('a yearly bill gives NO reminder and NO warning in the months before its window', () => { for (const d of [300, 200, 100, 61]) expect(reminderStage('yearly', d)).toBeNull(); });
});

describe('periods with a due date that is not recorded as paid (for the profit note)', () => {
  it('a yearly rent due in March appears for March, and never for the other eleven months', () => {
    const today = '2027-12-09';
    expect(unrecordedInPeriod(rent, map(), '2027-03-01', '2027-04-01', today)).toEqual([{ due: '2027-03-01', expected: 600000, paid: 0 }]);
    for (const [f, t] of [['2027-01-01', '2027-02-01'], ['2027-02-01', '2027-03-01'], ['2027-04-01', '2027-05-01'], ['2027-11-01', '2027-12-01']]) expect(unrecordedInPeriod(rent, map(), f!, t!, today), f).toEqual([]);
  });
  it('not before the due date has arrived, even if the period includes it', () => { expect(unrecordedInPeriod(rent, map(), '2027-03-01', '2027-04-01', '2027-02-10')).toEqual([]); });
  it('not when it was recorded as paid; part-paid shows what was recorded', () => {
    expect(unrecordedInPeriod(rent, map(occ({ due: '2027-03-01', paid: 600000 })), '2027-03-01', '2027-04-01', '2027-03-20')).toEqual([]);
    expect(unrecordedInPeriod(rent, map(occ({ due: '2027-03-01', paid: 200000 })), '2027-03-01', '2027-04-01', '2027-03-20')).toEqual([{ due: '2027-03-01', expected: 600000, paid: 200000 }]);
  });
  it('not for periods before the bill was set up, a skipped period, or after the lease ended', () => {
    expect(unrecordedInPeriod({ ...rent, next_due_date: '2026-03-01', tracking_from: '2026-12-09' }, map(), '2026-03-01', '2026-04-01', '2026-12-20')).toEqual([]);
    expect(unrecordedInPeriod(rent, map(occ({ due: '2027-03-01', skipped: true })), '2027-03-01', '2027-04-01', '2027-03-20')).toEqual([]);
    expect(unrecordedInPeriod({ ...rent, ends_on: '2027-02-28' }, map(), '2027-03-01', '2027-04-01', '2027-03-20')).toEqual([]);
  });
  it('a monthly bill ignored for two months shows both months', () => {
    const sal: BillLike = { expected_amount_ngn: 80000, frequency: 'monthly', next_due_date: '2027-01-28', anchor_day: 28, ends_on: null, tracking_from: '2026-12-09' };
    expect(unrecordedInPeriod(sal, map(), '2027-01-01', '2027-03-01', '2027-02-28').map((x) => x.due)).toEqual(['2027-01-28', '2027-02-28']);
    expect(unrecordedInPeriod(sal, map(), '2027-02-01', '2027-03-01', '2027-02-28').map((x) => x.due)).toEqual(['2027-02-28']);
  });
});

describe('save-up hint', () => { it('only for bills that come less often than monthly', () => { expect(setAsidePerMonth(600000, 'yearly')).toBe(50000); expect(setAsidePerMonth(300000, 'half_yearly')).toBe(50000); expect(setAsidePerMonth(90000, 'quarterly')).toBe(30000); expect(setAsidePerMonth(80000, 'monthly')).toBeNull(); expect(setAsidePerMonth(1000, 'weekly')).toBeNull(); }); });
