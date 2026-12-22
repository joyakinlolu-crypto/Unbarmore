import { afterEach, describe, expect, it } from 'vitest';
import { composeRenewal, type RenewalFacts } from '../lib/renewal.js';
import { freeWallText } from '../lib/walls.js';
import { liteBlock, liteKeepGoingLine, starterTag, trialEndButtons } from '../lib/planOffer.js';

const F: RenewalFacts = { name: 'Ada', tier: 'trial', end: '2026-12-20T10:00:00Z', days: 3, byCard: false, entries: 12, sales: 90000, owed: 20000, owedCount: 2, waiting: 0 };
const all = (stage: 'trial_3' | 'trial_1') => composeRenewal(stage, F).join('\n');
const wall = () => `${freeWallText('tx_logged_this_month')}\n${freeWallText('pdf_receipts_used_this_month')}`;

afterEach(() => { delete process.env.LITE_ENABLED; });

describe('Lite OFF: every message is exactly as before', () => {
  it('no Lite or Recommended words anywhere', () => {
    delete process.env.LITE_ENABLED;
    for (const t of [all('trial_3'), all('trial_1'), wall(), starterTag(), liteKeepGoingLine()]) expect(t).not.toMatch(/Lite|Recommended/);
  });
});

describe('Lite ON: three plans, honestly described', () => {
  it('trial-end message lists Lite with its price and keeps Starter recommended', () => {
    process.env.LITE_ENABLED = 'true';
    const t3 = all('trial_3');
    expect(t3).toMatch(/Lite\* ₦5,000\/month/);
    expect(t3).toMatch(/Starter\* \(Recommended\) ₦10,000/);
    expect(t3).toMatch(/Lite ₦50,000, Starter ₦100,000, Growth ₦250,000/);
    expect(all('trial_1')).toMatch(/Lite\* is ₦5,000\/month/);
  });
  it('limit walls point to Lite only for what Lite really gives (logging, receipts)', () => {
    process.env.LITE_ENABLED = 'true';
    expect(wall().match(/Lite/g)?.length).toBe(2);
    expect(freeWallText('ceo_reports_used_this_month')).not.toMatch(/Lite/);   // Lite has no Sunday report: never point there
  });
  it('the Lite block makes no claim the plan does not carry', () => {
    process.env.LITE_ENABLED = 'true';
    const t = liteBlock().join('\n');
    expect(t).toMatch(/No videos, no Sunday report, no brand colour/);
    expect(t).toMatch(/25 transfer-alert/);
    expect(t).toMatch(/8 flyers/);
    expect(t).not.toMatch(/staff|Sheets/i);
  });
  it('trial-end buttons: one tap for Lite (cheapest first), one for Starter, then the list; none while off', () => {
    expect(trialEndButtons()).toBeNull();
    process.env.LITE_ENABLED = 'true';
    expect(trialEndButtons()!.map((b) => b.id)).toEqual(['PAY:lite:monthly', 'PAY:starter_5k:monthly', 'PLANS']);
    expect(trialEndButtons()!.every((b) => b.title.length <= 20)).toBe(true);
  });
});
