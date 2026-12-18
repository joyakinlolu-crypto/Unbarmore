/** Room tabs: the rules without a database. */
import { describe, expect, it } from 'vitest';
import { amountOf, billOf, checkoutDrafts, cleanLabel, endDate, labelKey, morningTabLines, parseSectionsCommand, parseTabCommand, sectionOf, type TabItem } from '../lib/tabs.js';

describe('room names', () => {
  it('"room 4", "ROOM  4", "room4" are the same room', () => {
    expect(['room 4', 'ROOM  4', 'room4', 'Room 4'].map(cleanLabel)).toEqual(['Room 4', 'Room 4', 'Room 4', 'Room 4']);
    expect(['room 4', 'ROOM  4', 'room4'].map((x) => labelKey(cleanLabel(x)!))).toEqual(['room4', 'room4', 'room4']);
  });
  it('suites and tables work, a single letter only after suite/chalet/apartment/flat', () => {
    expect(cleanLabel('suite a')).toBe('Suite A'); expect(cleanLabel('Table 12')).toBe('Table 12'); expect(cleanLabel('room 12b')).toBe('Room 12B');
    expect(cleanLabel('room a')).toBeNull(); expect(cleanLabel('table b')).toBeNull();
  });
  it('anything else is not a room', () => { for (const x of ['', 'hello', 'room', 'room 4444', 'bedroom 4', null, undefined]) expect(cleanLabel(x as string)).toBeNull(); });
});

describe('sections', () => {
  it.each([['2 jollof rice', 'Food'], ['suya', 'Food'], ['breakfast', 'Food'], ['3 star beer', 'Bar'], ['bottled water', 'Bar'], ['malt', 'Bar'], ['2 nights', 'Rooms'], ['late checkout', 'Rooms'], ['extra bed', 'Rooms'], ['laundry', 'Other']])('%s → %s', (item, want) => { expect(sectionOf(item)).toBe(want); });
  it('what the owner NAMES wins over the words', () => { expect(sectionOf('laundry', 'Rooms')).toBe('Rooms'); expect(sectionOf('jollof', 'bar')).toBe('Bar'); expect(sectionOf('jollof', 'nonsense')).toBe('Food'); });
});

describe('amounts and dates', () => {
  it('6k, 1.5k, 6,000, 2m', () => { expect(['6k', '1.5k', '6,000', '2m', '6000', ' 30K '].map(amountOf)).toEqual([6000, 1500, 6000, 2_000_000, 6000, 30000]); });
  it('not an amount', () => { for (const x of ['', 'k', '0', '-5', 'six', '1e6', '5 naira', '9999999999']) expect(amountOf(x), x).toBeNull(); });
  it('a stay ends the night count after it starts, across months', () => { expect(endDate('2026-12-30', 3)).toBe('2027-01-02'); expect(endDate('2026-12-18', 1)).toBe('2026-12-19'); });
});

