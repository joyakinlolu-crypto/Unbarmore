import { describe, expect, it } from 'vitest';

import { vi } from 'vitest';
vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});
import { unitDoubt, unitCheckText } from '../flows/unitCheck.js';
import { draftLine } from '../flows/ledger.js';

describe('unitDoubt: "at the rate of X" for all, or for each? (any shop that sells by a measure)', () => {
  it('fabric: 4 yards at 16,000 when she always charged ~16,000 a piece → offers 64,000', () => {
    expect(unitDoubt(4, 16000, [16000, 16000, 15500])).toEqual({ perUnit: 4000, asEachTotal: 64000 });
  });
  it('fuel: 20 litres at 900 when litres have sold at ~900 each → offers 18,000', () => {
    expect(unitDoubt(20, 900, [880, 900, 920])).toEqual({ perUnit: 45, asEachTotal: 18000 });
  });
  it('rice: 3 bags at 45,000 when a bag is ~45,000 → offers 135,000', () => {
    expect(unitDoubt(3, 45000, [44000, 46000])).toEqual({ perUnit: 15000, asEachTotal: 135000 });
  });
  it('silent when the per-unit price fits what she charged before', () => {
    expect(unitDoubt(4, 16000, [4000, 4200, 3900])).toBeNull();
  });
  it('silent for graded stock: a wide band of past prices already includes both readings', () => {
    expect(unitDoubt(4, 16000, [4000, 16000, 21500, 14000])).toBeNull();
  });
  it('silent with too little history, a single unit, or a figure that is no normal one-unit price either', () => {
    expect(unitDoubt(4, 16000, [16000])).toBeNull();
    expect(unitDoubt(1, 16000, [16000, 16000])).toBeNull();
    expect(unitDoubt(4, 500, [16000, 16000])).toBeNull();
    expect(unitDoubt(4, 900000, [16000, 16000])).toBeNull();
  });
});

describe('the card shows the price per unit', () => {
  const d = (q: number, total: number) => ({ tx_type: 'sale', description: `${q} × Cord Lace`, quantity: q, total_amount_ngn: total, amount_paid_ngn: total, payment_method: null, customer_name: null }) as any;
  it('more than one unit: "(₦4k each)"', () => expect(draftLine(d(4, 16000))).toMatch(/₦16,000 _\(₦4k each\)_/));
  it('one unit or an expense: unchanged', () => {
    expect(draftLine(d(1, 16000))).not.toMatch(/each/);
    expect(draftLine({ ...d(4, 800), tx_type: 'expense' })).not.toMatch(/each/);
  });
});

describe('the question', () => {
  it('names both readings and the tap', () => {
    const t = unitCheckText([{ row: { quantity: 4, total_amount_ngn: 16000 } as any, doubt: { perUnit: 4000, asEachTotal: 64000 } }])!;
    expect(t).toMatch(/₦16,000 for all 4, or for each/); expect(t).toMatch(/₦64,000/); expect(t).toMatch(/Each, not total/);
    expect(unitCheckText([])).toBeNull();
  });
});
