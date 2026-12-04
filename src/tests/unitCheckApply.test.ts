import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});

const state = vi.hoisted(() => ({ rows: [] as any[], history: [] as any[], updates: [] as any[] }));
vi.mock('../db/supabase.js', async (orig) => {
  const real = await orig<typeof import('../db/supabase.js')>();
  const q = (table: string) => {
    const api: any = {
      select: () => api, eq: () => api, in: () => api, gte: () => api, limit: () => Promise.resolve({ data: table === 'transactions' ? state.history : [] }),
      update: (u: any) => { state.updates.push(u); return { eq: () => ({ eq: () => ({ eq: () => ({ select: () => Promise.resolve({ data: [{ id: 'x' }] }) }) }) }) }; },
    };
    return api;
  };
  return { ...real, db: { from: q }, getBatchRows: async () => state.rows };
});

import { applyEach } from '../flows/unitCheck.js';

const row = (o: any = {}) => ({ id: 'r1', business_id: 'b1', batch_id: 'n', tx_type: 'sale', status: 'pending_confirm', product_id: 'p1', quantity: 4, total_amount_ngn: 16000, amount_paid_ngn: 16000, ...o });
beforeEach(() => { state.rows = [row()]; state.updates = []; state.history = [{ unit_price_ngn: 16000, batch_id: 'old1' }, { unit_price_ngn: 15500, batch_id: 'old2' }]; });

describe('applyEach', () => {
  it('multiplies the total, keeps a fully paid sale fully paid, and stores the said figure as the unit price', async () => {
    expect(await applyEach('b1', 'n')).toBe(1);
    expect(state.updates[0]).toEqual({ unit_price_ngn: 16000, total_amount_ngn: 64000, amount_paid_ngn: 64000 });
  });
  it('a part payment stays exactly as said', async () => {
    state.rows = [row({ amount_paid_ngn: 5000 })];
    await applyEach('b1', 'n');
    expect(state.updates[0].amount_paid_ngn).toBe(5000);
  });
  it('changes nothing when the history does not support it, or another shop\'s rows, or a confirmed row', async () => {
    state.history = [{ unit_price_ngn: 4000, batch_id: 'o' }, { unit_price_ngn: 4100, batch_id: 'o2' }];
    expect(await applyEach('b1', 'n')).toBe(0);
    state.history = [{ unit_price_ngn: 16000, batch_id: 'o' }, { unit_price_ngn: 16000, batch_id: 'o2' }];
    state.rows = [row({ business_id: 'other' })]; expect(await applyEach('b1', 'n')).toBe(0);
    state.rows = [row({ status: 'confirmed' })]; expect(await applyEach('b1', 'n')).toBe(0);
    expect(state.updates).toEqual([]);
  });
});
