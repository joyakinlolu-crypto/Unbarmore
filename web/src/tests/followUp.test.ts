import { describe, expect, it } from 'vitest';
import { followUpLink, lapsedMessage, planWord, unpaidLinkMessage } from '@/lib/followUp';

describe('the notes the owner sends to shops that did not finish paying, or whose plan ended', () => {
  it('a shop that opened a payment link: names the plan, asks what stopped them, and offers transfer or OPay when the card was the problem', () => {
    const t = unpaidLinkMessage({ shop: 'Kemi Stores', tier: 'growth_15k' });
    expect(t).toBe('Hi Kemi Stores, this is Unbarmore. I saw you were about to subscribe to the Growth plan. Did anything stop you? If paying by card was the problem, you can pay by bank transfer or OPay instead. Reply here and I will help you.');
  });
  it('a shop whose plan ended: says which plan and when, that the records are safe, and offers the link; no pressure, no price, no deadline', () => {
    const t = lapsedMessage({ shop: 'Bola Shop', tier: 'starter_5k', endedAt: '2026-12-10T10:00:00Z' });
    expect(t).toBe('Hi Bola Shop, your Unbarmore Starter plan ended on 10 Dec. Your records are all still safe. If you want to continue, reply here and I will send you the link.');
    for (const m of [t, unpaidLinkMessage({ shop: 'A', tier: 'lite' })]) expect(m).not.toMatch(/₦|\d+%|hurry|last chance|discount|free|[\u{1F300}-\u{1FAFF}]/u);
  });
  it('an unknown plan is not guessed', () => {
    expect(planWord(null)).toBe('plan'); expect(planWord('platinum')).toBe('plan');
    expect(unpaidLinkMessage({ shop: 'A', tier: 'x' })).toContain('subscribe to a plan.'); expect(lapsedMessage({ shop: 'A', tier: null, endedAt: '2026-12-10T10:00:00Z' })).toContain('your Unbarmore plan ended');
  });
  it('a missing or broken end date is left out of the message, never shown as "Invalid Date"', () => {
    for (const endedAt of ['', 'not a date']) { const t = lapsedMessage({ shop: 'Bola Shop', tier: 'lite', endedAt }); expect(t).toBe('Hi Bola Shop, your Unbarmore Lite plan ended. Your records are all still safe. If you want to continue, reply here and I will send you the link.'); expect(t).not.toContain('Invalid'); }
  });
  it('the link opens WhatsApp to that number with the text typed in', () => {
    expect(followUpLink('2348031112222', 'Hi A & B')).toBe('https://wa.me/2348031112222?text=Hi%20A%20%26%20B');
  });
});
