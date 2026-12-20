/** The app's "What a paid plan unlocks" list may never promise more than a plan really gives: every line is checked against the real plan table (PLANS). */
import { describe, expect, it } from 'vitest';
import { PLANS, PRICES_NGN } from '../config/plans.js';
import { REFERRAL } from '../config/plans.js';
import { readFileSync } from 'node:fs';
import { LITE_FEATURES, LITE_NOT_INCLUDED, PAID_FEATURES, SHARED_WITH_LITE, SITE_PRICES } from '../../web/src/lib/pricing.js';

const S = PLANS.starter_5k, G = PLANS.growth_15k, F = PLANS.free_limited;
/** One check per line of the list, by title. A new line with no check fails the last test: add the proof here. */
const CHECKS: Record<string, (detail: string) => void> = {
  '8 full sales videos a month': (d) => { expect(S.videos_used_this_month).toBe(8); expect(S.videoLength).toBe('full'); expect(F.videos_used_this_month).toBe(1); expect(F.videoLength).toBe('mini'); expect(d).toMatch(/1 short preview/); },
  'Unlimited entries': (d) => { expect(S.tx_logged_this_month).toBe(-1); expect(G.tx_logged_this_month).toBe(-1); expect(d).toContain(`${F.tx_logged_this_month} entries a month`); },
  'Fake transfer checks': (d) => { expect(S.ocr_scans_used_this_month).toBe(150); expect(F.ocr_scans_used_this_month).toBe(0); expect(d).toContain('150 a month'); expect(d).toMatch(/Not on the free plan/); },
  'Unlimited PDF receipts': (d) => { expect(S.pdf_receipts_used_this_month).toBe(-1); expect(d).toContain(`${F.pdf_receipts_used_this_month} a month`); },
  'Unlimited flyers': (d) => { expect(S.flyers).toBe(-1); expect(d).toContain(`${F.flyers} a month`); },
  'Sunday report of your week': (d) => { expect(S.ceo_reports_used_this_month).toBe(-1); expect(S.outboundCeoTemplate).toBe(true); expect(F.ceo_reports_used_this_month).toBe(0); expect(F.outboundCeoTemplate).toBe(false); expect(d).toMatch(/Not on the free plan/); },
  'Price-rise alert': () => { expect(S.inflationShield).toBe(true); expect(F.inflationShield).toBe(false); },
  'Ask every customer who owes you for your money': (d) => { expect(S.chaseDebtors).toBe(-1); expect(d).toContain(`${F.chaseDebtors} biggest debts`); },
  'Your own colour and video look': () => { expect(S.brandColour).toBe(true); expect(S.themes).toBe(true); expect(F.brandColour).toBe(false); expect(F.themes).toBe(false); },
  '30 videos a month with no watermark': () => { expect(G.videos_used_this_month).toBe(30); expect(G.watermark).toBe('none'); expect(S.watermark).not.toBe('none'); },
  'Up to 10 staff numbers': () => { expect(G.maxStaff).toBe(10); expect(S.maxStaff).toBe(0); },
  'Google Sheets live sync': () => { expect(G.sheetsSync).toBe(true); expect(S.sheetsSync).toBe(false); expect(F.sheetsSync).toBe(false); },
};
const plan = (title: string) => PAID_FEATURES.find((f) => f.title === title)!.plan;

describe('the app\'s paid-feature list is true', () => {
  it('every line is backed by the real plan table, and the plan it names is the right one', () => {
    for (const f of PAID_FEATURES) { const check = CHECKS[f.title]; expect(check, `no proof for "${f.title}"`).toBeTypeOf('function'); check!(f.detail); }
  });
  it('lines marked Starter are in Starter and Growth; lines marked Growth are NOT in Starter', () => {
    expect(plan('30 videos a month with no watermark')).toBe('Growth'); expect(plan('Up to 10 staff numbers')).toBe('Growth'); expect(plan('Google Sheets live sync')).toBe('Growth');
  });
  it('there is no line without a proof (a new line must be added to CHECKS)', () => { expect(PAID_FEATURES.map((f) => f.title).sort()).toEqual(Object.keys(CHECKS).sort()); });
  it('the prices on the unlock card are the real prices', () => {
    expect(SITE_PRICES.starter.monthly).toBe(PRICES_NGN.starter_5k.monthly); expect(SITE_PRICES.growth.monthly).toBe(PRICES_NGN.growth_15k.monthly);
    expect(SITE_PRICES.starter.annual).toBe(PRICES_NGN.starter_5k.annual); expect(SITE_PRICES.growth.annual).toBe(PRICES_NGN.growth_15k.annual);
    expect(SITE_PRICES.starter.videos).toBe(S.videos_used_this_month); expect(SITE_PRICES.growth.videos).toBe(G.videos_used_this_month);
  });
  it('"Yearly saves 2 months" is true for both plans', () => { for (const p of [PRICES_NGN.starter_5k, PRICES_NGN.growth_15k]) expect(p.annual).toBe(p.monthly * 10); });
});

