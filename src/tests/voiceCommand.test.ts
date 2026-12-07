import { describe, expect, it } from 'vitest';
import { voiceCommand } from '../lib/voiceCommand.js';

describe('a spoken command word does what typing it does', () => {
  it.each([
    ['Plans.', 'PLANS'], ['Show me plans please', 'PLANS'], ['Abeg send me the prices', 'PLANS'], ['My plan', 'MY PLAN'],
    ['Refer', 'REFER'], ['my wallet', 'REFER'], ['Statement', 'STATEMENT'], ['what is my balance', null], ['balance', 'MY BALANCE'],
    ['Boost', 'BOOST'], ['I want to buy videos', 'BUY VIDEOS'], ['Cash out', 'WITHDRAW'], ['help', 'HELP'],
  ])('%s → %s', (said, cmd) => expect(voiceCommand(said)).toBe(cmd));
  it('a sentence is never a command (it goes to the AI)', () => {
    expect(voiceCommand('I sold two bags of rice and wallet money was used for the plans of tomorrow')).toBeNull();
    expect(voiceCommand('sold 3 plans 5k each')).toBeNull();
  });
  it('nothing destructive or settings-changing can be started by voice', () => {
    for (const w of ['undo', 'delete everything', 'rename business', 'paid wd 123456', 'use credit', 'reject']) expect(voiceCommand(w)).toBeNull();
  });
  it('empty or missing is null', () => { expect(voiceCommand('')).toBeNull(); expect(voiceCommand(undefined)).toBeNull(); });
});

import { extractSource } from '../lib/source.js';
describe('the website first message is understood by the bot', () => {
  it('reads the source tag from "Hi Unbarmore UNBAR-7K2X #web-starter"', () => {
    expect(extractSource('Hi Unbarmore UNBAR-7K2X #web-starter')).toBe('web-starter');
    expect(extractSource('Hi Unbarmore #flyer')).toBe('flyer');
  });
});
