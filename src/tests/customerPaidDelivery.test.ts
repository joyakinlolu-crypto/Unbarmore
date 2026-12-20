import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});

const state = vi.hoisted(() => ({ rows: [] as any[], inserted: [] as any[] }));
vi.mock('../db/supabase.js', async (orig) => {
  const real = await orig<typeof import('../db/supabase.js')>();
  return {
    ...real,
    db: { from: () => ({ insert: (r: any) => { state.inserted.push(r); state.rows.push({ ...r, id: `n${state.inserted.length}`, customers: null }); return Promise.resolve({ error: null }); } }) },
    getBatchRows: async () => state.rows,
  };
});

import { customerPaidDelivery, deliveryOffer } from '../flows/ledger.js';

const actor: any = { phone: '2348011111111', business: { id: 'b1' }, user: { id: 'u1' }, isStaff: false };
const sale = (o: any = {}) => ({ id: 's1', business_id: 'b1', batch_id: 'x', tx_type: 'sale', category: 'Sales', description: '2 × Honey', quantity: 2, total_amount_ngn: 40000, amount_paid_ngn: 40000, payment_method: 'transfer', customer_id: 'c1', customers: { name: 'Ada' }, source_channel: 'whatsapp_text', status: 'pending_confirm', created_at: '2026-12-13T10:00:00.000Z', logged_by_user_id: 'u1', ...o });
const cost = (o: any = {}) => ({ id: 'e1', business_id: 'b1', batch_id: 'x', tx_type: 'expense', category: 'Logistics/Dispatch', description: 'Logistics/Dispatch', quantity: 1, total_amount_ngn: 6000, amount_paid_ngn: 6000, payment_method: 'cash', customer_id: null, customers: null, source_channel: 'whatsapp_text', status: 'pending_confirm', created_at: '2026-12-13T10:00:00.001Z', logged_by_user_id: 'u1', ...o });
beforeEach(() => { state.rows = [sale(), cost()]; state.inserted = []; });
const text = (r: any) => JSON.stringify(r);

describe('a sale and a delivery cost in the same entry', () => {
  it('is offered "customer paid it", with the amount, and never decided silently', () => {
    const o = deliveryOffer([{ tx_type: 'sale', category: 'Sales', description: 'Honey', total_amount_ngn: 40000 }, { tx_type: 'expense', category: 'Logistics/Dispatch', description: 'x', total_amount_ngn: 6000 }]);
    expect(o?.amount).toBe(6000); expect(o?.text).toContain('₦6,000'); expect(o?.text).toContain('Customer paid it');
  });
  it('is not offered with no sale, with no delivery cost, with two delivery costs, or when a Delivery line is already there', () => {
    const s = { tx_type: 'sale', category: 'Sales', description: 'Honey', total_amount_ngn: 1 }, c = { tx_type: 'expense', category: 'Logistics/Dispatch', description: 'x', total_amount_ngn: 6000 };
    expect(deliveryOffer([c])).toBeNull(); expect(deliveryOffer([s])).toBeNull();
    expect(deliveryOffer([s, { ...s, description: 'Fuel', category: 'Fuel/Diesel', tx_type: 'expense' }])).toBeNull();
    expect(deliveryOffer([s, c, c])).toBeNull();
    expect(deliveryOffer([s, { ...s, description: 'Delivery' }, c])).toBeNull();
  });
  it('a plain expense with the word delivery in it counts; fuel does not', () => {
    const s = { tx_type: 'sale', category: 'Sales', description: 'Honey', total_amount_ngn: 1 };
    expect(deliveryOffer([s, { tx_type: 'expense', category: 'Other', description: 'waybill to Abuja', total_amount_ngn: 3000 }])).not.toBeNull();
    expect(deliveryOffer([s, { tx_type: 'expense', category: 'Fuel/Diesel', description: 'fuel', total_amount_ngn: 3000 }])).toBeNull();
  });
});

describe('[🚚 Customer paid it]', () => {
  it('adds a paid-in-full Delivery sale for the same customer and way of paying, and keeps the cost', async () => {
    const r = await customerPaidDelivery(actor, 'x');
    expect(state.inserted).toHaveLength(1);
    expect(state.inserted[0]).toMatchObject({ tx_type: 'sale', description: 'Delivery', quantity: 1, total_amount_ngn: 6000, amount_paid_ngn: 6000, unit_price_ngn: 6000, customer_id: 'c1', payment_method: 'transfer', batch_id: 'x', business_id: 'b1', status: 'pending_confirm', product_id: null });
    expect(state.rows.some((x) => x.tx_type === 'expense' && x.total_amount_ngn === 6000)).toBe(true);   // profit stays right
    expect(text(r)).toContain('Delivery'); expect(text(r)).toContain('TXC:x');
  });
  it('a second tap changes nothing (no double delivery)', async () => {
    await customerPaidDelivery(actor, 'x'); await customerPaidDelivery(actor, 'x');
    expect(state.inserted).toHaveLength(1);
  });
  it('refuses another shop\'s entry, a staff member\'s colleague\'s entry, and an already saved one', async () => {
    state.rows = [sale({ business_id: 'other' }), cost({ business_id: 'other' })];
    expect(text(await customerPaidDelivery(actor, 'x'))).toContain('expired');
    state.rows = [sale({ status: 'confirmed' }), cost()];
    expect(text(await customerPaidDelivery(actor, 'x'))).toContain('expired');
    state.rows = [sale({ logged_by_user_id: 'u2' }), cost({ logged_by_user_id: 'u2' })];
    expect(text(await customerPaidDelivery({ ...actor, isStaff: true }, 'x'))).toContain('expired');
    expect(state.inserted).toEqual([]);
  });
});
