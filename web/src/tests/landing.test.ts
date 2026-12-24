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

describe('the landing page says only what is true', () => {
  const page = readFileSync(new URL('../app/page.tsx', import.meta.url), 'utf8');
  it('the hero demo plays like a silent GIF: autoplay, muted, looping, inline on phones, with a still frame first, and it is labelled as real replies from a sample shop', () => {
    const v = page.slice(page.indexOf('<video'), page.indexOf('/>', page.indexOf('<video')));
    for (const a of ['src="/assets/unbarmore-demo.mp4"', 'poster="/assets/unbarmore-poster.jpg"', 'autoPlay', 'loop', 'muted', 'playsInline', 'preload="metadata"']) expect(v, a).toContain(a);
    expect(page).toContain('Real Unbarmore replies, with a sample shop.');
  });
  it('the demo files are there and small enough for 3G', () => {
    const fs = require('node:fs') as typeof import('node:fs');
    const mp4 = fs.statSync(new URL('../../public/assets/unbarmore-demo.mp4', import.meta.url)).size, jpg = fs.statSync(new URL('../../public/assets/unbarmore-poster.jpg', import.meta.url)).size;
    expect(mp4).toBeGreaterThan(50_000); expect(mp4).toBeLessThan(2_000_000); expect(jpg).toBeLessThan(200_000);
  });
  it('languages: English, Pidgin or Yoruba, never a promise of Hausa or Igbo', () => { expect(page).not.toMatch(/Hausa|Igbo/); expect(page).toContain('English, Pidgin or Yoruba'); });
  it('no made-up results: no testimonials, no invented naira results, no "every customer" style guarantees', () => {
    expect(page).not.toMatch(/Real results|\[Early User Name\]|recovered ₦|One recovered debt can pay for your subscription for the entire year/i);
  });
});

