import { describe, expect, it } from 'vitest';
import { explainSendFailure } from '../lib/sendFailure.js';

describe('WhatsApp refusals are explained in plain words', () => {
  it.each([
    ['WhatsApp API 400: Re-engagement message', 131047, 'window'],
    ['WhatsApp API 400: Message failed to send because more than 24 hours have passed since the customer last replied', undefined, 'window'],
    ['WhatsApp API 400: Message Undeliverable', 131026, 'undeliverable'],
    ['WhatsApp API 400: Recipient phone number not in allowed list', undefined, 'undeliverable'],
    ['WhatsApp API 400: Media upload error', 131053, 'media'],
    ['WhatsApp API 400: Failed to download media from the URL', undefined, 'media'],
    ['WhatsApp API 401: Error validating access token: Session has expired', 190, 'auth'],
    ['WhatsApp API 429: Too many messages', 130429, 'rate'],
    ['WhatsApp API 400: Pair rate limit hit', 131056, 'rate'],
    ['fetch failed', undefined, 'network'],
    ['WhatsApp API 400: something brand new', 999999, 'unknown'],
  ])('%s (%s) → %s', (msg, code, kind) => { expect(explainSendFailure(msg, code as number | undefined).kind).toBe(kind); });

  it('always gives a readable sentence, even with nothing to go on', () => {
    for (const m of [null, undefined, '']) expect(explainSendFailure(m).plain.length).toBeGreaterThan(20);
  });
  it('the token problem is flagged as affecting everyone', () => { expect(explainSendFailure('x', 190).plain).toMatch(/EVERY message/); });
});
