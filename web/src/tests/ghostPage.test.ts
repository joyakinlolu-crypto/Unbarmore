import { describe, expect, it } from 'vitest';
import { startMessage } from '@/lib/ghost';

describe('the Ghost Money page button', () => {
  it('carries an outreach lead\'s code, so the sign-up is credited to that lead', () => expect(startMessage('k7m2p9xa')).toBe('Hi Unbarmore #outreach k7m2p9xa'));
  it('anything else gets the #ghost tag, and nothing can be injected', () => {
    expect(startMessage(undefined)).toBe('Hi Unbarmore #ghost');
    expect(startMessage('<script>')).toBe('Hi Unbarmore #ghost');
    expect(startMessage('K7M2P9XA')).toBe('Hi Unbarmore #ghost');
  });
});
