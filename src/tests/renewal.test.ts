import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});

const S = vi.hoisted(() => ({ trials: [] as any[], paid: [] as any[], paidHistory: new Set<string>(), inWindow: new Set<string>(), claims: new Set<string>(), sent: [] as { to: string; text: string; btn: string; ids: string[] }[], stopped: new Set<string>(), sendFails: false }));

vi.mock('../db/supabase.js', async (orig) => {
  const real = await orig<typeof import('../db/supabase.js')>();
  const from = (table: string) => {
    const f: Record<string, unknown> = {};
    const api: any = new Proxy({}, { get: (_t, k: string) => {
      if (k === 'then') return undefined;
      if (k === 'in') return (_c: string, _v: string[]) => { f.paidQuery = true; return api; };
      if (k === 'eq') return (c: string, v: string) => { f[c] = v; if (c === 'subscription_tier' && v === 'trial') f.isTrial = true; return api; };
      if (k === 'limit' || k === 'lte' && table === 'billing_events') return () => Promise.resolve({ data: table === 'billing_events' && S.paidHistory.has(String(f.business_id)) ? [{ id: 1 }] : [] });
      if (k === 'lte') return () => Promise.resolve({ data: f.isTrial ? S.trials : S.paid });
      return () => api;
    } });
    return api;
  };
  return {
    ...real, db: { from },
    claimOutbound: async (id: string, kind: string, key: string) => { const k = `${id}|${kind}|${key}`; if (S.claims.has(k)) return false; S.claims.add(k); return true; },
    releaseOutbound: async (id: string, kind: string, key: string) => { S.claims.delete(`${id}|${kind}|${key}`); },
    isInServiceWindow: async (p: string) => S.inWindow.has(p),
    ledgerSummary: async () => ({ tx_count: 5, revenue_ngn: 120000 }),
    debtors: async () => [{ outstanding_debt_ngn: 20000 }, { outstanding_debt_ngn: 5000 }],
  };
});
vi.mock('../flows/reminders.js', () => ({ remindersOff: async (id: string) => S.stopped.has(id) }));
vi.mock('../flows/pendingReminder.js', () => ({ pendingSummary: async () => ({ entries: 0 }) }));
vi.mock('../services/whatsapp.js', async (orig) => {
  const real = await orig<typeof import('../services/whatsapp.js')>();
  return { ...real, reply: (to: string) => { const lines: string[] = []; let btn = ''; const ids: string[] = []; const r: any = { text: (...l: string[]) => { lines.push(...l); return r; }, button: (id: string, t: string) => { btn = t; ids.push(id); return r; }, send: async () => { if (S.sendFails) throw new Error('send failed'); S.sent.push({ to, text: lines.join('\n'), btn, ids }); } }; return r; } };
});

import { composeRenewal, daysLeft, stageFor } from '../lib/renewal.js';
import { runRenewalReminders } from '../flows/renewal.js';

const NOW = Date.parse('2026-12-15T09:00:00Z');
const inDays = (d: number) => new Date(NOW + d * 86_400_000).toISOString();