describe('typed commands', () => {
  it('opening a room', () => {
    expect(parseTabCommand('OPEN ROOM 4 Mr Okon 3 nights 30k a night deposit 50k transfer')).toEqual({ kind: 'open', label: 'Room 4', guest: 'Mr Okon', phone: null, nights: 3, rate: 30000, deposit: 50000, method: 'transfer' });
    expect(parseTabCommand('check in suite a Mrs Ade 2 nights 45,000 per night')).toMatchObject({ kind: 'open', label: 'Suite A', guest: 'Mrs Ade', nights: 2, rate: 45000, deposit: null });
    expect(parseTabCommand('open room 7 Chika')).toEqual({ kind: 'open', label: 'Room 7', guest: 'Chika', phone: null, nights: null, rate: null, deposit: null, method: null });
    expect(parseTabCommand('open room 7')).toMatchObject({ kind: 'open', guest: null });
  });
  it('the guest\'s phone number: taken out of the name, never confused with an amount, all the usual ways of writing it', () => {
    expect(parseTabCommand('open room 4 Mr Okon 08031234567 3 nights 30k a night deposit 50k')).toEqual({ kind: 'open', label: 'Room 4', guest: 'Mr Okon', phone: '2348031234567', nights: 3, rate: 30000, deposit: 50000, method: null });
    expect(parseTabCommand('open room 4 Ada 0803 123 4567')).toMatchObject({ guest: 'Ada', phone: '2348031234567' });
    expect(parseTabCommand('open room 4 Ada +234 803 123 4567 1 night 20k a night')).toMatchObject({ guest: 'Ada', phone: '2348031234567', nights: 1, rate: 20000 });
    expect(parseTabCommand('open room 4 Ada 0705-123-4567')).toMatchObject({ phone: '2347051234567' });
    expect(parseTabCommand('open room 4 Ada deposit 50000 3 nights 30000 a night')).toMatchObject({ phone: null, deposit: 50000, nights: 3, rate: 30000 });
    expect(parseTabCommand('open room 4 Ada deposit 08031234567')).toMatchObject({ phone: '2348031234567' });
    expect(parseTabCommand('open room 4 Ada 12345')).toMatchObject({ phone: null });
  });
  it('ROOM 4 PHONE 0803…: only a real number', () => {
    expect(parseTabCommand('room 4 phone 08031234567')).toEqual({ kind: 'phone', label: 'Room 4', phone: '2348031234567' });
    expect(parseTabCommand('ROOM 4 NUMBER 0803 123 4567')).toEqual({ kind: 'phone', label: 'Room 4', phone: '2348031234567' });
    for (const t of ['room 4 phone 12345678901', 'room 4 phone', 'room 4 phone 30k', 'room 4 phone 0803']) expect(parseTabCommand(t), t).toBeNull();
  });
  it('adding charges: the line total, or "each"', () => {
    expect(parseTabCommand('ROOM 4 ordered 2 jollof 6k')).toEqual({ kind: 'charge', label: 'Room 4', item: 'jollof', qty: 2, amount: 6000 });
    expect(parseTabCommand('room 4 star beer 1500 each')).toEqual({ kind: 'charge', label: 'Room 4', item: 'star beer', qty: 1, amount: 1500 });
    expect(parseTabCommand('room 4 3 star beer 1500 each')).toEqual({ kind: 'charge', label: 'Room 4', item: 'star beer', qty: 3, amount: 4500 });
    expect(parseTabCommand('room 4: 2 nights 60k')).toMatchObject({ kind: 'charge', item: 'nights', qty: 2, amount: 60000 });
  });
  it('the bill, all rooms, checkout, cancel, deposit, name', () => {
    expect(parseTabCommand('ROOM 4')).toEqual({ kind: 'show', label: 'Room 4' });
    expect(parseTabCommand('bill room 4')).toEqual({ kind: 'show', label: 'Room 4' });
    expect(parseTabCommand('TABS')).toEqual({ kind: 'show', label: null });
    expect(parseTabCommand('room 4 checkout')).toEqual({ kind: 'checkout', label: 'Room 4', pay: null });
    expect(parseTabCommand('checkout room 4 cash')).toEqual({ kind: 'checkout', label: 'Room 4', pay: 'cash' });
    expect(parseTabCommand('room 4 check out owes')).toEqual({ kind: 'checkout', label: 'Room 4', pay: 'owes' });
    expect(parseTabCommand('cancel room 4')).toEqual({ kind: 'cancel', label: 'Room 4' });
    expect(parseTabCommand('room 4 deposit 20k cash')).toEqual({ kind: 'deposit', label: 'Room 4', amount: 20000, method: 'cash' });
    expect(parseTabCommand('room 4 name Mr Okon')).toEqual({ kind: 'name', label: 'Room 4', guest: 'Mr Okon' });
  });
  it('things that are NOT room commands stay out of the way', () => {
    for (const t of ['sold 2 lace 50k', 'hello', 'room', 'room a couple of beers 3k', 'bedroom 4 paint 5k', 'room 4 checkout cash pos', 'cancel room 4 cash', 'room 4 ordered', 'room 4 ordered jollof', 'tabs please', 'a'.repeat(300), '', 'room 4 checkout 5k'])
      expect(parseTabCommand(t), t).toBeNull();
  });
  it('a reserved word is never an item', () => { for (const t of ['room 4 deposit 5k 3', 'room 4 cancel 5k', 'room 4 bill 5k']) expect(parseTabCommand(t)?.kind === 'charge', t).toBe(false); });
  it('SECTIONS', () => { expect(['sections', 'SECTION WEEK', 'sections month', 'sections yesterday'].map(parseSectionsCommand)).toEqual(['today', 'week', 'month', 'yesterday']); for (const t of ['sectionsx', 'sections year', 'my sections']) expect(parseSectionsCommand(t)).toBeNull(); });
});

const item = (name: string, qty: number, amount: number, section: TabItem['section']): TabItem => ({ item: name, qty, unit: amount / qty, amount, section });

