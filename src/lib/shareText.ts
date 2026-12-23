/**
 * The messages a shop owner posts on their WhatsApp status or sends to a friend to bring another shop to Unbarmore. Every claim is a thing the product really does
 * (voice notes, the books, who owes me, branded receipts, debt reminders) and the 14 days is the real trial length. No price, no discount, no invented numbers.
 * The Yoruba was written by the owner of the business. A copy lives in the website (web/src/lib/shareText.ts); a test keeps them identical.
 */
export type ShareKind = 'english' | 'pidgin' | 'yoruba' | 'friend';
export const SHARE_KINDS: readonly ShareKind[] = ['english', 'pidgin', 'yoruba', 'friend'];
export const SHARE_LABEL: Record<ShareKind, string> = { english: 'English', pidgin: 'Pidgin', yoruba: 'Yoruba', friend: 'To a friend' };

export const parseShareKind = (s: string | null | undefined): ShareKind | null => {
  const k = (s ?? '').trim().toLowerCase();
  return (SHARE_KINDS as readonly string[]).includes(k) ? (k as ShareKind) : null;
};

const T: Record<ShareKind, (link: string) => string> = {
  english: (link) => `I stopped keeping my sales in my head. 📒\nI send a voice note to Unbarmore on WhatsApp ("sold 2 lace 50k, bought fuel 5k") and it keeps my sales, my expenses and who owes me. It also makes a branded receipt I can send to my customers, and writes the reminder for people who owe me.\n14 days free: ${link}`,
  pidgin: (link) => `Na this one dey help my business o. 📒\nI just talk my sales for WhatsApp ("sold 2 lace 50k, I buy fuel 5k") and Unbarmore go write am down, show who dey owe me, and write the reminder make I chase dem. E dey also make proper receipt wey get my business name, wey I fit send my customer.\n14 days free, try am: ${link}`,
  yoruba: (link) => `Mo fi òpin sí kiko àwọn ọjà mi sínú orí mi. 📒\n\nMo kan fi ohun ránṣẹ́ sí *Unbarmore* lórí WhatsApp (fún àpẹẹrẹ: “Mo ta aṣọ lace méjì ní ₦50,000, mo ra petrol ní ₦5,000”), ó sì ṣàkọsílẹ̀ gbogbo títà ọjà mi, owó tí mo ná àti àwọn ènìyàn tó jẹ mí ní gbèsè.\n\nÓ tún máa ń ṣe rísíìtì tó ní àmì ìdánimọ̀ (brand) ilé-iṣẹ́ mi tí mo lè fi ránṣẹ́ sí àwọn oníbàárà mi.\n\nBákan náà, ó máa ń kọ ìránnilétí tí mo lè fi ránṣẹ́ sí àwọn tó jẹ mí ní gbèsè láti san owó wọn.\n\nỌjọ́ mẹ́rìnlá gbako loni láti lò ó lọ́fẹ̀ẹ́! ${link}`,
  friend: (link) => `Hi! Remember the app I told you about for my shop? It's all on WhatsApp, nothing to download. You send your sales by voice note and it keeps your records, makes branded receipts for your customers and writes reminders for people who owe you. Free for 14 days: ${link}`,
};

export const shareText = (kind: ShareKind, link: string): string => T[kind](link);

/** The link a new shop taps: opens WhatsApp to Unbarmore with the referrer's code already typed in, so the new owner has nothing to remember or say. */
export const referralLink = (botNumber: string, code: string): string => `https://wa.me/${botNumber}?text=${encodeURIComponent(`Hi Unbarmore ${code}`)}`;
