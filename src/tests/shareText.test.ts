import { describe, expect, it } from 'vitest';
import { parseShareKind, referralLink, SHARE_KINDS, SHARE_LABEL, shareText } from '../lib/shareText.js';

const LINK = 'https://wa.me/2348000000000?text=Hi%20Unbarmore%20UNBAR-AB23';

describe('the messages a shop posts to bring another shop', () => {
  it('every kind carries the link and the real 14 days free', () => {
    for (const k of SHARE_KINDS) { expect(shareText(k, LINK), k).toContain(LINK); expect(shareText(k, LINK), k).toMatch(/14 days/); }
  });
  it('Yoruba is not offered until a native speaker has supplied it: it is not a kind and nothing in the messages is in Yoruba', () => {
    expect(parseShareKind('yoruba')).toBeNull(); expect(SHARE_KINDS).not.toContain('yoruba' as never);
    for (const k of SHARE_KINDS) expect(shareText(k, LINK), k).not.toMatch(/[ẹọṣ]́?|mẹ́rìnlá/);
  });
  it('they say what the product really does (voice note, books, who owes me, branded receipt, reminders), in every message', () => {
    for (const k of SHARE_KINDS) { const t = shareText(k, LINK); expect(t, k).toMatch(/voice note|talk my sales/); expect(t, k).toMatch(/receipt/); expect(t, k).toMatch(/owe/); expect(t, k).toMatch(/reminder/); }
  });
  it('they promise nothing that is not true: no price, no discount, no earnings claim, no "free forever"', () => {
    for (const k of SHARE_KINDS) { const t = shareText(k, LINK).replace(LINK, '').replace(/₦50k|₦5k/g, ''); expect(t, k).not.toMatch(/₦\s?\d|discount|free forever|guarantee|earn|cash|%/i); }
  });
  it('the link opens WhatsApp to Unbarmore with the code typed in; the codes and the labels are complete', () => {
    expect(referralLink('2348000000000', 'UNBAR-AB23')).toBe(LINK);
    expect(SHARE_KINDS).toEqual(['english', 'pidgin', 'friend']); expect(SHARE_KINDS.every((k) => SHARE_LABEL[k])).toBe(true);
  });
  it('the word a shop types or taps maps to a kind; anything else is nothing', () => {
    expect(parseShareKind('PIDGIN')).toBe('pidgin'); expect(parseShareKind(' Friend ')).toBe('friend'); expect(parseShareKind('english')).toBe('english');
    for (const w of ['', null, undefined, 'klingon', 'english please']) expect(parseShareKind(w as string)).toBeNull();
  });
  it('the website uses exactly the same words (the two copies cannot drift apart)', async () => {
    const web = await import('../../web/src/lib/shareText.ts' as string) as typeof import('../lib/shareText.js');
    for (const k of SHARE_KINDS) expect(web.shareText(k, LINK), k).toBe(shareText(k, LINK));
    expect(web.referralLink('2348000000000', 'UNBAR-AB23')).toBe(LINK); expect(web.SHARE_KINDS).toEqual(SHARE_KINDS);
  });
});