describe('the bill', () => {
  it('charged, held, to pay, to hand back', () => {
    expect(billOf([{ amount: 90000 }, { amount: 6000 }], [{ amount: 50000 }])).toEqual({ charged: 96000, held: 50000, balance: 46000, refund: 0 });
    expect(billOf([{ amount: 30000 }], [{ amount: 50000 }])).toEqual({ charged: 30000, held: 50000, balance: 0, refund: 20000 });
    expect(billOf([], [])).toEqual({ charged: 0, held: 0, balance: 0, refund: 0 });
  });
});

describe('checkout becomes ordinary sales', () => {
  const items = [item('3 nights', 3, 90000, 'Rooms'), item('jollof', 2, 6000, 'Food'), item('star beer', 3, 4500, 'Bar')];
  it('the deposit and what is paid now are spread in order; the rest is the guest\'s debt; every line carries its section, tab and room', () => {
    const d = checkoutDrafts({ label: 'Room 4', tabId: 't1', guest: 'Mr Okon', items, deposits: [{ amount: 50000, method: 'transfer' }], payNow: { amount: 50500, method: 'cash' } });
    expect(d.map((x) => [x.section, x.total_amount_ngn, x.amount_paid_ngn])).toEqual([['Rooms', 90000, 90000], ['Food', 6000, 6000], ['Bar', 4500, 4500]]);
    expect(d.every((x) => x.tab_id === 't1' && x.tab_label === 'Room 4' && x.customer_name === 'Mr Okon' && x.tx_type === 'sale')).toBe(true);
    expect(d.reduce((a, x) => a + x.amount_paid_ngn, 0)).toBe(100500);
  });
  it('unpaid money stays unpaid (a debt on the guest), and an unpaid line is "credit"', () => {
    const d = checkoutDrafts({ label: 'Room 4', tabId: 't1', guest: 'Mr Okon', items, deposits: [{ amount: 50000, method: 'transfer' }], payNow: null });
    expect(d.map((x) => x.amount_paid_ngn)).toEqual([50000, 0, 0]);
    expect(d.map((x) => x.payment_method)).toEqual(['transfer', 'credit', 'credit']);
    expect(d.reduce((a, x) => a + (x.total_amount_ngn - x.amount_paid_ngn), 0)).toBe(50500);
  });
  it('a deposit bigger than the bill never makes an entry bigger than its line', () => {
    const d = checkoutDrafts({ label: 'Room 4', tabId: 't1', guest: null, items: [item('1 night', 1, 30000, 'Rooms')], deposits: [{ amount: 50000, method: 'cash' }], payNow: null });
    expect(d).toHaveLength(1); expect(d[0]!.amount_paid_ngn).toBe(30000);
  });
  it('the money counted never exceeds the money charged, and never exceeds money received', () => {
    for (const [dep, now] of [[0, 0], [10, 0], [100500, 0], [200000, 0], [50000, 50500], [0, 100500]] as const) {
      const d = checkoutDrafts({ label: 'Room 4', tabId: 't', guest: 'x', items, deposits: dep ? [{ amount: dep, method: 'cash' }] : [], payNow: now ? { amount: now, method: 'cash' } : null });
      const got = d.reduce((a, x) => a + x.amount_paid_ngn, 0);
      expect(got).toBe(Math.min(100500, dep + now));
      for (const x of d) expect(x.amount_paid_ngn).toBeLessThanOrEqual(x.total_amount_ngn);
    }
  });
});

describe('the morning note', () => {
  const t = (label: string, end: string | null, charged = 1000, guest: string | null = 'Ada') => ({ label, guest, expectedEnd: end, charged });
  it('nothing open, nothing said', () => { expect(morningTabLines([], '2026-12-18')).toEqual([]); });
  it('who leaves today, who is past their date, and what is on open tabs', () => {
    const l = morningTabLines([t('Room 4', '2026-12-18', 96000, 'Mr Okon'), t('Room 2', '2026-12-16'), t('Room 9', '2026-12-25')], '2026-12-18').join('\n');
    expect(l).toContain('Checking out today: Room 4 (Mr Okon)'); expect(l).toContain('Past their date: Room 2 (Ada), 2 days'); expect(l).toContain('3 open tabs, ₦98,000 charged so far (not in your sales until checkout)');
  });
  it('a stay with no end date is not "past its date"', () => { expect(morningTabLines([t('Room 4', null)], '2026-12-18').join('\n')).not.toMatch(/Past|today/); });
});
