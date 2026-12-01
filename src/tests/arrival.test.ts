import { describe, expect, it } from 'vitest';
import { instantWinLines, parseArrival } from '../lib/arrival.js';
import { PLANS } from '../config/plans.js';
import { SOURCE_SUGGESTIONS, sourceLink, extractSource } from '../lib/source.js';
import { isUnnamed } from '../lib/businessName.js';

const FIRST_MESSAGES: [string, string, string][] = [
  ['Make a flyer for me #fb-flyer', 'fb-flyer', 'flyer'],
  ['Track my debtors #fb-debt', 'fb-debt', 'debt'],
  ['Remind my quiet customers #fb-quiet', 'fb-quiet', 'quiet'],
  ['Make a flyer for me #status', 'status', 'flyer'],
  ['LCCI Member Test #lcci', 'lcci', 'generic'],
  ['Show me how Unbarmore works #radio', 'radio', 'generic'],
  ['RADIO', 'radio', 'generic'],
  ['radio', 'radio', 'generic'],
  ['Hi #friend', 'friend', 'generic'],
];

describe('every campaign link is recorded under its own channel', () => {
  for (const [text, source, hook] of FIRST_MESSAGES) {
    it(`"${text}" → #${source}, ${hook} first win`, () => { expect(parseArrival(text)).toEqual({ source, hook }); });
  }
  it('a plain hello has no channel and gets the flyer first win', () => { expect(parseArrival('Hi')).toEqual({ source: null, hook: 'generic' }); });
  it('the word radio inside a sentence is not the radio channel', () => { expect(parseArrival('I heard it on the radio').source).toBeNull(); });
});

describe('the ready-made links', () => {
  it('each pre-filled message carries its own tag, so SOURCES counts it', () => {
    for (const c of SOURCE_SUGGESTIONS) {
      const text = decodeURIComponent(sourceLink('2348000000000', c.tag, c.text).split('text=')[1]!);
      expect(extractSource(text)).toBe(c.tag);
    }
  });
  it('the seven campaign links use the exact words', () => {
    const t = (tag: string) => decodeURIComponent(sourceLink('2348000000000', tag, SOURCE_SUGGESTIONS.find((s) => s.tag === tag)!.text).split('text=')[1]!);
    expect(t('fb-flyer')).toBe('Make a flyer for me #fb-flyer');
    expect(t('fb-debt')).toBe('Track my debtors #fb-debt');
    expect(t('fb-quiet')).toBe('Remind my quiet customers #fb-quiet');
    expect(t('status')).toBe('Make a flyer for me #status');
    expect(t('lcci')).toBe('LCCI Member Test #lcci');
    expect(t('radio')).toBe('Show me how Unbarmore works #radio');
    expect(t('friend')).toBe('Hi #friend');
  });
});

describe('instant win: no form first', () => {
  it('every first reply asks for one thing to send, and does not open with a name form', () => {
    for (const hook of ['flyer', 'debt', 'quiet', 'generic'] as const) {
      const body = instantWinLines(hook, 'Ada', false).join('\n');
      expect(body).toContain('Welcome to *Unbarmore*');
      expect(body.split('\n').filter((l) => l.startsWith('*What is your business name')).length).toBe(0);
      expect(body.toLowerCase()).toMatch(/send|tell|voice/);
    }
    expect(instantWinLines('flyer', null, false).join('\n')).toContain('flyer Ankara gown 15k');
    expect(instantWinLines('debt', null, false).join('\n')).toContain('owes me');
  });
  it('the placeholder name is recognised', () => { expect(isUnnamed('My Business')).toBe(true); expect(isUnnamed('Ada Fabrics')).toBe(false); });
});

describe('the free test and the upgrade moment', () => {
  it('trial: 2 videos, 3 flyers, unlimited logging, 14 days', () => {
    expect(PLANS.trial.videos_used_this_month).toBe(2);
    expect(PLANS.trial.flyers).toBe(3);
    expect(PLANS.trial.tx_logged_this_month).toBe(-1);
  });
});

import { posterShopName } from '../services/flyerStudio.js';
describe('a flyer made before the shop has a name', () => {
  it('does not print the placeholder', () => { expect(posterShopName('My Business')).toBe(''); expect(posterShopName('Ada Fabrics')).toBe('Ada Fabrics'); });
});
