import { describe, expect, it } from 'vitest';
import { aboutQuestion, firstWinLines, introLines, parseArrival } from '../lib/arrival.js';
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
  ['LCCI', 'lcci', 'generic'],
  ['lcci', 'lcci', 'generic'],
  ['LCCI event', 'lcci', 'generic'],
  ['  Lcci!  ', 'lcci', 'generic'],
  ['Hi, I am from the LCCI event #lcci', 'lcci', 'generic'],
  ['Hi #friend', 'friend', 'generic'],
];

describe('every campaign link is recorded under its own channel', () => {
  for (const [text, source, hook] of FIRST_MESSAGES) {
    it(`"${text}" → #${source}, ${hook} first win`, () => { expect(parseArrival(text)).toEqual({ source, hook }); });
  }
  it('a plain hello has no channel and gets the flyer first win', () => { expect(parseArrival('Hi')).toEqual({ source: null, hook: 'generic' }); });
  it('the word LCCI inside a sentence is not the LCCI event', () => { expect(parseArrival('My LCCI membership is expired').source).toBeNull(); });
  it('LCCI arrivals are greeted as event guests; everyone else is not', () => {
    expect(introLines('Ada', false, 4, 'lcci').join('\n')).toContain('meet you at the *LCCI* event');
    expect(introLines('Ada', false, 4, 'radio').join('\n')).not.toContain('LCCI');
    expect(introLines('Ada', false, 4).join('\n')).not.toContain('LCCI');
  });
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
    expect(t('lcci')).toBe('Hi, I am from the LCCI event #lcci');
    expect(t('radio')).toBe('Show me how Unbarmore works #radio');
    expect(t('friend')).toBe('Hi #friend');
  });
});

describe('the first message explains Unbarmore, then asks ONE thing', () => {
  const intro = introLines('Ada', false, 3).join('\n');
  it('says what it is and what the person gets, with no outside explanation needed', () => {
    expect(intro).toContain('Welcome to *Unbarmore*, Ada');
    expect(intro).toMatch(/record your sales and expenses/);
    expect(intro).toMatch(/who owes you/);
    expect(intro).toMatch(/English, Pidgin or Yoruba/);
    expect(intro).toMatch(/14 days free/);
  });
  it('asks only what they sell (the name comes after the first win), and does not push a flyer, video or debt task yet', () => {
    expect(intro).toContain('*1. What do you sell or do?*');
    expect(intro).not.toContain('What is your business name?');
    expect(intro).not.toMatch(/Send ONE product photo|flyer Ankara|owes me 14k/);
    expect(intro.match(/\*\d\. /g)).toHaveLength(1);
  });
  it('tells the truth about how many questions there are, and mentions a saved referral', () => {
    expect(introLines(null, false, 3).join('\n')).toContain('3 quick questions');
    expect(introLines(null, true, 2).join('\n')).toContain('2 quick questions');
    expect(introLines(null, true, 2).join('\n')).toContain('referral is saved');
    expect(introLines(null, false, 3).join('\n')).not.toContain('referral is saved');
  });
  it('question 2 invites any wording, with examples', () => {
    expect(aboutQuestion('Ada Fabrics').join('\n')).toMatch(/Ada Fabrics.*\n?.*1\. What do you sell or do/s);
    expect(aboutQuestion(null).join('\n')).toContain('your own way');
  });
});

describe('the first win comes AFTER the questions, matched to where they came from', () => {
  it('each link gets its own task, and a plain hello gets the "what do you forget most" choice', () => {
    expect(firstWinLines('flyer', 'Ada', null).join('\n')).toContain('flyer Ankara gown 15k');
    expect(firstWinLines('debt', 'Ada', null).join('\n')).toContain('owes me');
    expect(firstWinLines('quiet', 'Ada', null).join('\n')).toContain('WIN BACK');
    expect(firstWinLines('generic', 'Ada', null).join('\n')).toContain('What do you forget most');
  });
  it('shows back what they said they sell, and never names a shop "My Business"', () => {
    expect(firstWinLines('generic', 'Ada Fabrics', 'Ankara and lace').join('\n')).toContain('*Ankara and lace* business');
    expect(firstWinLines('generic', null, null).join('\n')).toContain("You're all set!");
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

describe('the first message is short enough that the question is in view', () => {
  const lines = (name: string | null = 'Ada', saved = false, n: 2 | 3 | 4 = 3, source: string | null = null) => introLines(name, saved, n, source);
  it('about 450 characters (it was 740), and the question comes before WhatsApp\'s "Read more" fold: within the first 10 lines and the first 600 characters', () => {
    const t = lines().join('\n');
    expect(t.length).toBeLessThanOrEqual(520); expect(t.length).toBeGreaterThan(300);
    expect(t.indexOf('*1. What do you sell or do?*')).toBeLessThan(600); expect(t.split('\n').findIndex((l) => l.includes('*1. What do you sell or do?*'))).toBeLessThan(10);
  });
  it('even with a saved referral and the LCCI line, the question is still in view', () => {
    const t = lines('Ada', true, 2, 'lcci').join('\n');
    expect(t).toContain('Your friend\'s referral is saved'); expect(t).toContain('LCCI'); expect(t.length).toBeLessThanOrEqual(600); expect(t.indexOf('*1. What do you sell or do?*')).toBeLessThan(650);
  });
  it('leads with the welcome and the free days, then the one sentence of what it does, in English, Pidgin or Yoruba, then the question', () => {
    const t = lines().join('\n');
    expect(t.startsWith('👋 Welcome to *Unbarmore*, Ada! *14 days free*, no card.')).toBe(true);
    expect(t.indexOf('14 days free')).toBeLessThan(t.indexOf('keep more of the money your business makes')); expect(t.indexOf('English, Pidgin or Yoruba')).toBeLessThan(t.indexOf('First, 3 quick questions'));
    expect(t.indexOf('First, 3 quick questions')).toBeLessThan(t.indexOf('*1. What do you sell or do?*'));
  });
  it('promises only what the product does, and says the reminders are for the owner to review and send (nothing is sent to customers on its own)', () => {
    const t = lines().join('\n');
    expect(t).toContain('write the reminders for you to review and send'); expect(t).not.toMatch(/₦|\d+%|guarantee|automatic|we will chase|flyer|video|invoice/i);
    expect(t).not.toContain('I will ask your business name');
  });
  it('a stranger with no first name is not greeted by a blank', () => { expect(lines(null).join('\n').startsWith('👋 Welcome to *Unbarmore*! *14 days free*')).toBe(true); });
});