describe('stageFor', () => {
  const trial = (d: number) => ({ tier: 'trial', trial_ends_at: inDays(d), subscription_expires_at: null, hasPaid: false });
  it('trial: nothing at 4 days, trial_3 from 3 days, trial_1 from 1 day, nothing once over', () => {
    expect(stageFor(trial(4), NOW)).toBeNull();
    expect(stageFor(trial(3), NOW)?.stage).toBe('trial_3'); expect(stageFor(trial(2.2), NOW)?.stage).toBe('trial_3');
    expect(stageFor(trial(1), NOW)?.stage).toBe('trial_1'); expect(stageFor(trial(0.3), NOW)?.stage).toBe('trial_1');
    expect(stageFor(trial(0), NOW)).toBeNull(); expect(stageFor(trial(-1), NOW)).toBeNull();
  });
  it('paid with payment history: renew_3, then grace, then nothing after the 3 grace days', () => {
    const p = (d: number) => ({ tier: 'starter_5k', trial_ends_at: null, subscription_expires_at: inDays(d), hasPaid: true });
    expect(stageFor(p(5), NOW)).toBeNull(); expect(stageFor(p(3), NOW)?.stage).toBe('renew_3'); expect(stageFor(p(0.5), NOW)?.stage).toBe('renew_3');
    expect(stageFor(p(-0.5), NOW)?.stage).toBe('grace'); expect(stageFor(p(-2), NOW)?.stage).toBe('grace'); expect(stageFor(p(-3), NOW)).toBeNull();
  });
  it('a granted plan nobody paid for is treated like a trial ending, never as a renewal', () => {
    expect(stageFor({ tier: 'growth_15k', trial_ends_at: null, subscription_expires_at: inDays(2), hasPaid: false }, NOW)?.stage).toBe('trial_3');
  });
  it('free and boost shops get nothing', () => {
    for (const tier of ['free_limited', 'boost']) expect(stageFor({ tier, trial_ends_at: inDays(2), subscription_expires_at: inDays(2), hasPaid: true }, NOW)).toBeNull();
  });
  it('daysLeft rounds up', () => { expect(daysLeft(inDays(2.01), NOW)).toBe(3); expect(daysLeft(inDays(-0.5), NOW)).toBe(0); });
});

describe('messages', () => {
  const f = { name: 'Ada Fabrics', tier: 'trial', end: inDays(3), days: 3, byCard: false, entries: 12, sales: 340000, owed: 25000, owedCount: 2, waiting: 0 };
  it('trial_3 shows what they did, the prices, yearly-no-debit, and that they are not locked out', () => {
    const t = composeRenewal('trial_3', f).join('\n');
    expect(t).toMatch(/12 entries/); expect(t).toMatch(/₦340,000/); expect(t).toMatch(/₦25,000.*2 people/); expect(t).toMatch(/₦10,000/); expect(t).toMatch(/₦25,000\/month/); expect(t).toMatch(/yearly/i); expect(t).toMatch(/not locked out/);
  });
  it('a shop that never recorded anything is asked to send one sale, with no invented figures', () => {
    const t = composeRenewal('trial_3', { ...f, entries: 0, sales: 0, owed: 0, owedCount: 0 }).join('\n');
    expect(t).toMatch(/Sold 2 lace 40k/); expect(t).not.toMatch(/₦0/);
  });
  it('unconfirmed entries are named, not hidden', () => { expect(composeRenewal('trial_3', { ...f, waiting: 2 }).join('\n')).toMatch(/2 entries are still waiting for your ✅ \*Confirm\*/); });
  it('renew by card says the card is charged and promises a link if it fails; manual renew says tap to renew', () => {
    expect(composeRenewal('renew_3', { ...f, tier: 'starter_5k', byCard: true }).join('\n')).toMatch(/automatically.*decline/s);
    expect(composeRenewal('renew_3', { ...f, tier: 'growth_15k', byCard: false }).join('\n')).toMatch(/Tap below to renew.*₦250,000/s);
  });
  it('grace says the renewal did not go through, nothing is lost, and does not blame the owner', () => {
    const t = composeRenewal('grace', { ...f, tier: 'starter_5k', days: -1 }).join('\n');
    expect(t).toMatch(/did not go through/); expect(t).toMatch(/Nothing is lost/);
  });
});

describe('the last-day reminder for a shop that pays by transfer (nothing renews it by itself)', () => {
  const p = (days: number, byCard?: boolean) => ({ tier: 'starter_5k', trial_ends_at: null, subscription_expires_at: inDays(days), hasPaid: true, ...(byCard === undefined ? {} : { byCard }) });
  it('transfer shop: renew_3 from 3 days out, renew_1 once 24 hours or less are left, then grace; a card shop never gets renew_1', () => {
    expect(stageFor(p(5, false), NOW)).toBeNull(); expect(stageFor(p(3, false), NOW)?.stage).toBe('renew_3'); expect(stageFor(p(2.2, false), NOW)?.stage).toBe('renew_3');
    expect(stageFor(p(1, false), NOW)?.stage).toBe('renew_1'); expect(stageFor(p(0.3, false), NOW)?.stage).toBe('renew_1'); expect(stageFor(p(-0.5, false), NOW)?.stage).toBe('grace');
    for (const d of [3, 1, 0.3]) expect(stageFor(p(d, true), NOW)?.stage, `card ${d}`).toBe('renew_3');
    expect(stageFor(p(0.3), NOW)?.stage).toBe('renew_3');   // not known to be a transfer shop: the old behaviour
  });
  it('the message says it ends within 24 hours, how to renew, and does not scare: records stay safe', () => {
    const f = { name: 'Ada', tier: 'starter_5k', end: inDays(0.4), days: 1, byCard: false, entries: 12, sales: 0, owed: 20000, owedCount: 2, waiting: 0 };
    const t = composeRenewal('renew_1', f).join('\n');
    expect(t).toMatch(/Starter plan ends .* within the next 24 hours/); expect(t).toMatch(/Renew.*transfer, bank or USSD/); expect(t).toMatch(/12 entries.*₦20,000 still owed.*stay safe/s);
    expect(composeRenewal('renew_1', { ...f, entries: 0 }).join('\n')).not.toMatch(/entries/);
  });
});

