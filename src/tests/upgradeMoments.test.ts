import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});
import { debtPaymentMomentLine, firstDaysDue, firstDaysLines, lastTrialVideoLine } from '../lib/upgradeMoments.js';
import { composeMorning } from '../flows/morning.js';
import { videoFollowup } from '../lib/videoMessage.js';
import { PLANS } from '../config/plans.js';

const DAY = 86_400_000;

describe('moment 1: the last trial video has been delivered', () => {
  it('after the 2nd trial video: Starter and the ₦1,500 pack, with the real numbers', () => {
    const t = lastTrialVideoLine('trial', 2, false)!;
    expect(t).toContain('last trial video'); expect(t).toContain('Starter* (₦10,000/month) makes 8 HD videos'); expect(t).toContain('3 more with no watermark for ₦1,500'); expect(t).toContain('BUY VIDEOS');
  });
  it('never after the 1st video, never on a paid plan, never for a bought-credit video', () => {
    expect(lastTrialVideoLine('trial', 1, false)).toBeNull();
    expect(lastTrialVideoLine('starter_5k', 8, false)).toBeNull();
    expect(lastTrialVideoLine('growth_15k', 30, false)).toBeNull();
    expect(lastTrialVideoLine('trial', 2, true)).toBeNull();
  });
  it('it rides inside the existing follow-up message (no extra send), only on the 2nd trial video', () => {
    const f = (used: number, tier = 'trial') => JSON.stringify(videoFollowup({ phone: '2348000000001', videoId: 'v1', business: { subscription_tier: tier, videos_used_this_month: used, sales_phone: '08100000000', owner_phone: '2348100000000' }, row: { credit_funded: false, include_watermark: true }, product: {}, videoPath: 'p', bytes: 1000 } as never).toPayload());
    expect(f(2)).toContain('That was your last trial video');
    expect(f(1)).not.toContain('last trial video');
    expect(f(2, 'starter_5k')).not.toContain('last trial video');
  });
});

describe('moment 2: the first recorded debt payment', () => {
  it('trial: Starter keeps reminders going for everyone; after the trial the free plan does the 3 biggest', () => {
    expect(debtPaymentMomentLine('trial')).toContain('After your trial the free plan prepares reminders for your 3 biggest debts');
    expect(debtPaymentMomentLine('free_limited')).toContain('does it for everyone who owes you');
  });
  it('nothing for paid plans', () => { expect(debtPaymentMomentLine('starter_5k')).toBeNull(); expect(debtPaymentMomentLine('growth_15k')).toBeNull(); });
  it('the figures come from the plan configuration, not from typed numbers', () => { expect(debtPaymentMomentLine('free_limited')).toContain(`${PLANS.free_limited.chaseDebtors} biggest`); });
});

describe('moment 3: your first days, in counted figures', () => {
  const now = Date.parse('2026-12-10T08:00:00Z');
  const created = (d: number) => new Date(now - d * DAY - 1000).toISOString();
  it('due on trial days 3 to 6 only', () => {
    expect([0, 1, 2, 3, 4, 6, 7].map((d) => firstDaysDue('trial', created(d), now))).toEqual([false, false, false, true, true, true, false]);
    expect(firstDaysDue('starter_5k', created(3), now)).toBe(false); expect(firstDaysDue('free_limited', created(3), now)).toBe(false);
  });
  it('says only what was counted, and that day 14 deletes nothing', () => {
    const t = firstDaysLines({ entries: 12, sales: 340_000, owed: 45_000, owedCount: 3, debtPayments: 20_000, openInquiries: 2, trialEnds: 'Mon 22 Dec' }).join('\n');
    expect(t).toContain('You recorded *12 entries* (₦340,000 in sales)');
    expect(t).toContain('₦45,000 is still owed to you by 3 people'); expect(t).toContain('Debt payments you recorded: ₦20,000'); expect(t).toContain('2 customers who asked your price are in your notebook');
    expect(t).toContain('Your free trial runs to Mon 22 Dec'); expect(t).toContain('nothing is deleted and your records stay'); expect(t).toContain('Starter* (₦10,000/month)');
    expect(t).not.toMatch(/got back|recovered for you|saved you|earned you/i);
  });
  it('leaves out anything that is zero, and says nothing at all before there is a result', () => {
    const t = firstDaysLines({ entries: 1, sales: 0, owed: 0, owedCount: 0, debtPayments: 0, openInquiries: 0, trialEnds: null }).join('\n');
    expect(t).toContain('You recorded *1 entry*'); expect(t).not.toMatch(/owed|Debt payments|notebook/);
    expect(firstDaysLines({ entries: 0, sales: 0, owed: 0, owedCount: 0, debtPayments: 0, openInquiries: 0, trialEnds: null })).toEqual([]);
  });
  it('it sits inside the 7 AM note (no extra message) and is absent when not due', () => {
    const base = { businessName: 'Ada', yesterday: null, debts: [], quiet: [], lowStock: [], isMonday: false };
    const withIt = composeMorning({ ...base, firstDays: { entries: 5, sales: 100_000, owed: 0, owedCount: 0, debtPayments: 0, openInquiries: 0, trialEnds: 'Mon 22 Dec' } }).lines.join('\n');
    expect(withIt).toContain('Your first days with Unbarmore'); expect(withIt).toContain('Good morning, Ada');
    expect(composeMorning({ ...base, firstDays: null }).lines.join('\n')).not.toContain('Your first days');
  });
});

describe('what the upgrade moments must never do', () => {
  it('entries are never blocked during the trial, so no moment can sit in front of a record', () => {
    expect(PLANS.trial.tx_logged_this_month).toBe(-1); expect(PLANS.trial.chaseDebtors).toBe(-1); expect(PLANS.trial.pdf_receipts_used_this_month).toBe(-1);
  });
  it('each moment is a line inside a message that is sent anyway (plain strings, no buttons added, no separate send)', () => {
    for (const l of [lastTrialVideoLine('trial', 2, false), debtPaymentMomentLine('trial'), ...firstDaysLines({ entries: 3, sales: 1, owed: 0, owedCount: 0, debtPayments: 0, openInquiries: 0, trialEnds: null })]) expect(typeof l).toBe('string');
  });
});
