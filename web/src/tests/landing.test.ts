import { describe, expect, it } from 'vitest';
import { firstMessage } from '@/lib/pricing';

describe('the landing page first message', () => {
  it('adds a source tag the bot understands, and refuses anything else', () => {
    expect(firstMessage(undefined, 'flyer')).toBe('Hi Unbarmore #flyer');
    expect(firstMessage('unbar-7k2x', 'web-starter')).toBe('Hi Unbarmore UNBAR-7K2X #web-starter');
    expect(firstMessage(undefined, 'x y&z')).toBe('Hi Unbarmore');
  });
  it('is plain "Hi Unbarmore" with no referral', () => { expect(firstMessage(undefined)).toBe('Hi Unbarmore'); expect(firstMessage('')).toBe('Hi Unbarmore'); });
  it('carries a real referral code so the friend who shared the link is credited', () => { expect(firstMessage('unbar-7k2x')).toBe('Hi Unbarmore UNBAR-7K2X'); });
  it('ignores anything that is not a referral code (no injected text)', () => { expect(firstMessage('hello&text=evil')).toBe('Hi Unbarmore'); expect(firstMessage('UNBAR-')).toBe('Hi Unbarmore'); });
});

import { readFileSync } from 'node:fs';
describe('the landing page carries the newest promises', () => {
  const page = readFileSync(new URL('../app/page.tsx', import.meta.url), 'utf8');
  it('speaks about lost customers, money in hand and who it is for', () => {
    expect(page).toContain('No customer slips away');
    expect(page).toContain('We count the money in your hand');
    expect(page).toContain('Land and property');
    expect(page).toContain('Does it count money I have not received?');
  });
});
