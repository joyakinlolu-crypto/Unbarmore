import { ngn } from './money.js';

/**
 * The words the owner posts WITH the video (WhatsApp Status, a group, a customer chat). Built from facts the owner gave and the video's own hook:
 * no extra AI call, nothing invented (no ratings, no "limited stock", no discounts), and prices in digits, not spoken words.
 * It is sent as the video's own caption, so forwarding the video carries it along, and it never contains instructions.
 */
export function postText(a: { hook: string | null; productName: string; priceNgn: number | null; delivery: string | null; shopPhone: string | null; shopName: string;
  /** Only for free/trial videos that carry the Unbarmore watermark: a tappable link that credits this owner when a friend joins. */
  promo?: { botNumber: string; referralCode: string } | null }): string {
  const hook = (a.hook ?? '').trim().replace(/[\s.!?]+$/, '');
  const lines = [
    hook ? `🔥 ${hook}!` : '',
    `*${a.productName}*${a.priceNgn ? ` — ${ngn(a.priceNgn)}` : ''}`,
    (a.delivery ?? '').trim() ? `🚚 ${(a.delivery ?? '').trim()}` : '',
    a.shopPhone ? `📲 Order on WhatsApp: ${a.shopPhone}` : `📲 Message ${a.shopName} on WhatsApp to order`,
  ].filter(Boolean);
  const body = lines.join('\n').slice(0, 800);
  return a.promo ? `${body}\n\n${promoLine(a.promo)}` : body;
}

/** "Made with Unbarmore. Make yours free: <link>". The link opens WhatsApp with the owner's referral code already typed, so the friend is credited to them. */
export function promoLine(p: { botNumber: string; referralCode: string }): string {
  return `🎬 Made with Unbarmore. Make yours free: https://wa.me/${p.botNumber}?text=${encodeURIComponent(`Hi Unbarmore ${p.referralCode}`)}`;
}
