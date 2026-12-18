/** The router (the AI step that reads a voice note): the room-bill intent exists only for a shop that has tabs on, and its answer is checked like every other. */
import { describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
import { BrainSchema, ROUTER_SYSTEM } from '../services/geminiBrain.js';

const biz = (tabs?: boolean) => ({ name: 'Sunrise Guest House', recentProducts: [], todayWat: '2026-12-18', ...(tabs ? { tabs } : {}) });

describe('the router prompt', () => {
  it('a shop WITHOUT tabs: the prompt is exactly what it was (no room-bill instructions at all)', () => {
    const p = ROUTER_SYSTEM(biz());
    expect(p).not.toMatch(/ROOM BILLS|TAB →|action open/); expect(p).toContain('LOG_TRANSACTION');
  });
  it('a shop WITH tabs: the room-bill instructions are there, with the way to read the three common sentences and the rule that a sale with no room is still a sale', () => {
    const p = ROUTER_SYSTEM(biz(true));
    expect(p).toContain('TAB → "tab"'); expect(p).toContain('{action:open,room:"Room 4"'); expect(p).toContain('{action:charge,room:"Room 4"'); expect(p).toContain('{action:checkout,room:"Room 4"');
    expect(p).toContain('A sale that names NO room is still LOG_TRANSACTION');
  });
  it('the number the guest gave is asked for only when said, never invented', () => {
    const p = ROUTER_SYSTEM(biz(true)); expect(p).toContain('guest_phone if a number was said');
    expect(BrainSchema.safeParse({ language: 'english', intent: 'TAB', tab: { action: 'open', room: 'Room 4', guest_name: 'Ada', guest_phone: '0803 123 4567' } }).success).toBe(true);
    expect(BrainSchema.safeParse({ language: 'english', intent: 'TAB', tab: { action: 'open', room: 'Room 4', guest_phone: 'x'.repeat(31) } }).success).toBe(false);
  });
  it('the only difference between the two prompts is the room-bill paragraph', () => {
    const on = ROUTER_SYSTEM(biz(true)), off = ROUTER_SYSTEM(biz());
    expect(on.length).toBeGreaterThan(off.length);
    const start = on.indexOf('- TAB →'), end = on.indexOf('- SAVE_LOGO');
    expect(on.slice(0, start) + on.slice(end)).toBe(off);
  });
});

describe('the answer is checked', () => {
  const base = { language: 'english', intent: 'TAB' };
  it('a good room-bill answer is accepted', () => {
    const ok = BrainSchema.safeParse({ ...base, tab: { action: 'charge', room: 'Room 4', items: [{ item_name: 'Jollof rice', quantity: 2, total_ngn: 6000 }] } });
    expect(ok.success).toBe(true);
    expect(BrainSchema.safeParse({ ...base, tab: { action: 'open', room: 'Room 4', guest_name: 'Mr Okon', nights: 3, rate_ngn: 30000, amount_ngn: 50000, payment_method: 'transfer' } }).success).toBe(true);
  });
  it('an invented action, a negative amount, a fractional naira, or 100 nights is refused (so the model cannot slip one through)', () => {
    for (const tab of [{ action: 'refund', room: 'Room 4' }, { action: 'charge', room: 'Room 4', items: [{ item_name: 'x', quantity: 1, total_ngn: -5 }] }, { action: 'charge', room: 'Room 4', items: [{ item_name: 'x', quantity: 1, total_ngn: 10.5 }] }, { action: 'open', room: 'Room 4', nights: 100 }, { action: 'charge', room: 'Room 4', items: [{ item_name: 'x', quantity: 0, total_ngn: 5 }] }])
      expect(BrainSchema.safeParse({ ...base, tab }).success, JSON.stringify(tab)).toBe(false);
  });
  it('the other intents are unchanged: the new one is added, none removed', () => {
    for (const intent of ['LOG_TRANSACTION', 'CREATE_QUOTE', 'QUERY_BUSINESS', 'RECORD_INQUIRY', 'CHASE_DEBTS', 'OFF_TOPIC', 'TAB']) expect(BrainSchema.safeParse({ language: 'english', intent }).success, intent).toBe(true);
  });
});
