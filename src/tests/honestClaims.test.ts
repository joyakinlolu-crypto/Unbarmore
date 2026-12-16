/**
 * Phase 1: every number and promise shown to an owner must be supported by what Unbarmore actually knows.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});
import { PLANS, PRICES_NGN, TRIAL_DAYS, FREE_VOICE_PER_DAY, VIDEO_CREDIT_PACKS } from '../config/plans.js';
import { introLines } from '../lib/arrival.js';
import { eveningLines, type EveningFacts } from '../lib/evening.js';
import { composeRenewal } from '../lib/renewal.js';
import { planCard } from '../lib/planCard.js';
import { videoWatermark } from '../lib/watermark.js';
import { reportTemplateParams, reportText, statementHeadline, weeklyPushBody, type WeeklyReport } from '../flows/reports.js';
import { yesterdayLine } from '../flows/morning.js';
import { profitStatus, profitView } from '../lib/profit.js';

const sum = (o: Record<string, number> = {}) => ({ revenue_ngn: 6_000_000, cash_in_ngn: 500_000, debt_collected_ngn: 0, expenses_ngn: 0, restock_ngn: 0, net_profit_ngn: 0, ...o }) as never;

describe('7 AM note: the Yesterday line', () => {
  it('no cost prices: money received, what is owed, and NO profit figure', () => {
    const l = yesterdayLine(sum({ cogs_ngn: 0, unpriced_revenue_ngn: 6_000_000 }));
    expect(l).toContain('Received ₦500,000'); expect(l).toContain('₦5,500,000 still owed');
    expect(l).toMatch(/can't calculate/i); expect(l).toMatch(/lace costs me 15k/);
    expect(l).not.toMatch(/up to|Profit so far|Profit ₦|₦6,000,000 ·/);
  });
  it('costs known: the existing calculation is unchanged', () => {
    expect(yesterdayLine(sum({ cash_in_ngn: 6_000_000, cogs_ngn: 4_000_000, unpriced_revenue_ngn: 0 }))).toBe('Sales ₦6,000,000 · Profit ₦2,000,000');
    expect(yesterdayLine(sum({ cogs_ngn: 4_000_000, unpriced_revenue_ngn: 0 }))).toContain('Profit so far ₦166,667');
  });
  it('a small gap (5% of sales and 25% of profit or less): "up to" with the range, never a bare number', () => {
    const s = sum({ cash_in_ngn: 6_000_000, cogs_ngn: 3_000_000, unpriced_revenue_ngn: 300_000 });
    expect(yesterdayLine(s)).toContain('up to ₦3,000,000 (between ₦2,700,000 and ₦3,000,000)');
    expect(profitStatus(profitView(s))).toBe('partial');
    // the same gap at 5% of sales + ₦1 is too big: no figure
    expect(profitStatus(profitView(sum({ cash_in_ngn: 6_000_000, cogs_ngn: 3_000_000, unpriced_revenue_ngn: 300_001 })))).toBe('unknown');
  });
});

describe('9 PM note with a small cost gap', () => {
  const base: EveningFacts = { shop: 'Bareeju', sold: 100_000, received: 100_000, oldDebtsPaid: 0, spent: 0, profit: 30_000, costsMissing: false, profitIsUpperBound: true, basis: 'true', split: { restock: 50, reserve: 20, pay: 30 } as never, entriesWaiting: 0, manyWaiting: false };
  it('says "up to" and does not suggest putting money aside from an upper bound', () => {
    const t = eveningLines(base).join('\n');
    expect(t).toContain("Profit on today's sales: *up to ₦30,000*");
    expect(t).not.toMatch(/put aside from today/i);
  });
});

describe('weekly CEO report', () => {
  const b = { name: 'Bareeju Farms' } as never;
  const r = (o: Partial<WeeklyReport>): WeeklyReport => ({
    revenue: 6_000_000, expenses: 0, restock: 0, netProfit: 0, cogs: 0, unpriced: 6_000_000, trueProfit: true, cashIn: 500_000, debtCollected: 0,
    expenseByCategory: [], anomalies: [], debtors: [], deadStock: [], topProducts: [], valueRecovered: 16_000, periodLabel: '11-23 → 11-29', ...o,
  } as WeeklyReport);
  it('no costs: no profit figure, the missing-costs sentence, and the margin estimate labelled as an estimate', () => {
    const t = reportText(b, r({})).join('\n');
    expect(t).toMatch(/can't calculate your actual profit yet/i);
    expect(t).not.toMatch(/Profit: ₦|Profit so far: |up to ₦/);
    expect(t).toContain('Estimated margin protected by your price updates: ₦16,000 (an estimate, not cash)');
    expect(t).not.toMatch(/protected by Unbarmore/i);
  });
  it('recorded debt payments and the estimate are separate lines', () => {
    const t = reportText(b, r({ moneyBack: { debtCollected: 184_000, protectedMargin: 16_000 } })).join('\n');
    expect(t).toContain('Debt payments recorded: ₦184,000');
    expect(t).toContain('Estimated margin protected by your price updates: ₦16,000');
    expect(t).not.toContain('₦200,000');
  });
});

describe('the out-of-window report template and the statement caption never carry an unsupported profit', () => {
  const b = { name: 'Bareeju Farms' } as never;
  const r = (o: Partial<WeeklyReport>): WeeklyReport => ({ revenue: 1_000_000, expenses: 0, restock: 0, netProfit: 600_000, cogs: 400_000, unpriced: 0, trueProfit: true, cashIn: 1_000_000, debtCollected: 0, expenseByCategory: [], anomalies: [], debtors: [], deadStock: [], topProducts: [], valueRecovered: 0, periodLabel: 'w', ...o } as WeeklyReport);
  it('template slot: words when costs are missing, "up to" for a small gap, the number when exact', () => {
    expect(reportTemplateParams(b, r({ unpriced: 500_000 }))[2]).toBe('not yet (add your goods costs)');
    expect(reportTemplateParams(b, r({ unpriced: 50_000 }))[2]).toMatch(/^up to /);
    expect(reportTemplateParams(b, r({}))[2]).not.toMatch(/up to|not yet/);
  });
  it('weekly app notification: no profit number when costs are missing', () => {
    expect(weeklyPushBody(r({ unpriced: 500_000 }))).toMatch(/Add what your goods cost/);
    expect(weeklyPushBody(r({ unpriced: 500_000 }))).not.toMatch(/Profit/);
    expect(weeklyPushBody(r({ unpriced: 50_000 }))).toMatch(/^Profit up to /);
    expect(weeklyPushBody(r({}))).toMatch(/^Profit ₦600,000/);
  });
  it('statement caption: the same three cases', () => {
    expect(statementHeadline(r({ unpriced: 500_000 }))).toMatch(/can't calculate your actual profit yet/i);
    expect(statementHeadline(r({ unpriced: 50_000 }))).toMatch(/up to .*some cost prices are missing/);
    expect(statementHeadline(r({}))).toMatch(/^Profit ₦600,000\.$/);
  });
});

describe('welcome message: the outcome comes before the features', () => {
  it('leads with keeping more of the money, then explains how', () => {
    const t = introLines('Ada', false, 4).join('\n');
    expect(t.indexOf('keep more of the money your business makes')).toBeGreaterThan(-1);
    expect(t.indexOf('keep more of the money')).toBeLessThan(t.indexOf('record your sales'));
    expect(t.indexOf('record your sales')).toBeLessThan(t.indexOf('invoices, flyers and sales videos'));
    expect(t).toMatch(/write the reminders for you to review and send/);
    expect(t).not.toMatch(/chase|really\* make|fake/i);
    expect(t).toContain(`${TRIAL_DAYS} days free`);
  });
});

describe('plans: prices, entitlements and the Starter/Growth video difference are described as they really are', () => {
  it('prices, trial and allowances are unchanged', () => {
    expect(PRICES_NGN).toEqual({ lite: { monthly: 5_000, annual: 50_000 }, starter_5k: { monthly: 10_000, annual: 100_000 }, growth_15k: { monthly: 25_000, annual: 250_000 } });
    expect(TRIAL_DAYS).toBe(14);
    expect(PLANS.starter_5k.videos_used_this_month).toBe(8); expect(PLANS.growth_15k.videos_used_this_month).toBe(30);
    expect(PLANS.free_limited.tx_logged_this_month).toBe(60); expect(PLANS.free_limited.videos_used_this_month).toBe(1);
    expect(PLANS.trial.videos_used_this_month).toBe(2); expect(FREE_VOICE_PER_DAY).toBe(10);
    expect(VIDEO_CREDIT_PACKS.BUYV3).toMatchObject({ qty: 3, ngn: 1_500 });
  });
  it('Starter AND Growth videos are clean; the real difference is the Unbarmore mark on receipts, invoices and flyers', () => {
    expect(videoWatermark({ include_watermark: true }, 'starter_5k')).toBe('none');
    expect(videoWatermark({ include_watermark: true }, 'growth_15k')).toBe('none');
    expect(PLANS.starter_5k.watermark).toBe('subtle'); expect(PLANS.growth_15k.watermark).toBe('none');
  });
  it('the trial reminder no longer implies Starter videos have a watermark', () => {
    const t = composeRenewal('trial_3', { name: 'Ada', tier: 'trial', end: new Date(Date.now() + 3 * 86_400_000).toISOString(), days: 3, byCard: false, entries: 0, sales: 0, owed: 0, owedCount: 0, waiting: 0 }).join('\n');
    expect(t).toContain('30 videos a month, no Unbarmore mark on your receipts, invoices and flyers');
    expect(t).not.toMatch(/videos with no watermark/);
    expect(t).toContain('₦10,000/month'); expect(t).toContain('₦25,000/month');
  });
  it('the Starter plan card says suspicious-screenshot checks, not fake-alert detection', () => {
    const t = planCard({ subscription_tier: 'starter_5k', billing_cycle: 'monthly', subscription_expires_at: null }).join('\n');
    expect(t).toContain('suspicious-screenshot checks'); expect(t).not.toMatch(/fake-alert/i);
  });
});

/** A guard for the future: customer-facing source files may not bring back the claims we removed. */
describe('banned claims never come back', () => {
  const root = path.resolve(__dirname, '../..');
  const files: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      if (['node_modules', '.next', 'tests', '.git'].includes(n)) continue;
      const p = path.join(d, n), s = statSync(p);
      if (s.isDirectory()) walk(p); else if (/\.(ts|tsx|md)$/.test(n)) files.push(p);
    }
  };
  walk(path.join(root, 'src')); walk(path.join(root, 'web/src')); walk(path.join(root, 'docs/promoter-pack')); walk(path.join(root, 'docs/event-kit'));
  const BANNED: [RegExp, string][] = [
    [/chases? the people who owe/i, 'Unbarmore prepares reminders; the owner sends them'],
    [/\bwe chase\b/i, 'we do not contact debtors'],
    [/fake[- ]alert checks?/i, 'it flags suspicious screenshots; it does not verify transfers'],
    [/catch(es)? fake transfer/i, 'it flags suspicious screenshots; it does not verify transfers'],
    [/got back for you|Money Unbarmore got back|recovered for you/i, 'debt payments are RECORDED by the owner, not recovered by Unbarmore'],
    [/protected by Unbarmore/i, 'margin protected is an estimate, not an Unbarmore result'],
    [/videos with no watermark, staff/i, 'Starter videos are clean too'],
    [/Cash left|Cash Left/, '"Cash left" can be mistaken for the owner\'s bank or cash balance: say money in minus money out (as recorded)'],
    [/priority help/i, 'no priority-help service exists'],
  ];
  it('none of the removed claims appear in customer-facing text', () => {
    const hits: string[] = [];
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      for (const [re, why] of BANNED) if (re.test(text)) hits.push(`${path.relative(root, f)}: ${re} (${why})`);
    }
    expect(hits).toEqual([]);
  });
});
