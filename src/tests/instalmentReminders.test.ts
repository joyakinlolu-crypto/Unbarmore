import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});

import { instalmentsDue, INSTALMENT_NUDGE_MAX_LATE_DAYS, type PlanInstalment } from '../lib/quote.js';
import { composeMorning, type MorningFacts } from '../flows/morning.js';

const plan = (due: string): PlanInstalment[] => [{ no: 1, amount: 50_000, due, label: 'Deposit' }, { no: 2, amount: 50_000, due: '2027-01-01', label: 'Balance' }];
const row = (no: number, due: string, createdAt: string, name: string | null = 'Mama Tunde', p: PlanInstalment[] | null = plan(due)) => ({ quote_no: no, customer_name: name, payment_plan: p, created_at: createdAt });
const TODAY = '2026-12-10';

describe('an invoice whose deposit was never marked paid', () => {
  it('shows up the morning after it was issued, when the deposit was due on issue', () => {
    const r = instalmentsDue([row(14, '2026-12-09', '2026-12-09T09:00:00Z')], TODAY);
    expect(r).toEqual([{ label: 'INV-014', customer: 'Mama Tunde', instalment: 'deposit', amount: 50_000, late: 1 }]);
  });
  it('shows up on the day it is due, and counts the days late', () => {
    expect(instalmentsDue([row(1, '2026-12-10', '2026-12-01T09:00:00Z')], TODAY)[0]!.late).toBe(0);
    expect(instalmentsDue([row(2, '2026-12-03', '2026-12-01T09:00:00Z')], TODAY)[0]!.late).toBe(7);
  });
  it('says nothing yet: invoice made today, deposit not due yet, no plan, or long overdue', () => {
    expect(instalmentsDue([row(3, '2026-12-10', '2026-12-10T08:00:00Z')], TODAY)).toEqual([]);                 // made today: they only just got it
    expect(instalmentsDue([row(4, '2026-12-15', '2026-12-09T08:00:00Z')], TODAY)).toEqual([]);                 // due in the future
    expect(instalmentsDue([row(5, '2026-12-09', '2026-12-09T08:00:00Z', 'X', null)], TODAY)).toEqual([]);       // no plan
    expect(instalmentsDue([row(6, '2026-10-01', '2026-10-01T08:00:00Z')], TODAY)).toEqual([]);                 // more than 30 days late
    expect(INSTALMENT_NUDGE_MAX_LATE_DAYS).toBe(30);
  });
  it('uses the Lagos date for "made today" (11 PM UTC is already tomorrow in Lagos)', () => {
    expect(instalmentsDue([row(7, '2026-12-10', '2026-12-09T23:30:00Z')], TODAY)).toEqual([]);                 // 00:30 on the 10th in Lagos = today
  });
  it('the most overdue is listed first', () => {
    const r = instalmentsDue([row(8, '2026-12-09', '2026-12-08T08:00:00Z'), row(9, '2026-12-02', '2026-12-01T08:00:00Z')], TODAY);
    expect(r.map((x) => x.label)).toEqual(['INV-009', 'INV-008']);
  });
});

describe('the 7 AM note', () => {
  const base: MorningFacts = { businessName: 'Ada Fabrics', yesterday: null, debts: [], quiet: [], lowStock: [], unconfirmed: 0, productsUpdated: 0, customersAdded: 0, isMonday: false, praise: null, appNudge: null } as unknown as MorningFacts;
  const inst = [{ label: 'INV-014', customer: 'Mama Tunde', instalment: 'deposit', amount: 50_000, late: 2 }];
  it('lists it, and asks the one useful question', () => {
    const t = composeMorning({ ...base, instalments: inst }).lines.join('\n');
    expect(t).toContain("Mama Tunde's deposit on INV-014 (₦50,000) was due 2 days ago and is not marked paid");
    expect(t).toContain('Did Mama Tunde pay the deposit on INV-014?');
    expect(t).toContain('INV-014 PAID 50k');
  });
  it('says "due today" on the day', () => {
    expect(composeMorning({ ...base, instalments: [{ ...inst[0]!, late: 0 }] }).lines.join('\n')).toContain('is due today and is not marked paid');
  });
  it('an overdue debt still comes first, and with nothing due there is no invoice line', () => {
    const t = composeMorning({ ...base, debts: [{ name: 'Kalu', amount: 28_000, late: 3, age: 20 }] as never, instalments: inst }).lines.join('\n');
    expect(t).toContain('Start with Kalu');
    expect(composeMorning(base).lines.join('\n')).not.toContain('not marked paid');
  });
});