const L = PLANS.lite;
describe('the Lite lines (shown only while Lite is on sale) are true too', () => {
  const LITE_CHECKS: Record<string, () => void> = {
    'Unlimited entries': () => { expect(L.tx_logged_this_month).toBe(-1); },
    'Unlimited PDF receipts': () => { expect(L.pdf_receipts_used_this_month).toBe(-1); },
    'Ask every customer who owes you for your money': () => { expect(L.chaseDebtors).toBe(-1); },
    'Price-rise alert': () => { expect(L.inflationShield).toBe(true); },
    '25 fake transfer checks a month': () => { expect(L.ocr_scans_used_this_month).toBe(25); expect(S.ocr_scans_used_this_month).toBe(150); },
    '8 flyers a month': () => { expect(L.flyers).toBe(8); expect(S.flyers).toBe(-1); },
  };
  it('every Lite line has a proof, and no line is left without one', () => {
    expect(LITE_FEATURES.map((f) => f.title).sort()).toEqual(Object.keys(LITE_CHECKS).sort());
    for (const f of LITE_FEATURES) LITE_CHECKS[f.title]!();
  });
  it('lines shared with Starter are word-for-word the same, so hiding them from Starter loses nothing', () => {
    for (const t of SHARED_WITH_LITE) { const a = LITE_FEATURES.find((f) => f.title === t)!, b = PAID_FEATURES.find((f) => f.title === t)!; expect(b, t).toBeTruthy(); expect(a.detail).toBe(b.detail); }
  });
  it('what the page says Lite lacks, it really lacks; and voice notes (on the landing card) are real', () => {
    expect(LITE_NOT_INCLUDED).toMatch(/videos.*Sunday report.*brand colour/);
    expect(L.videos_used_this_month).toBe(0); expect(L.ceo_reports_used_this_month).toBe(0); expect(L.outboundCeoTemplate).toBe(false); expect(L.brandColour).toBe(false); expect(L.themes).toBe(false);
    expect(L.voiceNotes).toBe(true);
  });
  it('the Lite prices and counts on the site are the real ones', () => {
    expect(SITE_PRICES.lite.monthly).toBe(PRICES_NGN.lite.monthly); expect(SITE_PRICES.lite.annual).toBe(PRICES_NGN.lite.annual);
    expect(SITE_PRICES.lite.scans).toBe(L.ocr_scans_used_this_month); expect(SITE_PRICES.lite.flyers).toBe(L.flyers);
    expect(PRICES_NGN.lite.annual).toBe(PRICES_NGN.lite.monthly * 10);
  });
});

describe('numbers written elsewhere on the website match the plan table', () => {
  it('the admin revenue prices are the real prices (annual spread over 12 months)', () => {
    const src = readFileSync(new URL('../../web/src/lib/adminMetrics.ts', import.meta.url), 'utf8');
    const line = src.split('\n').find((l) => l.startsWith('export const PRICE ='))!;
    for (const t of ['lite', 'starter_5k', 'growth_15k'] as const) {
      const m = new RegExp(`${t}: \\{ monthly: ([\\d_]+), annual: ([\\d_]+) / 12 \\}`).exec(line);
      expect(m, t).toBeTruthy(); expect(Number(m![1]!.replace(/_/g, ''))).toBe(PRICES_NGN[t].monthly); expect(Number(m![2]!.replace(/_/g, ''))).toBe(PRICES_NGN[t].annual);
    }
  });
  it('the Terms page states the real referral rule (percentages, hold days, minimum)', () => {
    const terms = readFileSync(new URL('../../web/src/app/terms/page.tsx', import.meta.url), 'utf8').replace(/\s+/g, ' ');
    expect(terms).toContain(`${REFERRAL.REWARD_PCT.monthly * 100}% of the plan price when the new business pays monthly, or ${REFERRAL.REWARD_PCT.annual * 100}% when it pays yearly`);
    expect(terms).toContain(`held for ${REFERRAL.HOLD_DAYS.monthly} days (monthly payment) or ${REFERRAL.HOLD_DAYS.annual} days (yearly payment)`);
    expect(terms).toContain('A first payment under ₦5,000 earns no reward');
    expect(terms).toContain(`(for example ₦${REFERRAL.REWARD_NGN.toLocaleString('en-NG')} for a Starter monthly payment)`);
    expect(terms).not.toMatch(/₦1,000 when the new business subscribes/);
  });
});

describe('paying from the web app starts the same payment the bot starts (so the bot\'s payment confirmation upgrades the plan)', () => {
  const web = readFileSync(new URL('../../web/src/lib/billing.ts', import.meta.url), 'utf8');
  const bot = readFileSync(new URL('../services/paystack.ts', import.meta.url), 'utf8');
  it('the same details are attached to the payment: business, plan, period, and wallet amount', () => {
    expect(web).toContain('metadata: { business_id: b.id, tier, interval, wallet_applied: 0,');
    expect(bot).toContain('const metadata = { business_id: b.id, tier, interval, wallet_applied:');
  });
  it('the same stable email address, the same ways to pay, and the same plan-code settings', () => {
    expect(web).toContain('@wa.unbarmore.com'); expect(bot).toContain('@wa.unbarmore.com');
    expect(web).toContain("channels: ['card', 'bank_transfer', 'ussd', 'bank']"); expect(bot).toContain("channels: ['card', 'bank_transfer', 'ussd', 'bank']");
    for (const name of ['PAYSTACK_PLAN_LITE_MONTHLY', 'PAYSTACK_PLAN_LITE_ANNUAL', 'PAYSTACK_PLAN_STARTER_MONTHLY', 'PAYSTACK_PLAN_STARTER_ANNUAL', 'PAYSTACK_PLAN_GROWTH_MONTHLY', 'PAYSTACK_PLAN_GROWTH_ANNUAL', 'PAYSTACK_PLAN_GROWTH_FOUNDING']) { expect(web, name).toContain(name); expect(bot, name).toContain(name); }
  });
  it('the founding rule and the 1,000 naira wallet rule match', () => {
    expect(web).toContain('Date.parse(b.founding_until) > now'); expect(readFileSync(new URL('../lib/pricing.ts', import.meta.url), 'utf8')).toContain('Date.parse(b.founding_until) > now');
    expect(web).toContain('>= 1000'); expect(REFERRAL.DISCOUNT_MIN_NGN).toBe(1000);
  });
});
