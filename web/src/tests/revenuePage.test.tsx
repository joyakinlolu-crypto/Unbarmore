import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const view = vi.hoisted(() => ({ current: null as unknown, checks: new Map<string, unknown>() }));
vi.mock('@/lib/adminData', () => ({ loadRevenue: async () => view.current, loadCheckIns: async () => view.checks, loadPayouts: async () => [{ ref: 'WD-1', status: 'requested', amount_ngn: '2000' }] }));
vi.mock('@/app/admin/(console)/actions', () => ({ sendCheckIn: async () => ({ ok: true, to_tail: '0000' }), noteCheckIn: async () => ({ ok: true }) }));
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));

import Revenue from '@/app/admin/(console)/revenue/page';

const base = {
  now: 0, trackingOn: true, reasonsOn: true, reasons: { firstPayers: 3, explained: 2, days: 90, rows: [{ key: 'tx_logged_this_month', label: 'Reached the 60-entry limit', wall: true, shops: 9, opened: 4, paid: 2 }, { key: 'prompt:debts', label: 'Saw "Starter reminds everyone who owes you"', wall: false, shops: 6, opened: 1, paid: 0 }, { key: 'none', label: 'Nothing recorded: they went to Plans on their own', wall: false, shops: 0, opened: 1, paid: 1 }] }, mrr: 45000, paying: 3, byPlan: { lite: 1, starter_5k: 1, growth_15k: 1 }, income30: { ngn: 80000, payments: 4, shops: 3 },
  steps: [{ label: 'Signed up', n: 10, pctOfSignups: 100 }, { label: 'Recorded something', n: 7, pctOfSignups: 70 }, { label: 'In the habit now (4+ days of the last 7)', n: 3, pctOfSignups: 30 }, { label: 'Opened a payment link', n: 2, pctOfSignups: 20 }, { label: 'Paid for a plan', n: 1, pctOfSignups: 10 }],
  ways: { all: { opened: 5, paid: 3, ratePct: 75 }, card: { opened: 2, paid: 1, ratePct: 50 }, transfer: { opened: 3, paid: 2, ratePct: null }, whatsapp: { opened: 4, paid: 3, ratePct: 75 }, web: { opened: 1, paid: 0, ratePct: 0 } },
  ready: [{ id: 's1', name: 'Ada Fabrics', tier: 'trial', activeDays7: 6, entries7: 40, revenue30: 640000, trialDaysLeft: 2, lastLinkHoursAgo: null }],
  dropped: [{ id: 's2', name: 'Kemi Stores', phone: '2348031112222', tier: 'growth_15k', cycle: 'monthly', method: 'card', source: 'whatsapp', amount: 25000, at: '', hoursAgo: 30 }],
  repeats: [{ key: 'ada fabric', paid: true, firstAt: '2026-11-01T10:00:00Z', lastAt: '2026-12-10T10:00:00Z', shops: [{ id: 'r1', name: 'Ada Fabrics', phone: '2348030000001', tier: 'trial', createdAt: '2026-11-01T10:00:00Z', paying: false, status: 'stalled' }, { id: 'r2', name: 'ADA FABRIC STORE', phone: '2348030000002', tier: 'starter_5k', createdAt: '2026-12-10T10:00:00Z', paying: true, status: 'habit' }] }],
  lapsed: { rows: [{ id: 's3', name: 'Bola Shop', phone: '2348033334444', lastTier: 'starter_5k', lastAmount: 10000, monthly: 10000, endedAt: '', daysAgo: 12, activeDays7: 3 }], monthlyLost: 10000 },
};

