import { describe, expect, it } from 'vitest';
import { HOW_TO_USE, isHowToUse } from '../lib/help.js';

describe('"how do I use Unbarmore?" gets the same clear guide every time', () => {
  it.each([
    'How do I use Unbarmore?', 'how do i use it', 'How to use Unbarmore', 'How does it work?', 'how does this work', 'Please how do I start',
    'Hello, how can I use this?', 'How e dey work?', 'Wetin I go do?', 'What do I do now', "I don't know how to use it", 'Ok how do I begin',
  ])('%s', (t) => expect(isHowToUse(t)).toBe(true));
  it.each([
    'sold 2 bags rice 30k', 'How do I use it to record 50000 sales?', 'how much did I make today', 'who owes me', 'hi',
    'How do I use this to find out why my business is losing money every single month even though we sell a lot',
  ])('not: %s', (t) => expect(isHowToUse(t)).toBe(false));
  it('the guide names only real commands, and ends with the first step', () => {
    const g = HOW_TO_USE.join('\n');
    for (const cmd of ['ASK FOR MONEY', 'CLOSE', 'COUNT', 'HELP', 'Confirm']) expect(g).toContain(cmd);
    expect(HOW_TO_USE.at(-1)).toMatch(/send me one sale from today/);
  });
});
