import { describe, expect, it } from 'vitest';
import { firstWinLines, hookFromTag, parseArrival } from '../lib/arrival.js';
import { extractSource, SOURCE_SUGGESTIONS, sourceLink } from '../lib/source.js';

describe('campaign tags choose the first win; the whole tag is always kept as the channel', () => {
  const rows: [string, string, string][] = [
    ['Hi #debt', 'debt', 'debt'],
    ['Hi #flyer', 'flyer', 'flyer'],
    ['Hi #status-debt', 'status-debt', 'debt'],
    ['Hi #status-sales', 'status-sales', 'clarity'],
    ['Hi #sales', 'sales', 'clarity'],
    ['Hi #debtors-group', 'debtors-group', 'debt'],
    ['Hi #fb-flyer', 'fb-flyer', 'flyer'],
    ['Hi #radio-debt', 'radio-debt', 'debt'],
    ['Hi #winback', 'winback', 'quiet'],
  ];
  for (const [text, source, hook] of rows) it(`"${text}" → channel #${source}, ${hook} first win`, () => { expect(parseArrival(text)).toEqual({ source, hook }); });

  it('status-debt and status-sales are counted as two different channels (so they can be compared)', () => {
    expect(parseArrival('Hi #status-debt').source).not.toBe(parseArrival('Hi #status-sales').source);
  });
});

describe('sensible fallbacks: nobody is stuck or forced into a task', () => {
  it('tags with no routing word, new tags and misspelled tags get the one-tap choice (generic), and are still counted', () => {
    for (const t of ['lcci', 'radio', 'friend', 'status', 'fb', 'p-ada', 'xyz-campaign', 'dbet', 'flyr']) {
      expect(parseArrival(`Hi #${t}`), t).toEqual({ source: t, hook: 'generic' });
    }
  });
  it('no tag at all, or an empty "#", is a plain arrival with the one-tap choice', () => {
    expect(parseArrival('Hi')).toEqual({ source: null, hook: 'generic' });
    expect(parseArrival('Hi #')).toEqual({ source: null, hook: 'generic' });
    expect(hookFromTag(null)).toBe('generic');
  });
  it('what the person WRITES still beats the tag (as before)', () => {
    expect(parseArrival('Make a flyer for me #status-debt').hook).toBe('flyer');
    expect(parseArrival('Track my debtors #status-sales').hook).toBe('debt');
  });
  it('the words must be whole words inside the tag: "mydebtx" is not a debt tag', () => {
    expect(hookFromTag('mydebtx')).toBe('generic');
    expect(hookFromTag('salesforce')).toBe('generic');
  });
});

describe('each first win is a quick, honest first step, and none forces debt', () => {
  const t = (h: Parameters<typeof firstWinLines>[0]) => firstWinLines(h, 'Ada Fabrics', null, 'products').join('\n');
  it('debt: names by voice or text, reminders for the owner to REVIEW and send, and a way out', () => {
    expect(t('debt')).toMatch(/Femi owes me 14k/);
    expect(t('debt')).toMatch(/You review it and press send/);
    expect(t('debt')).toMatch(/No debts to record right now\? Just tell me your last sale/);
    expect(t('debt')).not.toMatch(/chase the|we chase|sent for you|automatically/i);
  });
  it('clarity: last sale, then what it cost, then the profit; with a way to say who owes instead', () => {
    expect(t('clarity')).toMatch(/Sold 2 lace 40k/); expect(t('clarity')).toMatch(/lace costs me 25k/); expect(t('clarity')).toMatch(/owes me 14k/);
  });
  it('services get a service example', () => { expect(firstWinLines('clarity', null, null, 'services').join('\n')).toMatch(/braids/); });
  it('flyer and quiet customers keep a way out too', () => {
    expect(t('flyer')).toMatch(/Got a debt on your mind instead/);
    expect(t('quiet')).toMatch(/Not ready with names\?/);
  });
});

describe('the ready-made campaign links for the Status comparison', () => {
  const text = (tag: string) => decodeURIComponent(sourceLink('2348000000000', tag, SOURCE_SUGGESTIONS.find((s) => s.tag === tag)!.text).split('text=')[1]!);
  it('carry their own tag, and arrive on the right first win', () => {
    expect(extractSource(text('status-debt'))).toBe('status-debt'); expect(parseArrival(text('status-debt')).hook).toBe('debt');
    expect(extractSource(text('status-sales'))).toBe('status-sales'); expect(parseArrival(text('status-sales')).hook).toBe('clarity');
  });
});

describe('naira written with a hash is money, not a campaign tag', () => {
  it('"#5000" and "#4,500" never become a channel; real tags still do', () => {
    for (const s of ['sold 2 bags #5000', 'Honey #4500', 'pay #2,500', 'Hi #5000']) expect(extractSource(s), s).toBeNull();
    expect(parseArrival('sold 2 bags #5000')).toEqual({ source: null, hook: 'generic' });
    expect(extractSource('Hi #status-debt')).toBe('status-debt'); expect(extractSource('Hi #p-ada')).toBe('p-ada');
  });
});