describe('the admin Revenue page', () => {
  it('shows the money, the steps, the paid-or-not rates and the three lists with real names and amounts', async () => {
    view.current = base; const h = renderToStaticMarkup(await Revenue());
    for (const w of ['₦45,000', '3 paying', 'Lite 1', '₦80,000', '4 payments from 3 shops', '₦10,000', '1 shop paid before and stopped', 'Signed up', '70% of signups', 'Opened a payment link', '🏦 Transfer / bank', '75% paid', 'not enough yet', 'Ada Fabrics', 'trial 2d left', '6/7 days', '₦640,000 sales', 'Kemi Stores', 'Growth monthly · ₦25,000 · card · from whatsapp · 1d ago', 'Bola Shop', 'Starter · ₦10,000/month · ended 12d ago · still active 3/7 days']) expect(h, w).toContain(w);
    expect(h).toContain('href="/admin/shops/s1"'); expect(h).not.toContain('migration 053');
  });
  it('a shop that opened a link gets a Message box with the right note (from the prospecting line, remembered); one messaged 2 days ago waits; nothing is sent automatically', async () => {
    view.checks = new Map([['s3', { lastMessagedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(), timesMessaged: 1, repliedAt: null }]]);
    view.current = { ...base, dropped: [...base.dropped], lapsed: { ...base.lapsed, rows: [{ ...base.lapsed.rows[0]!, endedAt: '2026-12-10T10:00:00Z' }] } }; const h = renderToStaticMarkup(await Revenue());
    view.checks = new Map();
    expect(h).toContain('Who to talk to about paying'); expect(h).toContain('a few at a time, not all at once');
    const dropped = h.slice(h.indexOf('Opened a payment link and did not pay'), h.indexOf('Paid before, not paying now'));
    expect(dropped).toContain('Kemi Stores'); expect(dropped).toContain('💬 Message</button>');
    const lapsed = h.slice(h.indexOf('Paid before, not paying now'), h.indexOf('Ready to pay (using it'));
    expect(lapsed).toContain('⏳ Messaged, waiting'); expect(lapsed).toContain('messaged 2 days ago'); expect(lapsed).not.toContain('💬 Message</button>');
    expect(h).toContain('Payouts · 1 waiting');
    const CheckIn = (await import('@/components/CheckIn')).default;
    const { unpaidLinkMessage, lapsedMessage } = await import('@/lib/followUp');
    const box = renderToStaticMarkup(<CheckIn id="s2" phone="2348031112222" initial={unpaidLinkMessage({ shop: 'Kemi Stores', tier: 'growth_15k' })} />);
    expect(box).toContain('Hi Kemi Stores, this is Unbarmore. I saw you were about to subscribe to the Growth plan.'); expect(box).toContain('Send to my prospecting line');
    expect(lapsedMessage({ shop: 'Bola Shop', tier: 'starter_5k', endedAt: '2026-12-10T10:00:00Z' })).toContain('Hi Bola Shop, your Unbarmore Starter plan ended on 10 Dec.');
  });
  it('lists shops with the same name on different numbers, with the last 4 digits, plan and join date, and says it is only a hint', async () => {
    view.current = base; const h = renderToStaticMarkup(await Revenue());
    for (const w of ['Same business name on different numbers', '2 sign-ups · one is paying', '…0001', '…0002', 'Trial', 'Starter ✅', 'joined 1 Nov', 'joined 10 Dec', 'Only a hint']) expect(h, w).toContain(w);
    expect(h).toContain('href="/admin/shops/r1"'); expect(h).not.toContain('2348030000001');
    view.current = { ...base, repeats: [] }; expect(renderToStaticMarkup(await Revenue())).toContain('None. Every business name is on one number.');
  });
  it('before migration 053 is run it says so, instead of showing empty lists as if nobody had tried to pay', async () => {
    view.current = { ...base, trackingOn: false, dropped: [] }; const h = renderToStaticMarkup(await Revenue());
    expect(h).toContain('Run migration 053 in Supabase'); expect(h).toContain('Switches on once migration 053 is run.');
  });
  it('empty shop list: friendly empty lines, no crash', async () => {
    view.current = { ...base, mrr: 0, paying: 0, byPlan: {}, income30: { ngn: 0, payments: 0, shops: 0 }, ready: [], dropped: [], lapsed: { rows: [], monthlyLost: 0 }, steps: base.steps.map((s) => ({ ...s, n: 0, pctOfSignups: 0 })) };
    const h = renderToStaticMarkup(await Revenue()); expect(h).toContain('Nobody has lapsed.'); expect(h).toContain('no plans yet');
  });
  it('shows what led shops to pay: the plain-English reason, how many shops saw it, opened a link and paid, and says it is not proof', async () => {
    view.current = base; const h = renderToStaticMarkup(await Revenue());
    for (const w of ['What led them to pay?', '2 of 3 first payments came within 3 days', 'Reached the 60-entry limit', 'Saw &quot;Starter reminds everyone who owes you&quot;', 'Nothing recorded: they went to Plans on their own', 'not proof it caused the payment', 'wait for 20 or more']) expect(h, w).toContain(w);
    expect(h).toContain('>limit<');
  });
  it('before migration 037 it says so, and with no data it says "nothing yet"; it never shows an empty table', async () => {
    view.current = { ...base, reasonsOn: false }; const a = renderToStaticMarkup(await Revenue()); expect(a).toContain('migration 037'); expect(a).not.toContain('Shops that saw it');
    view.current = { ...base, reasons: { ...base.reasons, rows: [] } }; const b = renderToStaticMarkup(await Revenue()); expect(b).toContain('Nothing yet. This fills in'); expect(b).not.toContain('Shops that saw it');
    view.current = { ...base, reasons: { ...base.reasons, firstPayers: 0, explained: 0 } }; expect(renderToStaticMarkup(await Revenue())).toContain('No first payments in this period yet.');
  });
});
