import { describe, expect, it } from 'vitest';
import { parseShareKind, referralLink, SHARE_KINDS, SHARE_LABEL, shareText } from '../lib/shareText.js';

const LINK = 'https://wa.me/2348000000000?text=Hi%20Unbarmore%20UNBAR-AB23';

describe('the messages a shop posts to bring another shop', () => {
  it('every kind carries the link and the real 14 days free; Yoruba says it in Yoruba', () => {
    for (const k of SHARE_KINDS) expect(shareText(k, LINK), k).toContain(LINK);
    for (const k of ['english', 'pidgin', 'friend'] as const) expect(shareText(k, LINK), k).toMatch(/14 days/);
    expect(shareText('yoruba', LINK)).toContain('Ọjọ́ mẹ́rìnlá gbako loni láti lò ó lọ́fẹ̀ẹ́!');
  });
  it('they say what the product really does (voice note, the books, who owes me, receipts for customers), in every language', () => {
    for (const k of ['english', 'pidgin', 'friend'] as const) { const t = shareText(k, LINK); expect(t, k).toMatch(/voice note|talk my sales/); expect(t, k).toMatch(/receipt/); expect(t, k).toMatch(/owe/); }
    const y = shareText('yoruba', LINK); expect(y).toMatch(/ohun ránṣẹ́/); expect(y).toMatch(/rísíìtì/); expect(y).toMatch(/gbèsè/); expect(y).toContain('*Unbarmore*');
  });
  it('a status is read in two seconds: the three status messages stay short (WhatsApp allows 700 characters; they were 356, 369 and 560 and are now about 250, 245 and 315 with the 60-character link)', () => {
    const link = 'https://wa.me/2348012345678?text=Hi%20Unbarmore%20UNBAR-AB23';     // a real link is 60 characters
    expect(shareText('english', link).length).toBeLessThanOrEqual(260); expect(shareText('pidgin', link).length).toBeLessThanOrEqual(260); expect(shareText('yoruba', link).length).toBeLessThanOrEqual(330);
    expect(shareText('english', link).split('\n')).toHaveLength(3); expect(shareText('pidgin', link).split('\n')).toHaveLength(3); expect(shareText('yoruba', link).split('\n')).toHaveLength(3);   // a hook, one paragraph, the offer with the link
  });
  it('they promise nothing that is not true: no price, no discount, no earnings claim, no "free forever"', () => {
    for (const k of SHARE_KINDS) { const t = shareText(k, LINK).replace(LINK, '').replace(/₦50k|₦5k|₦50,000|₦5,000/g, ''); expect(t, k).not.toMatch(/₦\s?\d|discount|free forever|guarantee|earn|cash|%/i); }
  });
  it('the link opens WhatsApp to Unbarmore with the code typed in; the codes and the labels are complete', () => {
    expect(referralLink('2348000000000', 'UNBAR-AB23')).toBe(LINK);
    expect(SHARE_KINDS).toEqual(['english', 'pidgin', 'yoruba', 'friend']); expect(SHARE_KINDS.every((k) => SHARE_LABEL[k])).toBe(true);
  });
  it('the Yoruba keeps the owner\'s own phrases (the opening line, the "ohun" sentence, "gbako loni") and ends with the offer and the link; the example and the reminder sentence were cut for length', () => {
    const y = shareText('yoruba', LINK);
    expect(y.startsWith('Mo fi òpin sí kiko àwọn ọjà mi sínú orí mi. 📒\nMo kan fi ohun ránṣẹ́ sí *Unbarmore* lórí WhatsApp, ó sì ṣàkọsílẹ̀ títà ọjà mi, owó tí mo ná àti àwọn tó jẹ mí ní gbèsè.')).toBe(true);
    expect(y).toContain('Ó tún ń ṣe rísíìtì fún àwọn oníbàárà mi.'); expect(y.endsWith(`Ọjọ́ mẹ́rìnlá gbako loni láti lò ó lọ́fẹ̀ẹ́! ${LINK}`)).toBe(true); expect(y).not.toMatch(/\(14 days\)|₦50,000|ìránnilétí/);
  });
  it('the word a shop types or taps maps to a kind; anything else is nothing', () => {
    expect(parseShareKind('PIDGIN')).toBe('pidgin'); expect(parseShareKind(' Yoruba ')).toBe('yoruba'); expect(parseShareKind('friend')).toBe('friend');
    for (const w of ['', null, undefined, 'klingon', 'english please']) expect(parseShareKind(w as string)).toBeNull();
  });
  it('the website uses exactly the same words (the two copies cannot drift apart)', async () => {
    const web = await import('../../web/src/lib/shareText.ts' as string) as typeof import('../lib/shareText.js');
    for (const k of SHARE_KINDS) expect(web.shareText(k, LINK), k).toBe(shareText(k, LINK));
    expect(web.referralLink('2348000000000', 'UNBAR-AB23')).toBe(LINK); expect(web.SHARE_KINDS).toEqual(SHARE_KINDS);
  });
});
