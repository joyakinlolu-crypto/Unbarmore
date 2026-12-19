/** The router (the AI step that reads a voice note): the room-bill intent exists only for a shop that has tabs on, and its answer is checked like every other. */
import { describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
import { z } from 'zod';
import { BrainSchemaPlain, BrainSchemaTabs, ROUTER_SYSTEM } from '../services/geminiBrain.js';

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
    expect(BrainSchemaTabs.safeParse({ language: 'english', intent: 'TAB', tab: { action: 'open', room: 'Room 4', guest_name: 'Ada', guest_phone: '0803 123 4567' } }).success).toBe(true);
  });
  it('the only difference between the two prompts is the room-bill paragraph', () => {
    const on = ROUTER_SYSTEM(biz(true)), off = ROUTER_SYSTEM(biz());
    expect(on.length).toBeGreaterThan(off.length);
    const start = on.indexOf('- TAB →'), end = on.indexOf('- SAVE_LOGO');
    expect(on.slice(0, start) + on.slice(end)).toBe(off);
  });
});

describe('the answer shape sent to the AI service (it refuses a shape that is too complex)', () => {
  const size = (sch: z.ZodType) => JSON.stringify(z.toJSONSchema(sch, { target: 'draft-7', unrepresentable: 'any' })).length;
  it('a shop WITHOUT room tabs gets a shape no bigger than before room tabs existed, and no room intent in it', () => {
    expect(size(BrainSchemaPlain)).toBeLessThanOrEqual(13_905);        // the size that worked in production before room tabs (a real outage happened at +16%)
    const js = JSON.stringify(z.toJSONSchema(BrainSchemaPlain, { target: 'draft-7', unrepresentable: 'any' }));
    expect(js).not.toMatch(/"TAB"|"tab"|guest_phone|rate_ngn/);
  });
  it('the room-bill shape adds little, and its room part has NO length, array or range limits', () => {
    expect(size(BrainSchemaTabs) - size(BrainSchemaPlain)).toBeLessThan(1_400);
    const tab = (z.toJSONSchema(BrainSchemaTabs, { target: 'draft-7', unrepresentable: 'any' }) as any).properties.tab;
    expect(JSON.stringify(tab)).not.toMatch(/maxLength|minLength|maxItems|minItems|"minimum"|"maximum"|exclusive|multipleOf|"pattern"/);
  });
  it('both shapes list exactly the same other intents', () => {
    const intents = (sch: z.ZodType) => ((z.toJSONSchema(sch, { target: 'draft-7', unrepresentable: 'any' }) as any).properties.intent.enum as string[]);
    expect(intents(BrainSchemaTabs).filter((x) => x !== 'TAB')).toEqual(intents(BrainSchemaPlain));
  });
  it('a shop without room tabs: an answer with the room intent is refused; with room tabs on, accepted', () => {
    const ans = { language: 'english', intent: 'TAB', tab: { action: 'charge', room: 'Room 4', items: [{ item_name: 'Jollof rice', quantity: 2, total_ngn: 6000 }] } };
    expect(BrainSchemaPlain.safeParse(ans).success).toBe(false); expect(BrainSchemaTabs.safeParse(ans).success).toBe(true);
    for (const intent of ['LOG_TRANSACTION', 'CREATE_QUOTE', 'QUERY_BUSINESS', 'RECORD_INQUIRY', 'CHASE_DEBTS', 'OFF_TOPIC']) { expect(BrainSchemaPlain.safeParse({ language: 'english', intent }).success, intent).toBe(true); expect(BrainSchemaTabs.safeParse({ language: 'english', intent }).success, intent).toBe(true); }
  });
  it('an invented action is still refused by the room shape', () => { expect(BrainSchemaTabs.safeParse({ language: 'english', intent: 'TAB', tab: { action: 'refund', room: 'Room 4' } }).success).toBe(false); });
});
