import { describe, expect, it } from 'vitest';
import { parseShareKind, referralLink, SHARE_KINDS, SHARE_LABEL, shareText } from '../lib/shareText.js';

const LINK = 'https://wa.me/2348000000000?text=Hi%20Unbarmore%20UNBAR-AB23';

describe('the messages a shop posts to bring another shop', () => {
  it('every kind carries the link and the real 14 days free; Yoruba says it in Yoruba', () => {
    for (const k of SHARE_KINDS) expect(shareText(k, LINK), k).toContain(LINK);
    for (const k of ['english', 'pidgin', 'friend'] as const) expect(shareText(k, LINK), k).toMatch(/14 days/);
    expect(shareText('yoruba', LINK)).toContain('Ọjọ́ mẹ́rìnlá gbako loni láti lò ó lọ́fẹ̀ẹ́!');
  });
  it('they say what the product really does (voice note, books, who owes me, branded receipt, reminders), in every language', () => {
    for (const k of ['english', 'pidgin', 'friend'] as const) { const t = shareText(k, LINK); expect(t, k).toMatch(/voice note|talk my sales/); expect(t, k).toMatch(/receipt/); expect(t, k).toMatch(/owe/); expect(t, k).toMatch(/reminder/); }
    const y = shareText('yoruba', LINK); expect(y).toMatch(/ohun ránṣẹ́/); expect(y).toMatch(/rísíìtì/); expect(y).toMatch(/gbèsè/); expect(y).toMatch(/ìránnilétí/); expect(y).toContain('*Unbarmore*');
  });
  it('they promise nothing that is not true: no price, no discount, no earnings claim, no "free forever"', () => {
    for (const k of SHARE_KINDS) { const t = shareText(k, LINK).replace(LINK, '').replace(/₦50k|₦5k|₦50,000|₦5,000/g, ''); expect(t, k).not.toMatch(/₦\s?\d|discount|free forever|guarantee|earn|cash|%/i); }
  });
  it('the link opens WhatsApp to Unbarmore with the code typed in; the codes and the labels are complete', () => {
    expect(referralLink('2348000000000', 'UNBAR-AB23')).toBe(LINK);
    expect(SHARE_KINDS).toEqual(['english', 'pidgin', 'yoruba', 'friend']); expect(SHARE_KINDS.every((k) => SHARE_LABEL[k])).toBe(true);
  });
  it('the Yoruba is exactly the owner\'s wording, in the same paragraphs, with the link last (only the pasted "(14 days)" was dropped; "loni" is back where the owner put it)', () => {
    const y = shareText('yoruba', LINK);
    expect(y.startsWith('Mo fi òpin sí kiko àwọn ọjà mi sínú orí mi. 📒\n\nMo kan fi ohun ránṣẹ́ sí *Unbarmore* lórí WhatsApp')).toBe(true);
    expect(y.split('\n\n')).toHaveLength(5); expect(y.endsWith(`Ọjọ́ mẹ́rìnlá gbako loni láti lò ó lọ́fẹ̀ẹ́! ${LINK}`)).toBe(true); expect(y).not.toMatch(/\(14 days\)/); expect(y).toContain('gbako loni láti');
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
