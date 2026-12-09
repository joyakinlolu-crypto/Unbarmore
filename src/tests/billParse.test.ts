import { describe, expect, it } from 'vitest';
import { guessCategory, parseBillText, readAmount, readFutureDay } from '../lib/billParse.js';

const TODAY = '2026-12-09';
const ok = (t: string) => { const r = parseBillText(t, TODAY); if (!r.ok) throw new Error(`${t} → ${r.reason}`); return r.bill; };
const why = (t: string) => { const r = parseBillText(t, TODAY); return r.ok ? 'ok' : r.reason; };

describe('reading a bill the way people write it', () => {
  it('annual shop rent, the common Nigerian case', () => {
    expect(ok('ADD BILL Shop rent 600k yearly 1 March')).toEqual({ name: 'Shop rent', amount: 600_000, estimate: false, frequency: 'yearly', due: '2027-03-01', ends: null, category: 'Rent/Utilities' });
  });
  it('every spelling of yearly', () => {
    for (const w of ['yearly', 'every year', 'annually', 'annual', 'a year', 'per year', 'per annum', 'each year']) expect(ok(`add bill shop rent 600k ${w} 1 march`).frequency, w).toBe('yearly');
  });
  it('half a year is its own option, not yearly', () => {
    for (const w of ['half yearly', 'half-yearly', 'half year', 'every 6 months', 'every six months', 'bi-annual', 'twice a year', '6 months']) expect(ok(`add bill shop rent 300k ${w} 1 march`).frequency, w).toBe('half_yearly');
  });
  it('monthly, weekly and quarterly', () => {
    expect(ok('add bill Ngozi salary 80k monthly 28th').frequency).toBe('monthly');
    expect(ok('add bill generator fuel 20k every week tomorrow').frequency).toBe('weekly');
    expect(ok('add bill Service charge 45k every 3 months 15 jan').frequency).toBe('quarterly');
    expect(ok('add bill Shop rent 50k monthly 1 jan').frequency).toBe('monthly');
  });
  it('money written the Nigerian ways', () => {
    for (const [a, n] of [['₦600,000', 600000], ['#50,000', 50000], ['600k', 600000], ['600 thousand', 600000], ['1.2m', 1200000], ['1.5 million', 1500000], ['N45000', 45000], ['NGN 20,000', 20000]] as const) {
      expect(ok(`add bill shop rent ${a} yearly 1 march`).amount, a).toBe(n);
    }
  });
  it('days: 1 March, 1st of March 2027, march, the 28th, 28/12, next month, in 3 weeks, tomorrow', () => {
    expect(readFutureDay('1 March', TODAY)!.iso).toBe('2027-03-01');
    expect(readFutureDay('1st of March 2027', TODAY)!.iso).toBe('2027-03-01');
    expect(readFutureDay('march', TODAY)!.iso).toBe('2027-03-01');
    expect(readFutureDay('9 december', TODAY)!.iso).toBe('2026-12-09');               // today counts
    expect(readFutureDay('8 december', TODAY)!.iso).toBe('2027-12-08');               // already passed this year: next year
    expect(readFutureDay('the 28th', TODAY)!.iso).toBe('2026-12-28');
    expect(readFutureDay('the 5th', TODAY)!.iso).toBe('2027-01-05');
    expect(readFutureDay('28/12', TODAY)!.iso).toBe('2026-12-28');
    expect(readFutureDay('next month', TODAY)!.iso).toBe('2027-01-09');
    expect(readFutureDay('in 3 weeks', TODAY)!.iso).toBe('2026-12-30');
    expect(readFutureDay('tomorrow', TODAY)!.iso).toBe('2026-12-10');
    expect(readFutureDay('2027-03-01', TODAY)!.iso).toBe('2027-03-01');
  });
  it('"1.5 million" is an amount, never the 1st of May', () => { expect(readAmount('shop rent 1.5 million')!.amount).toBe(1_500_000); expect(ok('add bill shop rent 1.5 million yearly 1 march').due).toBe('2027-03-01'); });
  it('"about 20k" is an estimate (a bill whose amount changes, like electricity)', () => {
    const b = ok('add bill Electricity about 20k monthly 5th');
    expect(b).toMatchObject({ amount: 20000, estimate: true, category: 'Rent/Utilities', due: '2027-01-05' });
  });
  it('the end of a lease', () => { expect(ok('add bill Shop rent 600k yearly 1 March until 28 Feb 2028')).toMatchObject({ due: '2027-03-01', ends: '2028-02-28' }); });
  it('works without the words ADD BILL, with extra words, and with Pidgin fillers', () => {
    expect(ok('shop rent 600k yearly 1 march').name).toBe('Shop rent');
    expect(ok('Add a bill: my shop rent is 600k every year due 1 March').name).toBe('Shop rent');
    expect(ok('new bill Ngozi salary na 80k monthly 28th').name).toBe('Ngozi salary');
  });
  it('guesses the category from the name', () => {
    expect(guessCategory('Shop rent')).toBe('Rent/Utilities'); expect(guessCategory('Ngozi salary')).toBe('Salaries'); expect(guessCategory('MTN data')).toBe('Data/Airtime');
    expect(guessCategory('Generator fuel')).toBe('Fuel/Diesel'); expect(guessCategory('LAWMA')).toBe('Taxes/Levies'); expect(guessCategory('Something odd')).toBe('Other');
  });
  it('says what is missing, never guesses', () => {
    expect(why('add bill shop rent yearly 1 march')).toBe('no_amount');
    expect(why('add bill shop rent 600k 1 march')).toBe('no_frequency');
    expect(why('add bill shop rent 600k yearly')).toBe('no_date');
    expect(why('add bill 600k yearly 1 march')).toBe('no_name');
    expect(why('add bill shop rent 5000000000 yearly 1 march')).toBe('no_amount');
  });
  it('a date that is wrong or too far away is refused', () => {
    expect(why('add bill shop rent 600k yearly 31 feb')).toBe('bad_date');
    expect(why('add bill fuel 20k weekly 1 march')).toBe('date_far');          // a weekly bill due in 12 weeks
    expect(why('add bill shop rent 600k yearly 1 march 2030')).toBe('date_far');
    expect(why('add bill shop rent 600k yearly 1 march until 1 jan 2027')).toBe('ends_before');
    expect(why('add bill shop rent 600k yearly 2026-12-01')).toBe('date_past');
  });
});
