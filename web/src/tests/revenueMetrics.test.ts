import { describe, expect, it } from 'vitest';
import { abandoned, attemptStats, funnel, isPayingNow, lapsedPlans, nameKey, paymentReasons, planIncome, readyToPay, reasonLabel, repeatGroups, type Attempt, type PlanPayment, type PromptHit, type RevShop } from '@/lib/revenueMetrics';

const NOW = Date.parse('2026-12-22T10:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const H = 3_600_000, D = 86_400_000;
const shop = (o: Partial<RevShop> & { id: string }): RevShop => ({ name: `Shop ${o.id}`, phone: `2348030000${o.id.length}${o.id.charCodeAt(0) % 10}`, tier: 'free_limited', cycle: 'monthly', status: 'trying', createdAt: ago(10 * D), trialEndsAt: ago(3 * D), expiresAt: ago(3 * D), hasEntries: true, activeDays7: 2, entries7: 6, revenue30: 100000, ...o });
const att = (o: Partial<Attempt> & { business_id: string }): Attempt => ({ tier: 'starter_5k', cycle: 'monthly', method: 'card', source: 'whatsapp', amount_ngn: 10000, paystack_reference: null, created_at: ago(5 * H), ...o });
const pay = (o: Partial<PlanPayment> & { business_id: string }): PlanPayment => ({ reference: 'r', amount_ngn: 10000, at: ago(2 * D), tier: 'starter_5k', ...o });

describe('who is paying', () => {
  it('on a paid plan that has not run out', () => {
    expect(isPayingNow({ tier: 'lite', expiresAt: new Date(NOW + D).toISOString() }, NOW)).toBe(true);
    expect(isPayingNow({ tier: 'lite', expiresAt: ago(H) }, NOW)).toBe(false); expect(isPayingNow({ tier: 'free_limited', expiresAt: new Date(NOW + D).toISOString() }, NOW)).toBe(false);
  });
});

describe('where new shops get to', () => {
  const shops = [
    shop({ id: 'a', createdAt: ago(5 * D), status: 'habit' }), shop({ id: 'b', createdAt: ago(8 * D), hasEntries: false, status: 'never_started' }),
    shop({ id: 'c', createdAt: ago(20 * D), tier: 'starter_5k', expiresAt: new Date(NOW + 10 * D).toISOString(), status: 'trying' }), shop({ id: 'old', createdAt: ago(80 * D), status: 'habit' }),
  ];
  it('counts only shops that signed up in the last 30 days, each step as a share of them', () => {
    const s = funnel(shops, [att({ business_id: 'a' }), att({ business_id: 'c' }), att({ business_id: 'old' })], [], NOW);
    expect(s.map((x) => [x.label.split(' (')[0], x.n, x.pctOfSignups])).toEqual([['Signed up', 3, 100], ['Recorded something', 2, 67], ['In the habit now', 1, 33], ['Opened a payment link', 2, 67], ['Paid for a plan', 1, 33]]);
  });
  it('a shop that paid and has since lapsed still counts as having paid', () => {
    const s = funnel([shop({ id: 'z', createdAt: ago(9 * D) })], [], [pay({ business_id: 'z' })], NOW);
    expect(s[4]!.n).toBe(1);
  });
  it('no signups: zeros, no divide-by-zero', () => { expect(funnel([], [], [], NOW).every((x) => x.n === 0 && x.pctOfSignups === 0)).toBe(true); });
});

describe('does an opened payment link get paid?', () => {
  const attempts = [
    att({ business_id: 'a', method: 'card', source: 'whatsapp', paystack_reference: 'p1' }), att({ business_id: 'b', method: 'card', source: 'web', paystack_reference: 'p2' }),
    att({ business_id: 'c', method: 'transfer', source: 'whatsapp', paystack_reference: 'p3' }), att({ business_id: 'd', method: 'transfer', source: 'whatsapp', paystack_reference: 'p4' }),
    att({ business_id: 'e', method: 'transfer', source: 'web', paystack_reference: 'p5', created_at: ago(20 * 60_000) }),   // opened 20 minutes ago: too soon to judge
    att({ business_id: 'old', paystack_reference: 'p6', created_at: ago(40 * D) }),                                          // outside the 30 days
  ];
  const payments = [pay({ business_id: 'a', reference: 'p1' }), pay({ business_id: 'c', reference: 'p3' }), pay({ business_id: 'd', reference: 'p4' })];
  it('by way of paying and by where the link was opened; the newest links are not held against the rate', () => {
    const s = attemptStats(attempts, payments, NOW);
    expect(s.all).toEqual({ opened: 5, paid: 3, ratePct: 75 });                      // 4 old enough links, 3 paid
    expect(s.card).toEqual({ opened: 2, paid: 1, ratePct: 50 }); expect(s.transfer).toEqual({ opened: 3, paid: 2, ratePct: 100 });
    expect(s.whatsapp).toEqual({ opened: 3, paid: 3, ratePct: 100 }); expect(s.web).toEqual({ opened: 2, paid: 0, ratePct: 0 });
  });
  it('no links yet: no rate, not zero percent', () => { expect(attemptStats([], [], NOW).all).toEqual({ opened: 0, paid: 0, ratePct: null }); });
});

describe('opened a link and did not pay', () => {
  const shops = [shop({ id: 'a' }), shop({ id: 'b' }), shop({ id: 'c' }), shop({ id: 'd', tier: 'lite', expiresAt: new Date(NOW + 5 * D).toISOString() }), shop({ id: 'e' })];
  it('one line per shop (its latest link), newest first; skips paid links, shops now paying, links under an hour old and ones over 14 days old', () => {
    const attempts = [
      att({ business_id: 'a', paystack_reference: 'a1', created_at: ago(30 * H) }), att({ business_id: 'a', paystack_reference: 'a2', created_at: ago(6 * H), method: 'transfer', tier: 'growth_15k', amount_ngn: 25000 }),
      att({ business_id: 'b', paystack_reference: 'b1', created_at: ago(3 * D) }), att({ business_id: 'c', paystack_reference: 'c1', created_at: ago(2 * D) }),   // c paid below
      att({ business_id: 'd', paystack_reference: 'd1', created_at: ago(2 * D) }),                                                                                       // d is paying now
      att({ business_id: 'e', paystack_reference: 'e1', created_at: ago(20 * 60_000) }),                                                                                // too soon
      att({ business_id: 'x', paystack_reference: 'x1', created_at: ago(20 * D) }),
    ];
    const out = abandoned(attempts, [pay({ business_id: 'c', reference: 'c1' })], shops, NOW);
    expect(out.map((o) => o.id)).toEqual(['a', 'b']);
    expect(out[0]).toMatchObject({ tier: 'growth_15k', method: 'transfer', amount: 25000, hoursAgo: 6 });
  });
  it('a shop that opened a link, then paid a later one, is not listed', () => {
    const out = abandoned([att({ business_id: 'a', paystack_reference: 'old', created_at: ago(3 * D) }), att({ business_id: 'a', paystack_reference: 'new', created_at: ago(2 * D) })], [pay({ business_id: 'a', reference: 'new' })], shops, NOW);
    expect(out).toEqual([]);
  });
});

describe('ready to pay', () => {
  it('shops in the daily habit that are not paying, biggest sales first; paying shops and shops not in the habit are left out', () => {
    const shops = [shop({ id: 'a', status: 'habit', revenue30: 50000, tier: 'trial', trialEndsAt: new Date(NOW + 2 * D).toISOString() }), shop({ id: 'b', status: 'habit', revenue30: 900000 }), shop({ id: 'c', status: 'trying' }),
      shop({ id: 'd', status: 'habit', tier: 'starter_5k', expiresAt: new Date(NOW + 9 * D).toISOString() })];
    const out = readyToPay(shops, [att({ business_id: 'b', created_at: ago(7 * H) })], NOW);
    expect(out.map((r) => r.id)).toEqual(['b', 'a']);
    expect(out[0]).toMatchObject({ lastLinkHoursAgo: 7, trialDaysLeft: null }); expect(out[1]).toMatchObject({ trialDaysLeft: 2, lastLinkHoursAgo: null });
  });
});

describe('what we lost', () => {
  it('shops that paid before and are not paying now, valued by what they paid; annual spread over 12 months; an unnamed big payment treated as a year', () => {
    const shops = [shop({ id: 'a' }), shop({ id: 'b' }), shop({ id: 'c' }), shop({ id: 'd', tier: 'lite', expiresAt: new Date(NOW + 3 * D).toISOString() }), shop({ id: 'never' })];
    const payments = [
      pay({ business_id: 'a', tier: 'growth_15k', amount_ngn: 25000 }), pay({ business_id: 'b', tier: 'starter_5k', amount_ngn: 100000, at: ago(40 * D) }), pay({ business_id: 'c', tier: null, amount_ngn: 120000 }),
      pay({ business_id: 'c', tier: null, amount_ngn: 10000, at: ago(50 * D), reference: 'old' }), pay({ business_id: 'd', tier: 'lite', amount_ngn: 5000 }),
    ];
    const { rows, monthlyLost } = lapsedPlans(shops, payments, NOW);
    expect(rows.map((r) => [r.id, r.monthly])).toEqual([['a', 25000], ['c', 10000], ['b', 8333]]);
    expect(monthlyLost).toBe(43333); expect(rows[0]).toMatchObject({ lastTier: 'growth_15k', daysAgo: 3 });
  });
});

describe('plan income', () => {
  it('adds the plan payments of the last 30 days and counts the shops', () => {
    expect(planIncome([pay({ business_id: 'a', amount_ngn: 25000 }), pay({ business_id: 'a', amount_ngn: 25000, at: ago(5 * D) }), pay({ business_id: 'b', amount_ngn: 5000 }), pay({ business_id: 'c', amount_ngn: 9999, at: ago(45 * D) })], NOW)).toEqual({ ngn: 55000, payments: 3, shops: 2 });
  });
});

describe('the same business name on different numbers', () => {
  it('nameKey keeps what makes a name that business: ignores case, accents, punctuation, filler words and plurals, and the word order; gives nothing for a name with nothing distinctive', () => {
    expect(nameKey("Ada's Fabrics Ltd")).toBe(nameKey('ADA FABRIC STORES')); expect(nameKey('Bọla Hair & Beauty')).toBe(nameKey('beauty hair bola'.replace('bola', 'Bọla')));
    expect(nameKey('Kemi  Stores')).toBe('kemi'); expect(nameKey('Ada Fabrics')).not.toBe(nameKey('Ada Foods'));
    for (const n of ['My Business', 'The Shop', '', 'A', 'Ltd Nigeria']) expect(nameKey(n), n).toBe('');
  });
  it('groups shops with the same name under 2 or more different phone numbers, newest group first, and says whether one of them is paying', () => {
    const shops = [
      shop({ id: 'a1', name: 'Ada Fabrics', phone: '2348030000001', createdAt: ago(40 * D) }), shop({ id: 'a2', name: 'ADA FABRIC STORE', phone: '2348030000002', createdAt: ago(5 * D) }),
      shop({ id: 'k1', name: 'Kemi Hair', phone: '2348030000003', createdAt: ago(30 * D), tier: 'starter_5k', expiresAt: new Date(NOW + 9 * D).toISOString() }), shop({ id: 'k2', name: "Kemi's Hair", phone: '2348030000004', createdAt: ago(12 * D) }),
      shop({ id: 'z1', name: 'Zainab Bakes', phone: '2348030000005' }),
    ];
    const g = repeatGroups(shops, NOW);
    expect(g.map((x) => x.shops.map((s) => s.id))).toEqual([['a1', 'a2'], ['k1', 'k2']]);          // the group with the newest sign-up first; oldest first inside a group
    expect(g.map((x) => x.paid)).toEqual([false, true]); expect(g[0]).toMatchObject({ firstAt: ago(40 * D), lastAt: ago(5 * D) });
  });
  it('one shop that appears twice on the SAME number, nameless shops and one-off names are not flagged', () => {
    expect(repeatGroups([shop({ id: 'x1', name: 'Ada Fabrics', phone: '2348031111111' }), shop({ id: 'x2', name: 'Ada Fabrics', phone: '2348031111111' })], NOW)).toEqual([]);
    expect(repeatGroups([shop({ id: 'n1', name: 'My Business', phone: '2348032222221' }), shop({ id: 'n2', name: 'My Business', phone: '2348032222222' })], NOW)).toEqual([]);
    expect(repeatGroups([], NOW)).toEqual([]);
  });
});

describe('what led them to pay', () => {
  const hit = (business_id: string, metric: string, ms: number): PromptHit => ({ business_id, metric, created_at: ago(ms) });
  const row = (v: ReturnType<typeof paymentReasons>, key: string) => v.rows.find((r) => r.key === key);
  it('a first payment is credited to the LAST limit or offer the shop saw in the 3 days before it opened the payment link', () => {
    const v = paymentReasons(
      [hit('a', 'prompt:debts', 30 * H), hit('a', 'tx_logged_this_month', 6 * H)],
      [att({ business_id: 'a', created_at: ago(2 * H), paystack_reference: 'ref1' })],
      [pay({ business_id: 'a', reference: 'ref1', at: ago(1 * H) })], NOW);
    expect(row(v, 'tx_logged_this_month')).toMatchObject({ shops: 1, opened: 1, paid: 1, wall: true });
    expect(row(v, 'prompt:debts')).toMatchObject({ shops: 1, opened: 0, paid: 0, wall: false });
    expect(v.firstPayers).toBe(1); expect(v.explained).toBe(1);
  });
  it('anything older than 72 hours before the link does not count, and the payment is "nothing recorded"', () => {
    const v = paymentReasons([hit('a', 'flyers', 75 * H)], [att({ business_id: 'a', created_at: ago(1 * H), paystack_reference: 'r1' })], [pay({ business_id: 'a', reference: 'r1', at: ago(30 * 60_000) })], NOW);
    expect(row(v, 'none')).toMatchObject({ opened: 1, paid: 1 }); expect(v.explained).toBe(0);
    const edge = paymentReasons([hit('a', 'flyers', 72 * H)], [att({ business_id: 'a', created_at: ago(0) })], [], NOW); expect(row(edge, 'flyers')?.opened).toBe(1);   // exactly 72 hours still counts
  });
  it('something shown AFTER the link was opened can not have led to it', () => {
    const v = paymentReasons([hit('a', 'prompt:trial_ending', 1 * H)], [att({ business_id: 'a', created_at: ago(3 * H), paystack_reference: 'r1' })], [pay({ business_id: 'a', reference: 'r1', at: ago(2 * H) })], NOW);
    expect(row(v, 'none')).toMatchObject({ opened: 1, paid: 1 }); expect(row(v, 'prompt:trial_ending')).toMatchObject({ shops: 1, opened: 0, paid: 0 });
  });
  it("another shop's prompts are never used", () => {
    const v = paymentReasons([hit('b', 'ocr_scans_used_this_month', 2 * H)], [att({ business_id: 'a', created_at: ago(1 * H) })], [], NOW); expect(row(v, 'none')?.opened).toBe(1); expect(row(v, 'ocr_scans_used_this_month')).toMatchObject({ shops: 1, opened: 0 });
  });
  it('only the FIRST payment is counted per shop: a renewal is not a conversion', () => {
    const v = paymentReasons([hit('a', 'flyers', 40 * D)], [att({ business_id: 'a', created_at: ago(40 * D - H), paystack_reference: 'r1' })],
      [pay({ business_id: 'a', reference: 'r1', at: ago(40 * D - 2 * H) }), pay({ business_id: 'a', reference: 'r2', at: ago(10 * D) })], NOW);
    expect(v.firstPayers).toBe(1); expect(row(v, 'flyers')?.paid).toBe(1); expect(row(v, 'none')?.paid ?? 0).toBe(0);
  });
  it('without a matching payment link the payment time is used; the same shop is counted once per reason however many times it saw it', () => {
    const v = paymentReasons([hit('a', 'flyers', 10 * H), hit('a', 'flyers', 5 * H), hit('a', 'flyers', 4 * H)], [], [pay({ business_id: 'a', at: ago(1 * H) })], NOW);
    expect(row(v, 'flyers')).toMatchObject({ shops: 1, paid: 1 });
  });
  it('payments and hits older than the period are left out; rows are sorted by payments, then links, then shops', () => {
    const v = paymentReasons([hit('a', 'flyers', 100 * D), hit('b', 'videos_used_this_month', 2 * H), hit('c', 'ai_poster_credit', 2 * H), hit('d', 'ai_poster_credit', 2 * H)],
      [att({ business_id: 'b', created_at: ago(1 * H), paystack_reference: 'rb' })], [pay({ business_id: 'b', reference: 'rb', at: ago(30 * 60_000) }), pay({ business_id: 'z', at: ago(100 * D) })], NOW);
    expect(row(v, 'flyers')).toBeUndefined(); expect(v.firstPayers).toBe(1); expect(v.rows.map((r) => r.key)).toEqual(['videos_used_this_month', 'ai_poster_credit']);
  });
  it('nothing recorded at all gives an empty table, not a crash', () => { expect(paymentReasons([], [], [], NOW)).toMatchObject({ rows: [], firstPayers: 0, explained: 0 }); });
  it('names are plain English; an unknown one is still readable', () => {
    expect(reasonLabel('tx_logged_this_month')).toBe('Reached the 60-entry limit'); expect(reasonLabel('prompt:locked_staff')).toBe('Tried to add staff'); expect(reasonLabel('prompt:some_new_thing')).toBe('some new thing'); expect(reasonLabel('none')).toContain('on their own');
  });
});
