import { describe, expect, it } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x', REDIS_URL: 'redis://127.0.0.1:6379',
  });
});
import { vi } from 'vitest';
vi.mock('../db/supabase.js', () => ({ db: {} }));
const F = await import('../flows/firstWin.js');

const base = { ageMs: 3_600_000, hasEntry: false, isStaff: false, replyHasButtons: false, replyShowsExample: false, sessionIdle: true, replyNo: 2, lastNudgeNo: null as number | null, sent: 0 };

describe('guideDue', () => {
  it('a new shop with no entry, on a plain reply: yes', () => expect(F.guideDue(base)).toBe(true));
  it('never once they have saved an entry, after 48 hours, for staff', () => {
    expect(F.guideDue({ ...base, hasEntry: true })).toBe(false);
    expect(F.guideDue({ ...base, ageMs: 49 * 3_600_000 })).toBe(false);
    expect(F.guideDue({ ...base, isStaff: true })).toBe(false);
  });
  it('never on a reply with buttons, one that already shows an example, or while a question waits', () => {
    expect(F.guideDue({ ...base, replyHasButtons: true })).toBe(false);
    expect(F.guideDue({ ...base, replyShowsExample: true })).toBe(false);
    expect(F.guideDue({ ...base, sessionIdle: false })).toBe(false);
  });
  it('never two replies in a row, and at most MAX_NUDGES in total', () => {
    expect(F.guideDue({ ...base, replyNo: 5, lastNudgeNo: 4 })).toBe(false);
    expect(F.guideDue({ ...base, replyNo: 6, lastNudgeNo: 4 })).toBe(true);
    expect(F.guideDue({ ...base, sent: F.MAX_NUDGES })).toBe(false);
  });
});

describe('cleanExample (the AI example must read like a real entry)', () => {
  it.each([
    ['sold 2 crates of eggs 9k cash', 'sold 2 crates of eggs 9k cash'],
    ['"Sold 3 chickens 24k transfer."', 'sold 3 chickens 24k transfer'],
    ['did braids for Ada 15k transfer', 'did braids for Ada 15k transfer'],
  ])('%s → %s', (raw, out) => expect(F.cleanExample(raw)).toBe(out));
  it.each([['Hello! Here is an example for you'], ['sold eggs'], [''], ['x'.repeat(80) + ' 5k'], ['you could try telling me 5k']])('rejects %s', (raw) => expect(F.cleanExample(raw)).toBeNull());
});

describe('showsExample', () => {
  it('spots a reply that already tells them what to send', () => {
    expect(F.showsExample('Easiest start: tell me your last sale, like sold 2 bags rice 30k')).toBe(true);
    expect(F.showsExample('*Your customers — 1 on your list*')).toBe(false);
  });
});

describe('fallbackExample', () => {
  it('services get a service example', () => { expect(F.fallbackExample('services')).toMatch(/^did /); expect(F.fallbackExample(null)).toMatch(/^sold /); });
});