describe('runRenewalReminders', () => {
  const shop = (o: any = {}) => ({ id: 'b1', owner_phone: '2348011110001', name: 'Ada Fabrics', created_at: inDays(-11), subscription_tier: 'trial', trial_ends_at: inDays(2.5), subscription_expires_at: inDays(2.5), paystack_subscription_code: null, ...o });
  beforeEach(() => { S.trials = []; S.paid = []; S.paidHistory.clear(); S.inWindow.clear(); S.claims.clear(); S.sent.length = 0; S.stopped.clear(); S.sendFails = false; });

  it('sends one trial reminder inside the window, with the real figures and a plans button', async () => {
    S.trials = [shop()]; S.inWindow.add('2348011110001');
    const r = await runRenewalReminders(NOW);
    expect(r).toEqual({ checked: 1, sent: 1, skippedWindow: 0 });
    expect(S.sent[0]!.text).toMatch(/5 entries/); expect(S.sent[0]!.text).toMatch(/₦120,000/); expect(S.sent[0]!.btn).toMatch(/plan/i);
  });
  it('never twice for the same stage and expiry, even if the job runs again', async () => {
    S.trials = [shop()]; S.inWindow.add('2348011110001');
    await runRenewalReminders(NOW); await runRenewalReminders(NOW + 3_600_000);
    expect(S.sent).toHaveLength(1);
  });
  it('outside the free window: nothing is sent and nothing is claimed, so a later day can still reach them', async () => {
    S.trials = [shop()];
    const r = await runRenewalReminders(NOW);
    expect(r.sent).toBe(0); expect(r.skippedWindow).toBe(1); expect(S.claims.size).toBe(0);
    S.inWindow.add('2348011110001'); expect((await runRenewalReminders(NOW + 86_400_000)).sent).toBe(1);
  });
  it('the owner who said REMINDERS OFF is left alone', async () => {
    S.trials = [shop()]; S.inWindow.add('2348011110001'); S.stopped.add('b1');
    expect((await runRenewalReminders(NOW)).sent).toBe(0);
  });
  it('fake numbers and the admin are skipped', async () => {
    S.trials = [shop({ id: 'x', owner_phone: '2349000000123' }), shop({ id: 'y', owner_phone: '2348099999999' })]; S.inWindow.add('2349000000123').add('2348099999999');
    expect((await runRenewalReminders(NOW, '2348099999999')).sent).toBe(0);
  });
  it('a failed send gives the claim back so the next run retries', async () => {
    S.trials = [shop()]; S.inWindow.add('2348011110001'); S.sendFails = true;
    expect((await runRenewalReminders(NOW)).sent).toBe(0); expect(S.claims.size).toBe(0);
    S.sendFails = false; expect((await runRenewalReminders(NOW + 3_600_000)).sent).toBe(1);
  });
  it('a paid shop that has paid before gets renew_3; one that never paid gets the trial wording', async () => {
    S.paid = [shop({ id: 'p1', owner_phone: '2348011110002', subscription_tier: 'starter_5k', subscription_expires_at: inDays(2), paystack_subscription_code: 'SUB_x' }), shop({ id: 'p2', owner_phone: '2348011110003', subscription_tier: 'growth_15k', subscription_expires_at: inDays(2) })];
    S.paidHistory.add('p1'); S.inWindow.add('2348011110002').add('2348011110003');
    await runRenewalReminders(NOW);
    const to = (p: string) => S.sent.find((m) => m.to === p)!.text;
    expect(to('2348011110002')).toMatch(/renews .* automatically/s); expect(to('2348011110003')).toMatch(/free trial ends/);
  });
  it('a transfer shop gets TWO reminders in its last days (3 days out, then the last day), each once, with a one-tap Renew button for its own plan and period', async () => {
    const mk = (days: number) => shop({ id: 'p1', owner_phone: '2348011110002', subscription_tier: 'lite', billing_cycle: 'monthly', subscription_expires_at: inDays(days), paystack_subscription_code: null });
    S.paidHistory.add('p1'); S.inWindow.add('2348011110002');
    S.paid = [mk(2.6)]; await runRenewalReminders(NOW); await runRenewalReminders(NOW + 3_600_000);
    expect(S.sent).toHaveLength(1); expect(S.sent[0]!.text).toMatch(/plan ends/); expect(S.sent[0]!.ids).toEqual(['PAY:lite:monthly:transfer', 'PLANS']);
    S.paid = [mk(0.7)]; const NOW2 = NOW + 1.9 * 86_400_000; S.paid = [shop({ id: 'p1', owner_phone: '2348011110002', subscription_tier: 'lite', billing_cycle: 'monthly', subscription_expires_at: inDays(2.6), paystack_subscription_code: null })];
    await runRenewalReminders(NOW2); await runRenewalReminders(NOW2 + 3_600_000);
    expect(S.sent).toHaveLength(2); expect(S.sent[1]!.text).toMatch(/within the next 24 hours/); expect(S.sent[1]!.ids).toEqual(['PAY:lite:monthly:transfer', 'PLANS']);
  });
  it('a yearly transfer shop is sent to renew yearly; a card shop gets no last-day reminder and no transfer button', async () => {
    S.paidHistory.add('p1').add('p2'); S.inWindow.add('2348011110002').add('2348011110003');
    S.paid = [shop({ id: 'p1', owner_phone: '2348011110002', subscription_tier: 'growth_15k', billing_cycle: 'annual', subscription_expires_at: inDays(0.5), paystack_subscription_code: null }),
      shop({ id: 'p2', owner_phone: '2348011110003', subscription_tier: 'starter_5k', billing_cycle: 'monthly', subscription_expires_at: inDays(0.5), paystack_subscription_code: 'SUB_x' })];
    await runRenewalReminders(NOW);
    const to = (ph: string) => S.sent.find((m) => m.to === ph)!;
    expect(to('2348011110002').ids).toEqual(['PAY:growth_15k:annual:transfer', 'PLANS']); expect(to('2348011110002').text).toMatch(/within the next 24 hours/);
    expect(to('2348011110003').ids).toEqual(['PLANS']); expect(to('2348011110003').text).toMatch(/renews .* automatically/s);
  });
  it('a transfer shop outside the free window is not messaged, and is not marked as reminded, so it still gets it the day it writes in', async () => {
    S.paidHistory.add('p1'); S.paid = [shop({ id: 'p1', owner_phone: '2348011110002', subscription_tier: 'lite', billing_cycle: 'monthly', subscription_expires_at: inDays(0.7), paystack_subscription_code: null })];
    expect((await runRenewalReminders(NOW)).skippedWindow).toBe(1); expect(S.claims.size).toBe(0);
    S.inWindow.add('2348011110002'); expect((await runRenewalReminders(NOW + 3_600_000)).sent).toBe(1);
  });
  it('a paid shop past its end gets the failed-renewal message once', async () => {
    S.paid = [shop({ id: 'p1', owner_phone: '2348011110002', subscription_tier: 'starter_5k', subscription_expires_at: inDays(-1) })]; S.paidHistory.add('p1'); S.inWindow.add('2348011110002');
    await runRenewalReminders(NOW); await runRenewalReminders(NOW + 3_600_000);
    expect(S.sent).toHaveLength(1); expect(S.sent[0]!.text).toMatch(/did not go through/);
  });
});
