/** The app's "What a paid plan unlocks" list may never promise more than a plan really gives: every line is checked against the real plan table (PLANS). */
import { describe, expect, it } from 'vitest';
import { PLANS, PRICES_NGN } from '../config/plans.js';
import { PAID_FEATURES, SITE_PRICES } from '../../web/src/lib/pricing.js';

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
  'Chase every customer who owes you': (d) => { expect(S.chaseDebtors).toBe(-1); expect(d).toContain(`${F.chaseDebtors} biggest debts`); },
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
