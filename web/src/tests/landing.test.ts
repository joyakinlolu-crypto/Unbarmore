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

describe('the family testimonial is disclosed as family', () => {
  const page = readFileSync(new URL('../app/page.tsx', import.meta.url), 'utf8');
  const sec = page.slice(page.indexOf('aria-label="Our own family businesses"'), page.indexOf('<section id="pricing"'));
  it('says up front these are our own shops, tags the card Family, names the relationship, and says results vary', () => {
    expect(sec).toContain('We use it in our own family businesses'); expect(sec).toContain('These are our own shops, so we tell you that up front.');
    expect(sec).toContain('>Family<'); expect(sec).toContain('the founder’s wife'); expect(sec).toContain('Olayemi, AsoEwa Fabrics'); expect(sec).toContain('Your results depend on your business.');
    expect((sec.match(/>Family</g) ?? []).length).toBe(2); expect(sec).toContain('<b className="text-ink">Acenook</b> · palm oil and honey'); expect(sec).toContain('the founder’s own business');
  });
  it('is the approved wording, unchanged, and sits before the prices', () => {
    expect(sec).toContain('Being organised helped me pay back a ₦400,000 loan I used to run the business.');
    expect(sec).toContain('Small money is the easiest to lose track of.'); expect(sec).toContain('And our customers love getting a receipt the same day they buy.');
    expect(page.indexOf('aria-label="Our own family businesses"')).toBeLessThan(page.indexOf('<section id="pricing"'));
    expect(page).not.toMatch(/Real results|What our customers say/i);
  });
});

describe('the headline leads with money clarity (approved), and keeps the old headline as the line under it', () => {
  const page = readFileSync(new URL('../app/page.tsx', import.meta.url), 'utf8');
  it('h1 is "Stop guessing where your money went." and the losses line follows it', () => {
    expect(page).toMatch(/<h1[^>]*>Stop guessing where your money went\.<\/h1>\s*<p[^>]*>Stop losing sales, uncollected debts and repeat customers\.<\/p>/);
    expect(page.match(/<h1/g)).toHaveLength(1);
  });
});

describe('every top pain is on the page, promising only what Unbarmore controls', () => {
  const page = readFileSync(new URL('../app/page.tsx', import.meta.url), 'utf8');
  it('missing money (CLOSE and COUNT), who owes you (asked politely), and where to pay on invoices', () => {
    expect(page).toContain("t: 'Find missing money in one message'"); expect(page).toContain('send COUNT and the amount, and Unbarmore tells you exactly how much is missing');
    expect(page).toContain("t: 'Know who owes you, and ask politely'"); expect(page).not.toContain('Get paid what you are owed');
    expect(page).toContain('and your bank details, so customers know where to pay');
  });
});

