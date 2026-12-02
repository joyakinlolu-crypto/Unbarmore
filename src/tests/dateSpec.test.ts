import { describe, expect, it } from 'vitest';
import { parseDateSpec, splitDate, dayLabel, lagosDay, MAX_BACK_DAYS } from '../lib/dateSpec.js';

// Monday 7 Dec 2026, 21:30 in Lagos (20:30 UTC)
const NOW = new Date('2026-12-07T20:30:00Z');
const day = (s: string, now = NOW) => { const r = parseDateSpec(s, now); return r.kind === 'date' ? r.day : r.reason; };

describe('parseDateSpec', () => {
  it('reads relative days', () => {
    expect(day('yesterday')).toBe('2026-12-06');
    expect(day('Yesterday!')).toBe('2026-12-06');
    expect(day('last night')).toBe('2026-12-06');
    expect(day('day before yesterday')).toBe('2026-12-05');
    expect(day('3 days ago')).toBe('2026-12-04');
    expect(day('today')).toBe('2026-12-07');
  });

  it('weekday = the most recent such day; "last" never means today', () => {
    expect(day('Monday')).toBe('2026-12-07');          // today is Monday
    expect(day('last Monday')).toBe('2026-11-30');
    expect(day('Sunday')).toBe('2026-12-06');
    expect(day('sat')).toBe('2026-12-05');
    expect(day('Tuesday')).toBe('2026-12-01');
  });

  it('reads day-and-month in the ways owners write them, day first (Nigerian order)', () => {
    for (const s of ['28 Nov', '28th November', 'Nov 28', 'November 28th', '28/11', '28-11', '28.11', '28/11/2026', '28/11/26', '2026-11-28', 'on the 28th of Nov', 'Dated 28 Nov'])
      expect(day(s)).toBe('2026-11-28');
    expect(day('5/12')).toBe('2026-12-05');            // 5 December, never 12 May
  });

  it('a day with no year means the latest such day that is not in the future', () => {
    expect(day('28 Dec', new Date('2027-01-03T10:00:00Z'))).toBe('2026-12-28');
    expect(day('28 Dec')).toBe('future');
  });

  it('midday Lagos time for another day, the real time for today', () => {
    const y = parseDateSpec('yesterday', NOW);
    expect(y.kind === 'date' && y.iso).toBe('2026-12-06T11:00:00.000Z');         // 12:00 WAT
    expect(y.kind === 'date' && y.today).toBe(false);
    const t = parseDateSpec('today', NOW);
    expect(t.kind === 'date' && t.iso).toBe(NOW.toISOString());
    expect(t.kind === 'date' && t.today).toBe(true);
  });

  it('uses the LAGOS day, not the server day (00:30 in Lagos is still yesterday in UTC)', () => {
    const justAfterMidnight = new Date('2026-12-07T23:30:00Z');                  // 00:30 on Tue 8 Dec in Lagos
    expect(day('yesterday', justAfterMidnight)).toBe('2026-12-07');
    expect(day('today', justAfterMidnight)).toBe('2026-12-08');
  });

  it(`refuses the future and anything older than ${MAX_BACK_DAYS} days, and says which`, () => {
    expect(day('tomorrow')).toBe('unreadable');
    expect(day('8 Dec')).toBe('future');
    expect(day('2027-01-01')).toBe('future');
    expect(day(`${MAX_BACK_DAYS} days ago`)).toBe('2026-11-23');
    expect(day(`${MAX_BACK_DAYS + 1} days ago`)).toBe('too_old');
    expect(day('1 Oct')).toBe('too_old');
    expect(day('28/11/2025')).toBe('too_old');
  });

  it('refuses what is not a day', () => {
    for (const s of ['', '   ', 'honey', 'sold 2 honey', '31 Feb', '32/1', '0/12', 'Monday morning sales', '12', 'last', null, undefined])
      expect(day(s as string)).toBe('unreadable');
  });
});

describe('splitDate', () => {
  const sp = (s: string) => { const r = splitDate(s, NOW); return r ? { day: r.spec.kind === 'date' ? r.spec.day : r.spec.reason, rest: r.rest } : null; };

  it('takes a date off the front', () => {
    expect(sp('Yesterday: sold 2 honey 7k to Ada')).toEqual({ day: '2026-12-06', rest: 'sold 2 honey 7k to Ada' });
    expect(sp('yesterday sold 2 honey 7k')).toEqual({ day: '2026-12-06', rest: 'sold 2 honey 7k' });
    expect(sp('On Sunday sold 2 honey 7k')).toEqual({ day: '2026-12-06', rest: 'sold 2 honey 7k' });
    expect(sp('28 Nov - sold 2 honey 7k')).toEqual({ day: '2026-11-28', rest: 'sold 2 honey 7k' });
    expect(sp('28/11, sold 2 honey 7k')).toEqual({ day: '2026-11-28', rest: 'sold 2 honey 7k' });
    expect(sp('3 days ago: sold 2 honey 7k')).toEqual({ day: '2026-12-04', rest: 'sold 2 honey 7k' });
  });

  it('keeps every line of a long catch-up message', () => {
    const r = sp('Yesterday:\nsold 2 honey 7k to Ada\nsold 3 oil 5k to Femi');
    expect(r?.day).toBe('2026-12-06');
    expect(r?.rest).toBe('sold 2 honey 7k to Ada\nsold 3 oil 5k to Femi');
  });

  it('takes a date off the end, but only with a clear cue', () => {
    expect(sp('sold 2 honey 7k yesterday')).toEqual({ day: '2026-12-06', rest: 'sold 2 honey 7k' });
    expect(sp('sold 2 honey 7k on Sunday')).toEqual({ day: '2026-12-06', rest: 'sold 2 honey 7k' });
    expect(sp('sold 2 honey 7k on 28 Nov.')).toEqual({ day: '2026-11-28', rest: 'sold 2 honey 7k' });
    expect(sp('sold 2 honey 7k last friday')).toEqual({ day: '2026-12-04', rest: 'sold 2 honey 7k' });
    expect(sp('sold 3 sat')).toBeNull();                              // a bare weekday at the end is not a date
    expect(sp('sold 2 honey 7k on credit')).toBeNull();
    expect(sp('sold 2 honey 7k to Mon')).toBeNull();
  });

  it('a named date that cannot be used is reported, not dropped', () => {
    expect(sp('1 Oct: sold 2 honey 7k')).toEqual({ day: 'too_old', rest: 'sold 2 honey 7k' });
    expect(sp('sold 2 honey 7k on 20 Dec')).toEqual({ day: 'future', rest: 'sold 2 honey 7k' });
  });

  it('leaves everything else alone', () => {
    expect(sp('sold 2 honey 7k')).toBeNull();
    expect(sp('yesterday')).toBeNull();                               // nothing after the date
    expect(sp('')).toBeNull();
    expect(sp('Honey 250ml, 7k')).toBeNull();
    expect(sp('2 honey 7k')).toBeNull();
  });
});

describe('labels', () => {
  it('names the Lagos day', () => {
    expect(dayLabel('2026-12-06T11:00:00.000Z')).toBe('Sunday 6 Dec');
    expect(lagosDay('2026-12-06T23:30:00.000Z')).toBe('2026-12-07');
  });
});
