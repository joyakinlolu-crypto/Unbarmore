import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});
import { BRAND_COLOURS, BRAND_KEYS, brandFor, canUseBrandColour, contrast, flyerThemeFor, parseBrandColour, parseBrandCommand, tint } from '../lib/brandColour.js';
import { voiceCommand } from '../lib/voiceCommand.js';
import { PLANS, PRICES_NGN } from '../config/plans.js';

describe('the nine colours are always readable', () => {
  it('there are exactly nine, including royal blue, and the migration allows exactly those', () => {
    expect(BRAND_COLOURS).toHaveLength(9);
    expect(BRAND_COLOURS.map((c) => c.name)).toEqual(expect.arrayContaining(['royal blue', 'navy', 'gold', 'red', 'green']));
    const sql = readFileSync(path.resolve(__dirname, '../../supabase/migrations/038_brand_color.sql'), 'utf8');
    const allowed = [...sql.match(/IN \(([^)]+)\)/)![1]!.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(allowed.sort()).toEqual([...BRAND_KEYS].sort());
  });
  for (const c of BRAND_COLOURS) {
    it(`${c.name}: white text on it, it as text on paper, dark text on its highlight, white text on its flyer colours: all WCAG AA (4.5:1)`, () => {
      expect(contrast('#FFFFFF', c.primary)).toBeGreaterThanOrEqual(4.5);          // logo box, white letters
      expect(contrast(c.primary, '#FFFFFF')).toBeGreaterThanOrEqual(4.5);          // title and headings on white paper
      expect(contrast(c.primary, tint(c.primary))).toBeGreaterThanOrEqual(4.5);    // "Pay to" label on its own tint
      expect(contrast('#FFFFFF', c.bg)).toBeGreaterThanOrEqual(4.5);               // flyer: white words on the deep colour
      expect(contrast('#FFFFFF', c.mid)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c.ink, c.accent)).toBeGreaterThanOrEqual(4.5);               // flyer: price and tag on the highlight
    });
  }
});

describe('saying the colour', () => {
  it('finds a colour in ordinary wording, longest name first', () => {
    expect(parseBrandColour('royal blue')?.key).toBe('royal_blue');
    expect(parseBrandColour('Navy Blue')?.key).toBe('navy');
    expect(parseBrandColour('blue')?.key).toBe('royal_blue');
    expect(parseBrandColour('make it GOLD please')?.key).toBe('gold');
    expect(parseBrandColour('maroon')?.key).toBe('wine');
    expect(parseBrandColour('pink')).toBeNull();
    expect(parseBrandColour('goldfish')).toBeNull();
  });
  it('understands the commands, with color or colour', () => {
    const k = (s: string) => { const c = parseBrandCommand(s); return c?.kind === 'set' ? c.colour.key : c?.kind ?? null; };
    expect(k('Set brand color royal blue')).toBe('royal_blue'); expect(k('brand colour navy')).toBe('navy'); expect(k('BRAND COLOUR GOLD')).toBe('gold');
    expect(k('my brand color is red')).toBe('red'); expect(k('change brand colour to green')).toBe('green'); expect(k('set my brand color wine.')).toBe('wine');
    expect(k('BRAND COLOUR')).toBe('show'); expect(k('brand colour reset')).toBe('reset'); expect(k('brand colour default')).toBe('reset'); expect(k('brand colour pink')).toBe('unknown');
    expect(parseBrandCommand('I want a nice brand')).toBeNull(); expect(parseBrandCommand('sold 2 lace 40k')).toBeNull();
  });
  it('by voice: only when a known colour is clearly said after "brand colour"', () => {
    expect(voiceCommand('Set brand color royal blue')).toBe('BRAND COLOUR ROYAL BLUE');
    expect(voiceCommand('brand colour navy blue')).toBe('BRAND COLOUR NAVY');
    expect(voiceCommand('please set my brand color to gold')).toBe('BRAND COLOUR GOLD');
    expect(voiceCommand('brand colour')).toBeNull(); expect(voiceCommand('brand colour pink')).toBeNull();
    expect(voiceCommand('I sold two bags of rice and I think my brand colour should be red but let me think')).toBeNull();   // a sentence is a request, never a command
    expect(voiceCommand('plans')).toBe('PLANS');                                                                             // the existing spoken commands still work
  });
});

describe('who gets it: Starter and Growth only', () => {
  it('trial, free and Boost documents stay default; Starter and Growth use the saved colour', () => {
    for (const tier of ['trial', 'free_limited', 'boost']) { expect(canUseBrandColour(tier), tier).toBe(false); expect(brandFor({ subscription_tier: tier, brand_color: 'navy' }), tier).toBeNull(); expect(flyerThemeFor({ subscription_tier: tier, brand_color: 'navy' })).toBeNull(); }
    for (const tier of ['starter_5k', 'growth_15k']) { expect(canUseBrandColour(tier), tier).toBe(true); expect(brandFor({ subscription_tier: tier, brand_color: 'navy' })?.primary).toBe('#1E3A8A'); }
  });
  it('nothing chosen, or a value we do not know, is the default; a downgrade keeps the choice but hides it, and an upgrade brings it back', () => {
    expect(brandFor({ subscription_tier: 'starter_5k', brand_color: null })).toBeNull();
    expect(brandFor({ subscription_tier: 'starter_5k' })).toBeNull();
    expect(brandFor({ subscription_tier: 'starter_5k', brand_color: 'hotpink' })).toBeNull();
    expect(brandFor({ subscription_tier: 'free_limited', brand_color: 'gold' })).toBeNull();
    expect(brandFor({ subscription_tier: 'growth_15k', brand_color: 'gold' })?.key).toBe('gold');
  });
  it('plan prices and every other entitlement are unchanged', () => {
    expect(PRICES_NGN).toEqual({ lite: { monthly: 5_000, annual: 50_000 }, starter_5k: { monthly: 10_000, annual: 100_000 }, growth_15k: { monthly: 25_000, annual: 250_000 } });
    expect(PLANS.trial.themes).toBe(true);                                  // video scene themes stay on during the trial (agreed)
    expect(PLANS.trial.videos_used_this_month).toBe(2); expect(PLANS.starter_5k.videos_used_this_month).toBe(8); expect(PLANS.growth_15k.maxStaff).toBe(10);
  });
});
